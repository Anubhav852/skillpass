import { Router } from "express";
import { z } from "zod";
import { writeAudit } from "../audit";
import { requireAuth, requireRole } from "../auth";
import { prisma } from "../db";
import { REVIEW_STATUSES, deadlineFor, stageKeyOf } from "../escalation";
import { asyncHandler, HttpError } from "../errors";
import { emit } from "../outbox";
import { parseOrThrow } from "../validate";

export const handoverRouter = Router();
const idParam = z.string().uuid();

// An officer marks themselves on or off leave. The escalation sweep reads this flag.
handoverRouter.put(
  "/district/me/leave",
  requireAuth,
  requireRole("DISTRICT_OFFICER"),
  asyncHandler(async (req, res) => {
    const body = parseOrThrow(z.object({ onLeave: z.boolean() }), req.body, "onLeave must be true or false");
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: req.user!.id }, data: { onLeave: body.onLeave } });
      await writeAudit(tx, {
        actor: req.user!,
        action: body.onLeave ? "LEAVE_STARTED" : "LEAVE_ENDED",
        targetType: "USER",
        targetId: req.user!.id,
        correlationId: res.locals.requestId,
      });
    });
    res.json({ onLeave: body.onLeave });
  }),
);

const handoverBody = z.object({ toOfficerId: z.string().uuid(), reason: z.string().trim().min(5).max(500) });

// The outgoing officer loses authority in the same transaction. Authority is the assignment row,
// so the colleague may belong to another district (leave cover).
handoverRouter.post(
  "/district/batches/:id/handover",
  requireAuth,
  requireRole("DISTRICT_OFFICER"),
  asyncHandler(async (req, res) => {
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const body = parseOrThrow(handoverBody, req.body, "A colleague and a reason of at least 5 characters are required");
    const me = req.user!.id;
    if (body.toOfficerId === me) throw new HttpError(400, "INVALID_TARGET", "Choose a colleague, not yourself");

    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM batches WHERE id = ${id} FOR UPDATE`;
      const batch = await tx.batch.findUnique({ where: { id } });
      const mine = batch ? await tx.approvalAssignment.findFirst({ where: { batchId: id, officerId: me, active: true } }) : null;
      if (!batch || !mine) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
      if (batch.status !== "DISTRICT_REVIEW") {
        throw new HttpError(409, "INVALID_STATE", "Only batches in district review can be handed over");
      }
      const round = batch.submissionCount;
      if (await tx.approvalDecision.findFirst({ where: { batchId: id, officerId: me, round } })) {
        throw new HttpError(409, "ALREADY_DECIDED", "You already decided this batch, so it cannot be handed over");
      }
      const target = await tx.user.findFirst({
        where: { id: body.toOfficerId, role: "DISTRICT_OFFICER", active: true, onLeave: false },
      });
      if (!target) throw new HttpError(400, "INVALID_TARGET", "The colleague must be an active district officer who is not on leave");
      if (await tx.approvalAssignment.findFirst({ where: { batchId: id, officerId: target.id, active: true } })) {
        throw new HttpError(409, "ALREADY_ASSIGNED", "That colleague is already assigned to this batch");
      }

      await tx.approvalAssignment.update({ where: { id: mine.id }, data: { active: false } });
      await tx.approvalAssignment.upsert({
        where: { batchId_officerId_round: { batchId: id, officerId: target.id, round } },
        update: { active: true },
        create: { batchId: id, officerId: target.id, round },
      });
      await tx.handoverRecord.create({
        data: { batchId: id, round, fromOfficerId: me, toOfficerId: target.id, reason: body.reason, initiatedBy: "OFFICER" },
      });
      await writeAudit(tx, {
        actor: req.user!, action: "HANDOVER_RECORDED", targetType: "BATCH", targetId: id, reason: body.reason,
        ruleVersionId: batch.ruleVersionId, correlationId: res.locals.requestId,
        data: { from: me, to: target.id, initiatedBy: "OFFICER" },
      });
      await emit(tx, {
        eventType: "WorkHandedOver", aggregateType: "BATCH", aggregateId: id, aggregateVersion: batch.version,
        correlationId: res.locals.requestId, data: { batchId: id, from: me, to: target.id, initiatedBy: "OFFICER" },
      });
    });
    res.json({ ok: true });
  }),
);

// State office: work that is overdue or already escalated.
handoverRouter.get(
  "/state/stuck",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (_req, res) => {
    const now = Date.now();
    const batches = await prisma.batch.findMany({
      where: { status: { in: [...REVIEW_STATUSES] } },
      orderBy: { stageEnteredAt: "asc" },
      take: 500,
      include: { course: { select: { code: true, name: true } } },
    });
    const escalations = await prisma.escalation.findMany({ where: { batchId: { in: batches.map((b) => b.id) } } });
    const items = batches.flatMap((b) => {
      const deadline = deadlineFor(b.status, b.stageEnteredAt)!;
      const kinds = escalations.filter((e) => e.batchId === b.id && e.stageKey === stageKeyOf(b)).map((e) => e.kind);
      const overdue = now >= deadline.getTime();
      if (!overdue && kinds.length === 0) return [];
      return [{
        id: b.id, status: b.status, course: b.course, centreCode: b.centreCode, districtCode: b.districtCode,
        enteredAt: b.stageEnteredAt, deadline, overdue, escalations: kinds,
      }];
    });
    res.json({ items });
  }),
);

const assignBody = z.object({ officerId: z.string().uuid(), reason: z.string().trim().min(5).max(500) });

// State office resolves an escalation by assigning an available officer to a batch in district review.
handoverRouter.post(
  "/state/batches/:id/assign",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const body = parseOrThrow(assignBody, req.body, "An officer and a reason of at least 5 characters are required");
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM batches WHERE id = ${id} FOR UPDATE`;
      const batch = await tx.batch.findUnique({ where: { id } });
      if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
      if (batch.status !== "DISTRICT_REVIEW") throw new HttpError(409, "INVALID_STATE", "The batch is not in district review");
      const officer = await tx.user.findFirst({
        where: { id: body.officerId, role: "DISTRICT_OFFICER", active: true, onLeave: false },
      });
      if (!officer) throw new HttpError(400, "INVALID_TARGET", "The officer must be active and not on leave");
      const round = batch.submissionCount;
      await tx.approvalAssignment.upsert({
        where: { batchId_officerId_round: { batchId: id, officerId: officer.id, round } },
        update: { active: true },
        create: { batchId: id, officerId: officer.id, round },
      });
      await tx.handoverRecord.create({
        data: { batchId: id, round, fromOfficerId: req.user!.id, toOfficerId: officer.id, reason: body.reason, initiatedBy: "STATE" },
      });
      await writeAudit(tx, {
        actor: req.user!, action: "ESCALATION_ASSIGNED", targetType: "BATCH", targetId: id, reason: body.reason,
        ruleVersionId: batch.ruleVersionId, correlationId: res.locals.requestId, data: { assignedTo: officer.id },
      });
      await emit(tx, {
        eventType: "WorkHandedOver", aggregateType: "BATCH", aggregateId: id, aggregateVersion: batch.version,
        correlationId: res.locals.requestId, data: { batchId: id, to: officer.id, initiatedBy: "STATE" },
      });
    });
    res.json({ ok: true });
  }),
);
