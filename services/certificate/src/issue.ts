import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "./db";
import { newCertificateNumber, newVerificationId } from "./ids";
import { appendLedger, applyLedgerEvent, type IssuedData } from "./ledger";
import { emit } from "./outbox";
import type { EventEnvelope } from "./relay";

const candidateSchema = z.object({
  candidateId: z.string().min(1),
  row: z.number().int(),
  name: z.string().min(1),
  phone: z.string().min(5),
  criteriaHash: z.string(),
  qualifiedByRule: z.boolean(),
  overridden: z.boolean(),
});

// The BatchApproved snapshot. The workflow database is never read: everything needed is here.
export const approvedSchema = z.object({
  batchId: z.string().min(1),
  courseCode: z.string().min(1),
  courseName: z.string().min(1),
  ruleVersion: z.number().int(),
  centreCode: z.string().min(1),
  districtCode: z.string().min(1),
  candidates: z.array(candidateSchema).min(1),
});
export type Approved = z.infer<typeof approvedSchema>;
type Candidate = Approved["candidates"][number];

export const isUnique = (e: unknown): boolean =>
  typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";

export type IssueOutcome = "issued" | "exists" | "skipped";

// One candidate, one transaction: ledger entry, read-model row and outbox event commit together or not at all.
// The dedupe key makes a repeat harmless. A unique-constraint race (two workers, or a rare random
// collision) is retried; the retry sees whatever the winner committed.
export async function issueOne(env: { eventId: string; correlationId: string }, b: Approved, c: Candidate): Promise<IssueOutcome> {
  const dedupeKey = `issue:${b.batchId}:${c.candidateId}`;
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx): Promise<IssueOutcome> => {
        if (await tx.ledgerEvent.findUnique({ where: { dedupeKey } })) return "exists";

        const active = await tx.certificate.findFirst({
          where: { candidatePhone: c.phone, courseCode: b.courseCode, status: "VALID" },
          select: { id: true },
        });
        if (active) {
          await appendLedger(tx, {
            dedupeKey,
            type: "IssueSkipped",
            aggregateId: `skip:${b.batchId}:${c.candidateId}`,
            aggregateVersion: 1,
            correlationId: env.correlationId,
            sourceEventId: env.eventId,
            data: { reason: "ACTIVE_CERTIFICATE_EXISTS", existingCertificateId: active.id, batchId: b.batchId, candidateId: c.candidateId },
          });
          return "skipped";
        }

        const data: IssuedData = {
          certificateId: randomUUID(),
          certificateNumber: newCertificateNumber(),
          verificationId: newVerificationId(),
          batchId: b.batchId,
          candidateId: c.candidateId,
          generation: 1,
          candidateName: c.name,
          candidatePhone: c.phone,
          courseCode: b.courseCode,
          courseName: b.courseName,
          ruleVersion: b.ruleVersion,
          centreCode: b.centreCode,
          districtCode: b.districtCode,
          criteriaHash: c.criteriaHash,
          qualifiedByRule: c.qualifiedByRule,
          overridden: c.overridden,
          issuedAt: new Date().toISOString(),
        };
        const ev = await appendLedger(tx, {
          dedupeKey,
          type: "CertificateIssued",
          aggregateId: data.certificateId,
          aggregateVersion: 1,
          correlationId: env.correlationId,
          sourceEventId: env.eventId,
          data,
        });
        await applyLedgerEvent(tx, ev);
        await emit(tx, {
          eventType: "CertificateIssued",
          aggregateType: "CERTIFICATE",
          aggregateId: data.certificateId,
          aggregateVersion: 1,
          correlationId: env.correlationId,
          data: {
            certificateId: data.certificateId,
            certificateNumber: data.certificateNumber,
            verificationId: data.verificationId,
            batchId: data.batchId,
            candidateId: data.candidateId,
            candidateName: data.candidateName,
            candidatePhone: data.candidatePhone,
            courseCode: data.courseCode,
            courseName: data.courseName,
            centreCode: data.centreCode,
            issuedAt: data.issuedAt,
          },
        });
        return "issued";
      });
    } catch (err) {
      if (!isUnique(err) || attempt >= 4) throw err;
    }
  }
}

// Issues every eligible candidate of an approved batch. Safe to run again after a crash:
// finished candidates come back as "exists". `failAfter` is for crash tests only.
export async function issueForBatch(
  env: EventEnvelope,
  b: Approved,
  opts: { failAfter?: number } = {},
): Promise<Record<IssueOutcome, number>> {
  const totals: Record<IssueOutcome, number> = { issued: 0, exists: 0, skipped: 0 };
  let done = 0;
  for (const c of b.candidates) {
    totals[await issueOne(env, b, c)]++;
    done++;
    if (opts.failAfter !== undefined && done >= opts.failAfter) throw new Error("simulated worker crash");
  }
  return totals;
}
