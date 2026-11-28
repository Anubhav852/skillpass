import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { writeAudit } from "../audit";
import { requireAuth, requireRole } from "../auth";
import { prisma } from "../db";
import { evaluate } from "../domain/qualification";
import { settings } from "../domain/settings";
import { parseUpload } from "../domain/uploadParser";
import { asyncHandler, HttpError } from "../errors";
import type { Prisma } from "../generated/client";
import { parseOrThrow } from "../validate";
import { centreScope, receiveFile } from "./batches";
import { step } from "./review";

export const resubmitRouter = Router();
const idParam = z.string().uuid();

// What the centre needs to fix a returned batch: every reason recorded in the current round.
resubmitRouter.get(
  "/centre/batches/:id/feedback",
  requireAuth,
  requireRole("CENTRE"),
  asyncHandler(async (req, res) => {
    const { centreCode } = centreScope(req);
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    const batch = await prisma.batch.findFirst({
      where: { id, centreCode },
      include: { decisions: true, stageDecisions: true },
    });
    if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
    const round = batch.submissionCount;
    const items = [
      ...batch.decisions.filter((d) => d.round === round).map((d) => ({ stage: "DISTRICT", decision: d.decision, reason: d.reason, at: d.createdAt })),
      ...batch.stageDecisions.filter((d) => d.round === round).map((d) => ({ stage: d.stage, decision: d.decision, reason: d.reason, at: d.createdAt })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());
    res.json({ status: batch.status, round, items });
  }),
);

// Corrected upload for a RETURNED batch. Same all-or-nothing rules as the first upload.
// The batch keeps its original rule version. After this the centre submits again (new round).
resubmitRouter.put(
  "/centre/batches/:id/upload",
  requireAuth,
  requireRole("CENTRE"),
  receiveFile,
  asyncHandler(async (req, res) => {
    const { centreCode } = centreScope(req);
    const id = parseOrThrow(idParam, req.params.id, "Batch id must be a UUID");
    if (!req.file) throw new HttpError(400, "FILE_REQUIRED", "Attach a CSV or XLSX file in the 'file' field");

    const first = await prisma.batch.findFirst({ where: { id, centreCode }, include: { ruleVersion: true } });
    if (!first) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
    step(first.status, "EDIT"); // early refusal: only a returned batch can be corrected

    const criteria = {
      minAttendance: first.ruleVersion.minAttendance,
      minMarks: first.ruleVersion.minMarks,
      practicalMinMarks: first.ruleVersion.practicalMinMarks,
    };
    const parsed = await parseUpload(
      { filename: req.file.originalname, data: req.file.buffer },
      { requirePractical: criteria.practicalMinMarks !== null, maxBytes: settings.uploadMaxBytes, maxRows: settings.uploadMaxRows },
    );
    if (!parsed.ok) {
      throw new HttpError(422, "UPLOAD_INVALID", `The file has ${parsed.errors.length} problem(s). Nothing was changed.`, { errors: parsed.errors });
    }

    const evaluated = parsed.rows.map((row) => ({
      id: randomUUID(),
      row,
      q: evaluate(criteria, { attendance: row.attendance, marks: row.marks, practicalMarks: row.practicalMarks }),
    }));
    const qualifying = evaluated.filter((e) => e.q.qualifies).length;
    const filename = req.file.originalname.slice(0, 200);

    const updated = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM batches WHERE id = ${id} FOR UPDATE`;
        const batch = await tx.batch.findFirst({ where: { id, centreCode } });
        if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
        const target = step(batch.status, "EDIT"); // RETURNED -> DRAFT

        await tx.qualificationResult.deleteMany({ where: { candidate: { batchId: id } } });
        await tx.batchCandidate.deleteMany({ where: { batchId: id } }); // old overrides are removed with them
        await tx.batchCandidate.createMany({
          data: evaluated.map((e) => ({
            id: e.id, batchId: id, rowNumber: e.row.row, name: e.row.name, phone: e.row.phone,
            attendance: e.row.attendance, marks: e.row.marks, practicalMarks: e.row.practicalMarks,
          })),
        });
        await tx.qualificationResult.createMany({
          data: evaluated.map((e) => ({
            candidateId: e.id, ruleVersionId: batch.ruleVersionId, criteriaHash: e.q.criteriaHash,
            qualifies: e.q.qualifies, checks: e.q.checks as unknown as Prisma.InputJsonValue, reasons: e.q.reasons,
          })),
        });
        const next = await tx.batch.update({
          where: { id },
          data: { status: target, candidateCount: evaluated.length, qualifyingCount: qualifying, sourceFilename: filename, version: { increment: 1 } },
        });
        await writeAudit(tx, {
          actor: req.user!,
          action: "BATCH_CORRECTED",
          targetType: "BATCH",
          targetId: id,
          oldState: batch.status,
          newState: target,
          ruleVersionId: batch.ruleVersionId,
          correlationId: res.locals.requestId,
          data: { previousCandidates: batch.candidateCount, candidates: evaluated.length, qualifying, filename },
        });
        return next;
      },
      { timeout: 30000 },
    );

    res.json({
      batch: { id: updated.id, status: updated.status },
      summary: { total: evaluated.length, qualifying, notQualifying: evaluated.length - qualifying },
    });
  }),
);
