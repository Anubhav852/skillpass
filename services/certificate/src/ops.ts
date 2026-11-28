import { randomUUID } from "node:crypto";
import type { AuthUser } from "./auth";
import { prisma } from "./db";
import { HttpError } from "./errors";
import { newCertificateNumber, newVerificationId } from "./ids";
import { isUnique } from "./issue";
import { appendLedger, applyLedgerEvent, type IssuedData } from "./ledger";
import { emit } from "./outbox";

const cacheKeys = (c: { certificateNumber: string; verificationId: string }) => [`v:number:${c.certificateNumber}`, `v:vid:${c.verificationId}`];

// State office only. The status changes in the authoritative table before anything is acknowledged;
// the outbox event for partner notification is written in the same transaction.
export async function cancelCertificate(actor: AuthUser, number: string, reason: string, correlationId: string): Promise<string[]> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM certificates WHERE "certificateNumber" = ${number} FOR UPDATE`;
    const c = await tx.certificate.findUnique({ where: { certificateNumber: number } });
    if (!c) throw new HttpError(404, "CERTIFICATE_NOT_FOUND", "Certificate not found");
    if (c.status !== "VALID") throw new HttpError(409, "NOT_VALID", `Certificate is already ${c.status}`);
    const at = new Date().toISOString();
    const ev = await appendLedger(tx, {
      dedupeKey: `cancel:${c.id}`,
      type: "CertificateCancelled",
      aggregateId: c.id,
      aggregateVersion: c.version + 1,
      correlationId,
      data: { certificateId: c.id, reason, actorId: actor.id, at },
    });
    await applyLedgerEvent(tx, ev);
    const checkedBy = (await tx.partnerCheck.findMany({ where: { certificateId: c.id }, select: { partnerId: true } })).map((x) => x.partnerId);
    await emit(tx, {
      eventType: "CertificateCancelled",
      aggregateType: "CERTIFICATE",
      aggregateId: c.id,
      aggregateVersion: ev.aggregateVersion,
      correlationId,
      data: { certificateId: c.id, certificateNumber: c.certificateNumber, verificationId: c.verificationId, reason, cancelledAt: at, checkedByPartnerIds: checkedBy },
    });
    return cacheKeys(c);
  });
}

export async function requestCorrection(actor: AuthUser, certificateId: string, newName: string, reason: string, correlationId: string) {
  return prisma.$transaction(async (tx) => {
    const c = await tx.certificate.findFirst({ where: { id: certificateId, candidatePhone: actor.phone ?? "" } });
    if (!c) throw new HttpError(404, "CERTIFICATE_NOT_FOUND", "Certificate not found");
    if (c.status !== "VALID") throw new HttpError(409, "NOT_VALID", "Only a valid certificate can be corrected");
    if (c.candidateName === newName) throw new HttpError(400, "NO_CHANGE", "The new name is the same as the current one");
    let req;
    try {
      req = await tx.correctionRequest.create({
        data: { certificateId: c.id, requesterPhone: actor.phone!, newName, reason },
      });
    } catch (e) {
      if (isUnique(e)) throw new HttpError(409, "PENDING_EXISTS", "A correction request for this certificate is already pending");
      throw e;
    }
    await appendLedger(tx, {
      dedupeKey: `correction-requested:${req.id}`,
      type: "CorrectionRequested",
      aggregateId: `correction:${req.id}`,
      aggregateVersion: 1,
      correlationId,
      data: { correctionId: req.id, certificateId: c.id, newName, reason },
    });
    return req;
  });
}

// Approve: the old certificate becomes REPLACED and points to the new one, and the new one is created,
// in one transaction and one ledger event. Reject: the certificate stays as it is.
export async function decideCorrection(
  actor: AuthUser,
  correctionId: string,
  decision: "APPROVE" | "REJECT",
  reason: string,
  correlationId: string,
): Promise<{ evict: string[]; newCertificateNumber: string | null }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM correction_requests WHERE id = ${correctionId} FOR UPDATE`;
    const req = await tx.correctionRequest.findUnique({ where: { id: correctionId } });
    if (!req) throw new HttpError(404, "CORRECTION_NOT_FOUND", "Correction request not found");
    if (req.status !== "PENDING") throw new HttpError(409, "ALREADY_DECIDED", "This request was already decided");
    const at = new Date();

    if (decision === "REJECT") {
      await tx.correctionRequest.update({
        where: { id: req.id },
        data: { status: "REJECTED", decidedBy: actor.id, decisionReason: reason, decidedAt: at },
      });
      await appendLedger(tx, {
        dedupeKey: `correction-decided:${req.id}`,
        type: "CorrectionRejected",
        aggregateId: `correction:${req.id}`,
        aggregateVersion: 2,
        correlationId,
        data: { correctionId: req.id, certificateId: req.certificateId, reason, actorId: actor.id },
      });
      return { evict: [], newCertificateNumber: null };
    }

    await tx.$queryRaw`SELECT id FROM certificates WHERE id = ${req.certificateId} FOR UPDATE`;
    const old = await tx.certificate.findUnique({ where: { id: req.certificateId } });
    if (!old) throw new HttpError(404, "CERTIFICATE_NOT_FOUND", "Certificate not found");
    if (old.status !== "VALID") throw new HttpError(409, "NOT_VALID", `The certificate is ${old.status}, so it cannot be replaced`);

    const replacement: IssuedData = {
      certificateId: randomUUID(),
      certificateNumber: newCertificateNumber(),
      verificationId: newVerificationId(),
      batchId: old.batchId,
      candidateId: old.candidateId,
      generation: old.generation + 1,
      candidateName: req.newName,
      candidatePhone: old.candidatePhone,
      courseCode: old.courseCode,
      courseName: old.courseName,
      ruleVersion: old.ruleVersion,
      centreCode: old.centreCode,
      districtCode: old.districtCode,
      criteriaHash: old.criteriaHash,
      qualifiedByRule: old.qualifiedByRule,
      overridden: old.overridden,
      issuedAt: at.toISOString(),
    };
    const ev = await appendLedger(tx, {
      dedupeKey: `replace:${req.id}`,
      type: "CertificateReplaced",
      aggregateId: old.id,
      aggregateVersion: old.version + 1,
      correlationId,
      data: { oldCertificateId: old.id, reason, actorId: actor.id, correctionId: req.id, at: at.toISOString(), replacement },
    });
    await applyLedgerEvent(tx, ev);
    await tx.correctionRequest.update({
      where: { id: req.id },
      data: { status: "APPROVED", decidedBy: actor.id, decisionReason: reason, decidedAt: at, replacementId: replacement.certificateId },
    });
    const checkedBy = (await tx.partnerCheck.findMany({ where: { certificateId: old.id }, select: { partnerId: true } })).map((x) => x.partnerId);
    await emit(tx, {
      eventType: "CertificateReplaced",
      aggregateType: "CERTIFICATE",
      aggregateId: old.id,
      aggregateVersion: ev.aggregateVersion,
      correlationId,
      data: {
        certificateId: old.id,
        certificateNumber: old.certificateNumber,
        verificationId: old.verificationId,
        replacementCertificateId: replacement.certificateId,
        replacementCertificateNumber: replacement.certificateNumber,
        reason,
        replacedAt: at.toISOString(),
        checkedByPartnerIds: checkedBy,
      },
    });
    // The new certificate is announced like any issued one, so it is delivered to the candidate.
    await emit(tx, {
      eventType: "CertificateIssued",
      aggregateType: "CERTIFICATE",
      aggregateId: replacement.certificateId,
      aggregateVersion: 1,
      correlationId,
      data: {
        certificateId: replacement.certificateId,
        certificateNumber: replacement.certificateNumber,
        verificationId: replacement.verificationId,
        batchId: replacement.batchId,
        candidateId: replacement.candidateId,
        candidateName: replacement.candidateName,
        candidatePhone: replacement.candidatePhone,
        courseCode: replacement.courseCode,
        courseName: replacement.courseName,
        centreCode: replacement.centreCode,
        issuedAt: replacement.issuedAt,
        replacesCertificateId: old.id,
      },
    });
    return { evict: cacheKeys(old), newCertificateNumber: replacement.certificateNumber };
  });
}
