import { randomUUID } from "node:crypto";
import { writeAudit } from "./audit";
import { prisma } from "./db";
import type { Batch, Prisma } from "./generated/client";
import { emit } from "./outbox";

type Tx = Prisma.TransactionClient;
const HOUR = 3_600_000;

const num = (key: string, fallback: number) => {
  const n = Number(process.env[key]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Configurable through the environment. Defaults: 48h district, 24h quality, 72h state, reminder at 75%.
const SLA_HOURS: Record<string, number> = {
  DISTRICT_REVIEW: num("DISTRICT_SLA_HOURS", 48),
  QUALITY_REVIEW: num("QUALITY_SLA_HOURS", 24),
  STATE_REVIEW: num("STATE_SLA_HOURS", 72),
};
const REMINDER_PERCENT = num("ESCALATION_REMINDER_PERCENT", 75);

export const REVIEW_STATUSES = ["DISTRICT_REVIEW", "QUALITY_REVIEW", "STATE_REVIEW"] as const;

export function deadlineFor(status: string, enteredAt: Date): Date | null {
  const hours = SLA_HOURS[status];
  return hours === undefined ? null : new Date(enteredAt.getTime() + hours * HOUR);
}

// One stage of one submission round. Used as the escalation de-duplication key.
export function stageKeyOf(b: { status: string; submissionCount: number }): string {
  return `${b.status}:${b.submissionCount}`;
}

type Detail = Record<string, Prisma.InputJsonValue>;

// Records an escalation once. Returns true only the first time.
async function recordOnce(tx: Tx, batch: Batch, kind: string, detail: Detail): Promise<boolean> {
  const created = await tx.escalation.createMany({
    data: [{ batchId: batch.id, stageKey: stageKeyOf(batch), kind, detail }],
    skipDuplicates: true,
  });
  if (created.count === 0) return false;
  const correlationId = randomUUID();
  await writeAudit(tx, {
    actor: null,
    action: `ESCALATION_${kind}`,
    targetType: "BATCH",
    targetId: batch.id,
    oldState: batch.status,
    newState: batch.status,
    ruleVersionId: batch.ruleVersionId,
    correlationId,
    data: detail,
  });
  await emit(tx, {
    eventType: "EscalationRaised",
    aggregateType: "BATCH",
    aggregateId: batch.id,
    aggregateVersion: batch.version,
    correlationId,
    data: { batchId: batch.id, kind, status: batch.status, ...detail },
  });
  return true;
}

// District review needs two matching decisions. If too few officers can still decide
// (leave, deactivated), hand the absent officers' work to available colleagues.
async function rebalanceDistrict(tx: Tx, batch: Batch): Promise<{ reassigned: number; sufficient: boolean }> {
  const round = batch.submissionCount;
  const all = await tx.approvalAssignment.findMany({ where: { batchId: batch.id, round } });
  const active = all.filter((a) => a.active);
  const decisions = await tx.approvalDecision.findMany({ where: { batchId: batch.id, round } });
  const decided = new Set(decisions.map((d) => d.officerId));
  const users = await tx.user.findMany({ where: { id: { in: active.map((a) => a.officerId) } } });
  const usable = new Map(users.map((u) => [u.id, u.active && !u.onLeave]));

  const pending = active.filter((a) => !decided.has(a.officerId));
  const absent = pending.filter((a) => !usable.get(a.officerId));
  let available = pending.length - absent.length;
  const sufficient = () => decisions.length + available >= 2 && !(decisions.length >= 2 && available === 0);

  let reassigned = 0;
  for (const gone of absent) {
    if (sufficient()) break;
    const taken = all.map((a) => a.officerId);
    const candidates = await tx.user.findMany({
      where: { role: "DISTRICT_OFFICER", active: true, onLeave: false, id: { notIn: taken } },
    });
    if (candidates.length === 0) break;
    const loads = await tx.approvalAssignment.groupBy({
      by: ["officerId"],
      where: { active: true, officerId: { in: candidates.map((c) => c.id) } },
      _count: { _all: true },
    });
    const load = new Map(loads.map((l) => [l.officerId, l._count._all]));
    // Same district first, then the least busy colleague.
    candidates.sort(
      (x, y) =>
        Number(y.districtCode === batch.districtCode) - Number(x.districtCode === batch.districtCode) ||
        (load.get(x.id) ?? 0) - (load.get(y.id) ?? 0),
    );
    const target = candidates[0];

    await tx.approvalAssignment.update({ where: { id: gone.id }, data: { active: false } });
    await tx.approvalAssignment.create({ data: { batchId: batch.id, officerId: target.id, round } });
    await tx.handoverRecord.create({
      data: {
        batchId: batch.id, round, fromOfficerId: gone.officerId, toOfficerId: target.id,
        reason: "Officer unavailable (leave or inactive)", initiatedBy: "SYSTEM",
      },
    });
    const correlationId = randomUUID();
    await writeAudit(tx, {
      actor: null, action: "HANDOVER_RECORDED", targetType: "BATCH", targetId: batch.id,
      reason: "Officer unavailable (leave or inactive)", ruleVersionId: batch.ruleVersionId, correlationId,
      data: { from: gone.officerId, to: target.id, initiatedBy: "SYSTEM" },
    });
    await emit(tx, {
      eventType: "WorkHandedOver", aggregateType: "BATCH", aggregateId: batch.id, aggregateVersion: batch.version,
      correlationId, data: { batchId: batch.id, from: gone.officerId, to: target.id, initiatedBy: "SYSTEM" },
    });
    all.push({ ...gone, officerId: target.id });
    available += 1;
    reassigned += 1;
  }
  return { reassigned, sufficient: sufficient() };
}

interface SweepTotals {
  reminders: number;
  reassigned: number;
  escalated: number;
}

async function processBatch(id: string, now: Date): Promise<SweepTotals> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM batches WHERE id = ${id} FOR UPDATE`;
      const out: SweepTotals = { reminders: 0, reassigned: 0, escalated: 0 };
      const b = await tx.batch.findUnique({ where: { id } });
      if (!b) return out;
      const deadline = deadlineFor(b.status, b.stageEnteredAt);
      if (!deadline) return out;

      const slaMs = SLA_HOURS[b.status] * HOUR;
      const remindAt = b.stageEnteredAt.getTime() + (slaMs * REMINDER_PERCENT) / 100;
      if (now.getTime() < remindAt) return out;

      if (await recordOnce(tx, b, "REMINDER", { deadline: deadline.toISOString() })) out.reminders++;

      if (b.status === "DISTRICT_REVIEW") {
        const r = await rebalanceDistrict(tx, b);
        out.reassigned += r.reassigned;
        if (!r.sufficient) {
          const reason = "Not enough available officers to reach two matching decisions";
          if (await recordOnce(tx, b, "CAPACITY_ESCALATED", { reason })) out.escalated++;
        }
      }
      if (now.getTime() >= deadline.getTime() && (await recordOnce(tx, b, "OVERDUE_ESCALATED", { deadline: deadline.toISOString() }))) {
        out.escalated++;
      }
      return out;
    },
    { timeout: 30000 },
  );
}

// Run on a timer by the service. Tests pass `now` and `batchIds` to stay deterministic and isolated.
export async function runEscalationSweep(opts: { now?: Date; batchIds?: string[] } = {}): Promise<SweepTotals> {
  const now = opts.now ?? new Date();
  const batches = await prisma.batch.findMany({
    where: { status: { in: [...REVIEW_STATUSES] }, ...(opts.batchIds ? { id: { in: opts.batchIds } } : {}) },
    select: { id: true },
  });
  const total: SweepTotals = { reminders: 0, reassigned: 0, escalated: 0 };
  for (const b of batches) {
    const r = await processBatch(b.id, now);
    total.reminders += r.reminders;
    total.reassigned += r.reassigned;
    total.escalated += r.escalated;
  }
  return total;
}
