import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import multer from "multer";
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

export const batchesRouter = Router();

// Memory storage is fine for a 5 MB limit. The size limit is enforced while the file streams in.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: settings.uploadMaxBytes, files: 1 } });

export function receiveFile(req: Request, res: Response, next: NextFunction) {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === "LIMIT_FILE_SIZE";
      return next(
        new HttpError(tooBig ? 413 : 400, tooBig ? "FILE_TOO_LARGE" : "UPLOAD_INVALID", tooBig ? "The file is too large" : err.message),
      );
    }
    next(err);
  });
}

// Scope comes from the signed token, never from the request body.
export function centreScope(req: Request) {
  const { centreCode, districtCode } = req.user!;
  if (!centreCode || !districtCode) {
    throw new HttpError(403, "FORBIDDEN", "Your account is not linked to a training centre");
  }
  return { centreCode, districtCode };
}

interface BatchRow {
  id: string;
  status: string;
  candidateCount: number;
  qualifyingCount: number;
  sourceFilename: string;
  createdAt: Date;
  course: { code: string; name: string };
  ruleVersion: { version: number };
}

function batchView(b: BatchRow) {
  return {
    id: b.id,
    status: b.status,
    course: b.course,
    ruleVersion: b.ruleVersion.version,
    candidateCount: b.candidateCount,
    qualifyingCount: b.qualifyingCount,
    notQualifyingCount: b.candidateCount - b.qualifyingCount,
    sourceFilename: b.sourceFilename,
    createdAt: b.createdAt,
  };
}

const include = { course: { select: { code: true, name: true } }, ruleVersion: { select: { version: true } } } as const;

// The centre's own batches only (ownership is part of the query).
batchesRouter.get(
  "/centre/batches",
  requireAuth,
  requireRole("CENTRE"),
  asyncHandler(async (req, res) => {
    const { centreCode, districtCode } = centreScope(req);
    const batches = await prisma.batch.findMany({ where: { centreCode }, orderBy: { createdAt: "desc" }, include });
    res.json({ items: batches.map(batchView), scope: { role: "CENTRE", districtCode, centreCode } });
  }),
);

batchesRouter.get(
  "/centre/batches/:id",
  requireAuth,
  requireRole("CENTRE"),
  asyncHandler(async (req, res) => {
    const { centreCode } = centreScope(req);
    const id = parseOrThrow(z.string().uuid(), req.params.id, "Batch id must be a UUID");
    // Someone else's batch looks exactly like a missing one: 404, not 403.
    const batch = await prisma.batch.findFirst({
      where: { id, centreCode },
      include: { ...include, candidates: { orderBy: { rowNumber: "asc" }, include: { result: true } } },
    });
    if (!batch) throw new HttpError(404, "BATCH_NOT_FOUND", "Batch not found");
    res.json({
      batch: {
        ...batchView(batch),
        candidates: batch.candidates.map((c) => ({
          row: c.rowNumber,
          name: c.name,
          phone: c.phone,
          attendance: c.attendance,
          marks: c.marks,
          practicalMarks: c.practicalMarks,
          qualifies: c.result?.qualifies ?? false,
          reasons: c.result?.reasons ?? [],
        })),
      },
    });
  }),
);

// Upload = validate everything first, then save batch + candidates + results + audit in ONE transaction.
batchesRouter.post(
  "/centre/batches",
  requireAuth,
  requireRole("CENTRE"),
  receiveFile,
  asyncHandler(async (req, res) => {
    const { centreCode, districtCode } = centreScope(req);
    const courseId = parseOrThrow(z.string().uuid(), req.body?.courseId, "courseId must be a UUID");
    if (!req.file) throw new HttpError(400, "FILE_REQUIRED", "Attach a CSV or XLSX file in the 'file' field");

    const course = await prisma.course.findFirst({
      where: { id: courseId, active: true },
      include: { ruleVersions: { orderBy: { version: "desc" }, take: 1 } },
    });
    const rule = course?.ruleVersions[0];
    if (!course || !rule) throw new HttpError(404, "COURSE_NOT_FOUND", "Course not found");

    const criteria = {
      minAttendance: rule.minAttendance,
      minMarks: rule.minMarks,
      practicalMinMarks: rule.practicalMinMarks,
    };

    const parsed = await parseUpload(
      { filename: req.file.originalname, data: req.file.buffer },
      {
        requirePractical: criteria.practicalMinMarks !== null,
        maxBytes: settings.uploadMaxBytes,
        maxRows: settings.uploadMaxRows,
      },
    );
    if (!parsed.ok) {
      throw new HttpError(422, "UPLOAD_INVALID", `The file has ${parsed.errors.length} problem(s). Nothing was saved.`, {
        errors: parsed.errors,
      });
    }

    const evaluated = parsed.rows.map((row) => ({
      id: randomUUID(),
      row,
      q: evaluate(criteria, { attendance: row.attendance, marks: row.marks, practicalMarks: row.practicalMarks }),
    }));
    const qualifying = evaluated.filter((e) => e.q.qualifies).length;
    const filename = req.file.originalname.slice(0, 200);

    const batch = await prisma.$transaction(
      async (tx) => {
        const created = await tx.batch.create({
          data: {
            courseId,
            ruleVersionId: rule.id,
            centreCode,
            districtCode,
            createdById: req.user!.id,
            candidateCount: evaluated.length,
            qualifyingCount: qualifying,
            sourceFilename: filename,
          },
        });
        await tx.batchCandidate.createMany({
          data: evaluated.map((e) => ({
            id: e.id,
            batchId: created.id,
            rowNumber: e.row.row,
            name: e.row.name,
            phone: e.row.phone,
            attendance: e.row.attendance,
            marks: e.row.marks,
            practicalMarks: e.row.practicalMarks,
          })),
        });
        await tx.qualificationResult.createMany({
          data: evaluated.map((e) => ({
            candidateId: e.id,
            ruleVersionId: rule.id,
            criteriaHash: e.q.criteriaHash,
            qualifies: e.q.qualifies,
            checks: e.q.checks as unknown as Prisma.InputJsonValue,
            reasons: e.q.reasons,
          })),
        });
        await writeAudit(tx, {
          actor: req.user!,
          action: "BATCH_UPLOADED",
          targetType: "BATCH",
          targetId: created.id,
          newState: "DRAFT",
          ruleVersionId: rule.id,
          correlationId: res.locals.requestId,
          data: { candidates: evaluated.length, qualifying, filename, ruleVersion: rule.version },
        });
        return created;
      },
      { timeout: 30000 },
    );

    res.status(201).json({
      batch: {
        id: batch.id,
        status: batch.status,
        course: { code: course.code, name: course.name },
        ruleVersion: rule.version,
      },
      summary: { total: evaluated.length, qualifying, notQualifying: evaluated.length - qualifying },
    });
  }),
);
