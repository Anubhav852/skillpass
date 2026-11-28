import type { Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { writeAudit } from "../audit";
import { requireAuth, requireRole } from "../auth";
import { prisma } from "../db";
import type { BatchAction, BatchStatus } from "../domain/batchStateMachine";
import { asyncHandler, HttpError } from "../errors";
import { BatchStatus as DbBatchStatus, type Batch, type Prisma } from "../generated/client";
import { emit } from "../outbox";
import { isUniqueViolation, parseOrThrow } from "../validate";
import { step } from "./review";

export const stagesRouter = Router();

const idParam = z.string().uuid();
type Tx = Prisma.TransactionClient;

async function lock(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM batches WHERE id = ${id} FOR UPDATE`;
}

// ---------- shared views ----------

const fullInclude = {
  course: { select: { code: true, name: true } },
  ruleVersion: { select: { version: true } },
  candidates: { orderBy: { rowNumber: "asc" }, include: { result: true, override: true } },
  decisions: true,
  stageDecisions: true,
} as const;

type FullBatch = Prisma.BatchGetPayload<{ include: typeof fullInclude }>;

function detailView(b: FullBatch) {
  const history = [
    ...b.decisions.map((d) => ({ stage: "DISTRICT", round: d.round, decision: d.decision, reason: d.reason, at: d.createdAt })),
    ...b.stageDecisions.map((d) => ({ stage: d.stage, round: d.round, decision: d.decision, reason: d.reason, at: d.createdAt })),
  ].sort((x, y) => x.at.getTime() - y.at.getTime());
  return {
    id: b.id,
    status: b.status,
    course: b.course,
    ruleVersion: b.ruleVersion.version,
    centreCode: b.centreCode,
    districtCode: b.districtCode,
    candidateCount: b.candidateCount,
    qualifyingCount: b.qualifyingCount,
    candidates: b.candidates.map((c) => ({
      id: c.id,
      row: c.rowNumber,
      name: c.name,
      qualifies: c.result?.qualifies ?? false,
      reasons: c.result?.reasons ?? [],
      overridden: Boolean(c.override),
      overrideReason: c.override?.reason ?? null,
    })),
    history,
  };
}

function listView(b: { id: string; status: string; centreCode: string; districtCode: string; candidateCount: number; qualifyingCount: number; course: { code: string; name: string }; ruleVersion: { version: number } }) {
  return {
    id: b.id,
    status: b.status,
    course: b.course,
    ruleVersion: b.ruleVersion.version,
    centreCode: b.centreCode,
    districtCode: b.districtCode,
    candidateCount: b.candidateCount,
    qualifyingCount: b.qualifyingCount,
  };
}

const listInclude = { course: { select: { code: true, name: true } }, ruleVersion: { select: { version: true } } } as const;

// ---------- shared decision recorder ----------

interface StageArgs {
  tx: Tx;
  req: Request;
  res: Response;
  batch: Batch;
  stage: "QUALITY" | "STATE";
  decision: string;
  reason?: string;
  action: BatchAction;
  eventType: string;
  extra?: Record<string, Prisma.InputJsonValue>;
}

// One decision per stage per round, one state change, one audit record, one outbox event.
async function recordStage(a: StageArgs): Promise<BatchStatus> {
  const { tx, req, res, batch } = a;
  const newStatus = step(batch.status, a.action);
  const round = batch.submissionCount;

  const existing = await tx.stageDecision.findUnique({
    where: { batchId_stage_round: { batchId: batch.id, stage: a.stage, round } },
  });
  if (existing) throw new HttpError(409, "ALREADY_DECIDED", "A decision for this review stage was already recorded");

  await tx.stageDecision.create({
    data: { batchId: batch.id, stage: a.stage, round, actorId: req.user!.id, decision: a.decision, reason: a.reason },
  });
  const next = await tx.batch.update({ where: { id: batch.id }, data: { status: newStatus, version: { increment: 1 } } });

  await writeAudit(tx, {
    actor: req.user!,
    action: `${a.stage}_DECISION_RECORDED`,
    targetType: "BATCH",
    targetId: batch.id,
    reason: a.reason,
    oldState: batch.status,
    newState: newStatus,
    ruleVersionId: batch.ruleVersionId,
    correlationId: res.locals.requestId,
    data: { decision: a.decision, round },
  });
  await emit(tx, {
    eventType: a.eventType,
    aggregateType: "BATCH",
    aggregateId: batch.id,
    aggregateVersion: next.version,
    correlationId: res.locals.requestId,
    data: {
      batchId: batch.id,
      round,
      decision: a.decision,
      reason: a.reason ?? null,
      resultingStatus: newStatus,
      actorId: req.user!.id,
      ...(a.extra ?? {}),
    },
  });
  return newStatus;
}

function needReason(decision: string, reason: string | undefined, needing: string[]) {
  if (needing.includes(decision) && (reason?.length ?? 0) < 5) {
    throw new HttpError(400, "REASON_REQUIRED", "A reason of at least 5 characters is required");
  }
}

// ---------- Quality team ----------

stagesRouter.get(
  "/quality/queue",
  requireAuth,
  requireRole("QUALITY"),
  asyncHandler(async (_req, res) => {
    const batches = await prisma.batch.findMany({
      where: { status: "QUALITY_REVIEW" },
      orderBy: { updatedAt: "asc" },
      include: listInclude,
    });
    res.json({ items: batches.map(listView), scope: { role: "QUALITY", districtCode: null, centreCode: null } });
  }),
);

stagesRouter.get(
  "/quality/batches/:id",
  requireAuth,
  requireRole("QUALITY"),
  asyncHandler(async (req, res) => {
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const batch = await prisma.batch.findFirst({ where: { id, status: "QUALITY_REVIEW" }, include: fullInclude });
    if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
    res.json({ batch: detailView(batch) });
  }),
);

const qualityBody = z.object({ decision: z.enum(["PASS", "RETURN"]), reason: z.string().trim().max(1000).optional() });
const QUALITY_ACTION = { PASS: "QUALITY_PASS", RETURN: "QUALITY_RETURN" } as const;

stagesRouter.post(
  "/quality/batches/:id/decision",
  requireAuth,
  requireRole("QUALITY"),
  asyncHandler(async (req, res) => {
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const body = parseOrThrow(qualityBody, req.body, "Invalid decision");
    needReason(body.decision, body.reason, ["RETURN"]);
    try {
      const status = await prisma.$transaction(async (tx) => {
        await lock(tx, id);
        const batch = await tx.batch.findUnique({ where: { id } });
        if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
        return recordStage({
          tx, req, res, batch, stage: "QUALITY", decision: body.decision, reason: body.reason,
          action: QUALITY_ACTION[body.decision], eventType: "QualityReviewCompleted",
        });
      });
      res.json({ decision: body.decision, batchStatus: status });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, "ALREADY_DECIDED", "A decision was already recorded");
      throw err;
    }
  }),
);

// ---------- State office ----------

const statusQuery = z.nativeEnum(DbBatchStatus).default("STATE_REVIEW");

stagesRouter.get(
  "/state/batches",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const status = parseOrThrow(statusQuery, req.query.status, "Unknown status");
    const batches = await prisma.batch.findMany({ where: { status }, orderBy: { updatedAt: "asc" }, take: 200, include: listInclude });
    res.json({ items: batches.map(listView) });
  }),
);

stagesRouter.get(
  "/state/batches/:id",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const batch = await prisma.batch.findUnique({ where: { id }, include: fullInclude });
    if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
    res.json({ batch: detailView(batch) });
  }),
);

const overrideBody = z.object({ candidateId: z.string().uuid(), reason: z.string().trim().min(10).max(1000) });

// A non-qualifying candidate can only be issued with a named actor and a reason.
stagesRouter.post(
  "/state/batches/:id/overrides",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const body = parseOrThrow(overrideBody, req.body, "An override needs a candidate and a reason of at least 10 characters");
    try {
      await prisma.$transaction(async (tx) => {
        await lock(tx, id);
        const batch = await tx.batch.findUnique({ where: { id } });
        if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
        if (batch.status !== "STATE_REVIEW") {
          throw new HttpError(409, "INVALID_STATE", "Overrides can only be recorded while the batch is in state review");
        }
        const candidate = await tx.batchCandidate.findFirst({
          where: { id: body.candidateId, batchId: id },
          include: { result: true, override: true },
        });
        if (!candidate) throw new HttpError(404, "CANDIDATE_NOT_FOUND", "Candidate not found in this batch");
        if (candidate.result?.qualifies) throw new HttpError(409, "ALREADY_QUALIFIES", "This candidate already qualifies, no override needed");
        if (candidate.override) throw new HttpError(409, "ALREADY_OVERRIDDEN", "An override is already recorded for this candidate");

        await tx.candidateOverride.create({
          data: { batchId: id, candidateId: candidate.id, actorId: req.user!.id, reason: body.reason },
        });
        await writeAudit(tx, {
          actor: req.user!,
          action: "OVERRIDE_RECORDED",
          targetType: "BATCH",
          targetId: id,
          reason: body.reason,
          ruleVersionId: batch.ruleVersionId,
          correlationId: res.locals.requestId,
          data: { candidateId: candidate.id, name: candidate.name, failedChecks: candidate.result?.reasons ?? [] },
        });
        await emit(tx, {
          eventType: "OverrideRecorded",
          aggregateType: "BATCH",
          aggregateId: id,
          aggregateVersion: batch.version,
          correlationId: res.locals.requestId,
          data: { batchId: id, candidateId: candidate.id, actorId: req.user!.id, reason: body.reason },
        });
      });
      res.status(201).json({ ok: true });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, "ALREADY_OVERRIDDEN", "An override is already recorded for this candidate");
      throw err;
    }
  }),
);

const stateBody = z.object({ decision: z.enum(["APPROVE", "RETURN", "REJECT"]), reason: z.string().trim().max(1000).optional() });
const STATE_ACTION = { APPROVE: "STATE_APPROVE", RETURN: "STATE_RETURN", REJECT: "STATE_REJECT" } as const;

stagesRouter.post(
  "/state/batches/:id/decision",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const body = parseOrThrow(stateBody, req.body, "Invalid decision");
    needReason(body.decision, body.reason, ["RETURN", "REJECT"]);
    try {
      const status = await prisma.$transaction(
        async (tx) => {
          await lock(tx, id);
          const batch = await tx.batch.findUnique({ where: { id }, include: { course: true, ruleVersion: true } });
          if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");

          let eventType = "StateDecisionRecorded";
          let extra: Record<string, Prisma.InputJsonValue> | undefined;

          if (body.decision === "APPROVE") {
            step(batch.status, "STATE_APPROVE"); // refuse early if not in state review
            const candidates = await tx.batchCandidate.findMany({
              where: { batchId: id },
              orderBy: { rowNumber: "asc" },
              include: { result: true, override: true },
            });
            // Eligible = qualifies by rule, or has a state-office override with a reason.
            const eligible = candidates.filter((c) => c.result?.qualifies || c.override);
            if (eligible.length === 0) throw new HttpError(409, "NOTHING_TO_ISSUE", "No candidate qualifies or has an override");
            eventType = "BatchApproved";
            extra = {
              courseCode: batch.course.code,
              courseName: batch.course.name,
              ruleVersion: batch.ruleVersion.version,
              ruleVersionId: batch.ruleVersionId,
              centreCode: batch.centreCode,
              districtCode: batch.districtCode,
              candidates: eligible.map((c) => ({
                candidateId: c.id,
                row: c.rowNumber,
                name: c.name,
                phone: c.phone,
                criteriaHash: c.result?.criteriaHash ?? "",
                qualifiedByRule: Boolean(c.result?.qualifies),
                overridden: Boolean(c.override),
              })),
            };
          }

          return recordStage({
            tx, req, res, batch, stage: "STATE", decision: body.decision, reason: body.reason,
            action: STATE_ACTION[body.decision], eventType, extra,
          });
        },
        { timeout: 30000 },
      );
      res.json({ decision: body.decision, batchStatus: status });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, "ALREADY_DECIDED", "A decision was already recorded");
      throw err;
    }
  }),
);
