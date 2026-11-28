import type { Request } from "express";
import { Router } from "express";
import { z } from "zod";
import { writeAudit } from "../audit";
import { requireAuth, requireRole } from "../auth";
import { prisma } from "../db";
import {
  InvalidTransitionError,
  isLargeBatch,
  nextStatus,
  type BatchAction,
  type BatchStatus,
} from "../domain/batchStateMachine";
import { settings } from "../domain/settings";
import { asyncHandler, HttpError } from "../errors";
import { emit } from "../outbox";
import { isUniqueViolation, parseOrThrow } from "../validate";
import { centreScope } from "./batches";

export const reviewRouter = Router();

const idParam = z.string().uuid();

// Asks the state machine for the next state; an illegal move becomes a 409.
export function step(status: BatchStatus, action: BatchAction, ctx = { isLarge: false }): BatchStatus {
  try {
    return nextStatus(status, action, ctx);
  } catch (err) {
    if (err instanceof InvalidTransitionError) throw new HttpError(409, "INVALID_TRANSITION", err.message);
    throw err;
  }
}

function districtScope(req: Request): string {
  const district = req.user!.districtCode;
  if (!district) throw new HttpError(403, "FORBIDDEN", "Your account is not linked to a district");
  return district;
}

// ---------- Centre submits a batch ----------

reviewRouter.post(
  "/centre/batches/:id/submit",
  requireAuth,
  requireRole("CENTRE"),
  asyncHandler(async (req, res) => {
    const { centreCode } = centreScope(req);
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");

    const updated = await prisma.$transaction(async (tx) => {
      // Row lock: a second submit waits here, then sees the new status and is refused.
      await tx.$queryRaw`SELECT id FROM batches WHERE id = ${id} FOR UPDATE`;
      const batch = await tx.batch.findFirst({ where: { id, centreCode } });
      if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");

      step(batch.status, "SUBMIT");
      const target = step("SUBMITTED", "ASSIGN_DISTRICT"); // system step, same transaction

      const officers = await tx.user.findMany({
        where: { role: "DISTRICT_OFFICER", districtCode: batch.districtCode, active: true },
        select: { id: true },
      });
      if (officers.length < 2) {
        throw new HttpError(409, "NOT_ENOUGH_OFFICERS", "This district has fewer than two active officers to review the batch");
      }

      const round = batch.submissionCount + 1;
      const next = await tx.batch.update({
        where: { id },
        data: { status: target, version: { increment: 1 }, submissionCount: round },
      });
      await tx.approvalAssignment.updateMany({ where: { batchId: id }, data: { active: false } });
      await tx.approvalAssignment.createMany({ data: officers.map((o) => ({ batchId: id, officerId: o.id, round })) });

      await writeAudit(tx, {
        actor: req.user!,
        action: "BATCH_SUBMITTED",
        targetType: "BATCH",
        targetId: id,
        oldState: batch.status,
        newState: target,
        ruleVersionId: batch.ruleVersionId,
        correlationId: res.locals.requestId,
        data: { round, assignedOfficers: officers.length },
      });
      await emit(tx, {
        eventType: "BatchSubmitted",
        aggregateType: "BATCH",
        aggregateId: id,
        aggregateVersion: next.version,
        correlationId: res.locals.requestId,
        data: {
          batchId: id,
          courseId: batch.courseId,
          ruleVersionId: batch.ruleVersionId,
          centreCode: batch.centreCode,
          districtCode: batch.districtCode,
          candidateCount: batch.candidateCount,
          qualifyingCount: batch.qualifyingCount,
          round,
        },
      });
      return next;
    });

    res.json({ batch: { id: updated.id, status: updated.status } });
  }),
);

// ---------- District officer ----------

interface DecisionRow {
  round: number;
  officerId: string;
  decision: string;
  reason: string | null;
}

// Progress of the current round. If the batch is still in review after two or more decisions,
// they must disagree, so it needs resolution.
function progress(b: { submissionCount: number; decisions: DecisionRow[] }, officerId: string) {
  const current = b.decisions.filter((d) => d.round === b.submissionCount);
  const count = (kind: string) => current.filter((d) => d.decision === kind).length;
  return {
    approve: count("APPROVE"),
    reject: count("REJECT"),
    return: count("RETURN"),
    iDecided: current.some((d) => d.officerId === officerId),
    needsResolution: current.length >= 2,
  };
}

const include = { course: { select: { code: true, name: true } }, ruleVersion: { select: { version: true } } } as const;

// Only batches assigned to this officer and still in district review.
reviewRouter.get(
  "/district/queue",
  requireAuth,
  requireRole("DISTRICT_OFFICER"),
  asyncHandler(async (req, res) => {
    const districtCode = districtScope(req);
    const batches = await prisma.batch.findMany({
      where: {
        status: "DISTRICT_REVIEW",
        districtCode,
        assignments: { some: { officerId: req.user!.id, active: true } },
      },
      orderBy: { updatedAt: "asc" },
      include: { ...include, decisions: true },
    });
    res.json({
      items: batches.map((b) => ({
        id: b.id,
        status: b.status,
        course: b.course,
        ruleVersion: b.ruleVersion.version,
        centreCode: b.centreCode,
        candidateCount: b.candidateCount,
        qualifyingCount: b.qualifyingCount,
        progress: progress(b, req.user!.id),
      })),
      scope: { role: "DISTRICT_OFFICER", districtCode, centreCode: null },
    });
  }),
);

