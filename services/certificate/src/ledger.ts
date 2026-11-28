import type { LedgerEvent, Prisma } from "./generated/client";

type Tx = Prisma.TransactionClient;

// Payload of a CertificateIssued ledger event. Everything the read model needs is in here,
// including the issue time, so a rebuild produces identical rows.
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

// The only place that turns ledger events into read-model rows. The live path and the rebuild
// both call it, so they cannot disagree. A stale or repeated version is ignored explicitly.
// Steps 6 and 7 add the cancel, replace and correction cases here.
export async function applyLedgerEvent(tx: Tx, ev: LedgerEvent): Promise<void> {
  if (ev.type === "CertificateIssued") {
    const d = ev.data as unknown as IssuedData;
    const existing = await tx.certificate.findUnique({ where: { id: d.certificateId }, select: { version: true } });
    if (existing && existing.version >= ev.aggregateVersion) return;
    await tx.certificate.create({
      data: {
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
        status: "VALID",
        issuedAt: new Date(d.issuedAt),
        version: ev.aggregateVersion,
        lastLedgerSeq: ev.seq,
      },
    });
    return;
  }
  // IssueSkipped and event types this version does not know change nothing in the read model.
}
