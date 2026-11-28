import { Router } from "express";
import { z } from "zod";
import { writeAudit } from "../audit";
import { requireAuth, requireRole } from "../auth";
import { prisma } from "../db";
import { criteriaHash, validateCriteria, type RuleCriteria } from "../domain/qualification";
import { asyncHandler, HttpError } from "../errors";
import { isUniqueViolation, parseOrThrow } from "../validate";

export const coursesRouter = Router();

const ruleBody = z.object({
  minAttendance: z.number(),
  minMarks: z.number(),
  practicalMinMarks: z.number().nullable(),
});
const courseBody = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/, "letters, digits and dashes only"),
  name: z.string().trim().min(2).max(100),
  rule: ruleBody,
});
const idParam = z.string().uuid();

interface RuleRow {
  id: string;
  version: number;
  minAttendance: number;
  minMarks: number;
  practicalMinMarks: number | null;
  createdAt: Date;
}

function ruleView(v: RuleRow) {
  return {
    id: v.id,
    version: v.version,
    minAttendance: v.minAttendance,
    minMarks: v.minMarks,
    practicalMinMarks: v.practicalMinMarks,
    createdAt: v.createdAt,
  };
}

function checkedCriteria(input: RuleCriteria): RuleCriteria {
  const problems = validateCriteria(input);
  if (problems.length > 0) throw new HttpError(400, "VALIDATION_ERROR", "The rule numbers are not valid", problems);
  return input;
}

// Courses with their current rule. Centres pick from this list when uploading.
coursesRouter.get(
  "/courses",
  requireAuth,
  requireRole("CENTRE", "STATE"),
  asyncHandler(async (_req, res) => {
    const courses = await prisma.course.findMany({
      where: { active: true },
      orderBy: { code: "asc" },
      include: { ruleVersions: { orderBy: { version: "desc" }, take: 1 } },
    });
    res.json({
      courses: courses.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        currentRule: c.ruleVersions[0] ? ruleView(c.ruleVersions[0]) : null,
      })),
    });
  }),
);

// State office creates a course together with its first rule version.
coursesRouter.post(
  "/state/courses",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const body = parseOrThrow(courseBody, req.body, "Invalid course");
    const criteria = checkedCriteria(body.rule);
    try {
      const created = await prisma.$transaction(async (tx) => {
        const course = await tx.course.create({
          data: {
            code: body.code.toUpperCase(),
            name: body.name,
            ruleVersions: {
              create: { version: 1, ...criteria, criteriaHash: criteriaHash(criteria), createdById: req.user!.id },
            },
          },
          include: { ruleVersions: true },
        });
        await writeAudit(tx, {
          actor: req.user!,
          action: "COURSE_CREATED",
          targetType: "COURSE",
          targetId: course.id,
          newState: "ACTIVE",
          ruleVersionId: course.ruleVersions[0].id,
          correlationId: res.locals.requestId,
          data: { code: course.code, rule: { ...criteria } },
        });
        return course;
      });
      res.status(201).json({
        course: { id: created.id, code: created.code, name: created.name, currentRule: ruleView(created.ruleVersions[0]) },
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, "COURSE_EXISTS", "A course with this code already exists");
      throw err;
    }
  }),
);

// A rule change = a new version. Older versions are never touched.
coursesRouter.post(
  "/state/courses/:id/rules",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const courseId = parseOrThrow(idParam, req.params.id, "Course id must be a UUID");
    const criteria = checkedCriteria(parseOrThrow(ruleBody, req.body, "Invalid rule"));
    try {
      const version = await prisma.$transaction(async (tx) => {
        const course = await tx.course.findUnique({ where: { id: courseId } });
        if (!course) throw new HttpError(404, "COURSE_NOT_FOUND", "Course not found");
        const latest = await tx.courseRuleVersion.findFirst({ where: { courseId }, orderBy: { version: "desc" } });
        const created = await tx.courseRuleVersion.create({
          data: {
            courseId,
            version: (latest?.version ?? 0) + 1,
            ...criteria,
            criteriaHash: criteriaHash(criteria),
            createdById: req.user!.id,
          },
        });
        await writeAudit(tx, {
          actor: req.user!,
          action: "RULE_VERSION_CREATED",
          targetType: "COURSE",
          targetId: courseId,
          ruleVersionId: created.id,
          correlationId: res.locals.requestId,
          data: { version: created.version, rule: { ...criteria } },
        });
        return created;
      });
      res.status(201).json({ rule: ruleView(version) });
    } catch (err) {
      // Two simultaneous changes picked the same version number: the unique constraint stopped one.
      if (isUniqueViolation(err)) {
        throw new HttpError(409, "RULE_VERSION_CONFLICT", "Another rule change was saved at the same time. Please try again");
      }
      throw err;
    }
  }),
);

coursesRouter.get(
  "/state/courses/:id/rules",
  requireAuth,
  requireRole("STATE"),
  asyncHandler(async (req, res) => {
    const courseId = parseOrThrow(idParam, req.params.id, "Course id must be a UUID");
    const versions = await prisma.courseRuleVersion.findMany({ where: { courseId }, orderBy: { version: "desc" } });
    if (versions.length === 0) throw new HttpError(404, "COURSE_NOT_FOUND", "Course not found");
    res.json({ rules: versions.map(ruleView) });
  }),
);
