import type { LedgerEvent, Prisma } from "./generated/client";

type Tx = Prisma.TransactionClient;

// Everything the read model needs for one certificate, including the issue time,
// so a rebuild produces identical rows.
export interface IssuedData {
  certificateId: string;
  certificateNumber: string;
  verificationId: string;
  batchId: string;
  candidateId: string;
  generation: number;
  candidateName: string;
  candidatePhone: string;
  courseCode: string;
  courseName: string;
  ruleVersion: number;
  centreCode: string;
  districtCode: string;
  criteriaHash: string;
  qualifiedByRule: boolean;
  overridden: boolean;
  issuedAt: string;
}

export interface CancelledData {
  certificateId: string;
  reason: string;
  actorId: string;
  at: string;
}

export interface ReplacedData {
  oldCertificateId: string;
  reason: string;
  actorId: string;
  correctionId: string;
  at: string;
  replacement: IssuedData;
}

export function appendLedger(
  tx: Tx,
  a: {
    dedupeKey: string;
    type: string;
    aggregateId: string;
    aggregateVersion: number;
    data: object;
    correlationId: string;
    sourceEventId?: string;
  },
): Promise<LedgerEvent> {
  return tx.ledgerEvent.create({
    data: {
      dedupeKey: a.dedupeKey,
      type: a.type,
      aggregateId: a.aggregateId,
      aggregateVersion: a.aggregateVersion,
      sourceEventId: a.sourceEventId,
      correlationId: a.correlationId,
      data: a.data as unknown as Prisma.InputJsonValue,
    },
  });
}

function rowOf(d: IssuedData, seq: number, version: number, replacesId: string | null) {
  return {
    id: d.certificateId,
    certificateNumber: d.certificateNumber,
    verificationId: d.verificationId,
    batchId: d.batchId,
    candidateId: d.candidateId,
    generation: d.generation,
    candidateName: d.candidateName,
    candidatePhone: d.candidatePhone,
    courseCode: d.courseCode,
    courseName: d.courseName,
    ruleVersion: d.ruleVersion,
    centreCode: d.centreCode,
    districtCode: d.districtCode,
    criteriaHash: d.criteriaHash,
    qualifiedByRule: d.qualifiedByRule,
    overridden: d.overridden,
    status: "VALID" as const,
    issuedAt: new Date(d.issuedAt),
    replacesId,
    version,
    lastLedgerSeq: seq,
  };
}

// The only place that turns ledger events into read-model rows. The live path and the rebuild
// both call it, so they cannot disagree. A stale or repeated version is ignored explicitly.
export async function applyLedgerEvent(tx: Tx, ev: LedgerEvent): Promise<void> {
  if (ev.type === "CertificateIssued") {
    const d = ev.data as unknown as IssuedData;
    const existing = await tx.certificate.findUnique({ where: { id: d.certificateId }, select: { version: true } });
    if (existing && existing.version >= ev.aggregateVersion) return;
    await tx.certificate.create({ data: rowOf(d, ev.seq, ev.aggregateVersion, null) });
    return;
  }
  if (ev.type === "CertificateCancelled") {
    const d = ev.data as unknown as CancelledData;
    const c = await tx.certificate.findUnique({ where: { id: d.certificateId }, select: { version: true } });
    if (!c || c.version >= ev.aggregateVersion) return;
    await tx.certificate.update({
      where: { id: d.certificateId },
      data: { status: "CANCELLED", statusChangedAt: new Date(d.at), statusReason: d.reason, version: ev.aggregateVersion, lastLedgerSeq: ev.seq },
    });
    return;
  }
  if (ev.type === "CertificateReplaced") {
    const d = ev.data as unknown as ReplacedData;
    const c = await tx.certificate.findUnique({ where: { id: d.oldCertificateId }, select: { version: true } });
    if (!c || c.version >= ev.aggregateVersion) return;
    // The old one must stop being valid before the new one exists (one valid certificate per person and course).
    await tx.certificate.update({
      where: { id: d.oldCertificateId },
      data: {
        status: "REPLACED",
        statusChangedAt: new Date(d.at),
        statusReason: d.reason,
        replacedById: d.replacement.certificateId,
        version: ev.aggregateVersion,
        lastLedgerSeq: ev.seq,
      },
    });
    await tx.certificate.create({ data: rowOf(d.replacement, ev.seq, 1, d.oldCertificateId) });
    return;
  }
  // IssueSkipped, correction requests and unknown types change nothing in the read model.
}