reviewRouter.get(
  "/district/batches/:id",
  requireAuth,
  requireRole("DISTRICT_OFFICER"),
  asyncHandler(async (req, res) => {
    const districtCode = districtScope(req);
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const batch = await prisma.batch.findFirst({
      where: { id, districtCode, assignments: { some: { officerId: req.user!.id, active: true } } },
      include: { ...include, decisions: true, candidates: { orderBy: { rowNumber: "asc" }, include: { result: true } } },
    });
    if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
    res.json({
      batch: {
        id: batch.id,
        status: batch.status,
        course: batch.course,
        ruleVersion: batch.ruleVersion.version,
        centreCode: batch.centreCode,
        candidateCount: batch.candidateCount,
        qualifyingCount: batch.qualifyingCount,
        progress: progress(batch, req.user!.id),
        decisions: batch.decisions
          .filter((d) => d.round === batch.submissionCount)
          .map((d) => ({ decision: d.decision, reason: d.reason, mine: d.officerId === req.user!.id, at: d.createdAt })),
        candidates: batch.candidates.map((c) => ({
          row: c.rowNumber,
          name: c.name,
          qualifies: c.result?.qualifies ?? false,
          reasons: c.result?.reasons ?? [],
        })),
      },
    });
  }),
);

const decisionBody = z.object({
  decision: z.enum(["APPROVE", "REJECT", "RETURN"]),
  reason: z.string().trim().max(1000).optional(),
});

const ACTION = { APPROVE: "DISTRICT_APPROVE", RETURN: "DISTRICT_RETURN", REJECT: "DISTRICT_REJECT" } as const;

reviewRouter.post(
  "/district/batches/:id/decision",
  requireAuth,
  requireRole("DISTRICT_OFFICER"),
  asyncHandler(async (req, res) => {
    const districtCode = districtScope(req);
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const body = parseOrThrow(decisionBody, req.body, "Invalid decision");
    if (body.decision !== "APPROVE" && (body.reason?.length ?? 0) < 5) {
      throw new HttpError(400, "REASON_REQUIRED", "A reason of at least 5 characters is required to reject or return a batch");
    }
    const officerId = req.user!.id;

    try {
      const outcome = await prisma.$transaction(async (tx) => {
        // Lock first, then read: simultaneous decisions on one batch run one after the other.
        await tx.$queryRaw`SELECT id FROM batches WHERE id = ${id} FOR UPDATE`;
        const batch = await tx.batch.findFirst({
          where: { id, districtCode, assignments: { some: { officerId, active: true } } },
        });
        if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
        step(batch.status, ACTION[body.decision]); // refuses unless the batch is in district review

        const round = batch.submissionCount;
        const already = await tx.approvalDecision.findUnique({
          where: { batchId_officerId_round: { batchId: id, officerId, round } },
        });
        if (already) throw new HttpError(409, "ALREADY_DECIDED", "You have already recorded a decision on this batch");

        await tx.approvalDecision.create({
          data: { batchId: id, officerId, round, decision: body.decision, reason: body.reason },
        });
        const current = await tx.approvalDecision.findMany({ where: { batchId: id, round } });

        // Two distinct officers (guaranteed by the unique constraint) must give the same decision.
        const agreed = (["APPROVE", "RETURN", "REJECT"] as const).find(
          (kind) => current.filter((d) => d.decision === kind).length >= 2,
        );

        let newStatus: BatchStatus = batch.status;
        let version = batch.version;
        if (agreed) {
          const isLarge = isLargeBatch(batch.candidateCount, settings.qualityReviewMinCandidates);
          newStatus = step(batch.status, ACTION[agreed], { isLarge });
          const next = await tx.batch.update({
            where: { id },
            data: { status: newStatus, version: { increment: 1 } },
          });
          version = next.version;
        }
        const needsResolution = !agreed && current.length >= 2;

        await writeAudit(tx, {
          actor: req.user!,
          action: "DISTRICT_DECISION_RECORDED",
          targetType: "BATCH",
          targetId: id,
          reason: body.reason,
          oldState: batch.status,
          newState: newStatus,
          ruleVersionId: batch.ruleVersionId,
          correlationId: res.locals.requestId,
          data: { decision: body.decision, round, advanced: Boolean(agreed), needsResolution },
        });
        await emit(tx, {
          eventType: "DistrictDecisionRecorded",
          aggregateType: "BATCH",
          aggregateId: id,
          aggregateVersion: version,
          correlationId: res.locals.requestId,
          data: { batchId: id, officerId, round, decision: body.decision, resultingStatus: newStatus, needsResolution },
        });
        return { newStatus, advanced: Boolean(agreed), needsResolution };
      });

      res.json({
        decision: body.decision,
        batchStatus: outcome.newStatus,
        advanced: outcome.advanced,
        needsResolution: outcome.needsResolution,
      });
    } catch (err) {
      // Backstop: the unique constraint refused a second decision from the same officer.
      if (isUniqueViolation(err)) throw new HttpError(409, "ALREADY_DECIDED", "You have already recorded a decision on this batch");
      throw err;
    }
  }),
);
