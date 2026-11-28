import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { prisma } from "./db";

// Integration tests: need Postgres running and `npm run db:seed -w @skillpass/workflow` done.
// Each test creates its own uniquely named course, so reruns do not clash.
const app = createApp();
const HEADER = "name,phone,attendance_percent,marks";
const tokens: Record<string, string> = {};

interface DemoUser {
  id: string;
  role: string;
  centreCode: string | null;
}

async function loginAs(user: DemoUser): Promise<string> {
  const res = await request(app).post("/auth/demo-login").send({ userId: user.id });
  expect(res.status).toBe(200);
  return res.body.token;
}

beforeAll(async () => {
  const res = await request(app).get("/auth/demo-users");
  const users: DemoUser[] = res.body.users;
  tokens.tsr = await loginAs(users.find((u) => u.centreCode === "TSR-01")!);
  tokens.ekm = await loginAs(users.find((u) => u.centreCode === "EKM-01")!);
  tokens.state = await loginAs(users.find((u) => u.role === "STATE")!);
  tokens.officer = await loginAs(users.find((u) => u.role === "DISTRICT_OFFICER")!);
  tokens.candidate = await loginAs(users.find((u) => u.role === "CANDIDATE")!);
});

const auth = (t: string) => ({ authorization: `Bearer ${t}` });

async function createCourse(practicalMinMarks: number | null = null): Promise<string> {
  const code = `T${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const res = await request(app)
    .post("/state/courses")
    .set(auth(tokens.state))
    .send({ code, name: `Test course ${code}`, rule: { minAttendance: 75, minMarks: 40, practicalMinMarks } });
  expect(res.status).toBe(201);
  return res.body.course.id;
}

function upload(token: string, courseId: string, csv: string) {
  return request(app)
    .post("/centre/batches")
    .set(auth(token))
    .field("courseId", courseId)
    .attach("file", Buffer.from(csv), "batch.csv");
}

// Asha qualifies under marks>=40 but not under marks>=80. Ravi fails attendance under both.
const GOOD_CSV = `${HEADER}\nAsha Menon,+910000000101,90,70\nRavi Kumar,+910000000102,60,90`;

describe("courses and rule versions", () => {
  it("state office creates a course with rule version 1", async () => {
    const id = await createCourse();
    const rules = await request(app).get(`/state/courses/${id}/rules`).set(auth(tokens.state));
    expect(rules.status).toBe(200);
    expect(rules.body.rules).toHaveLength(1);
    expect(rules.body.rules[0].version).toBe(1);
  });

  it("centres, officers and candidates cannot create courses or rules (403)", async () => {
    const id = await createCourse();
    const body = { minAttendance: 80, minMarks: 50, practicalMinMarks: null };
    for (const t of [tokens.tsr, tokens.officer, tokens.candidate]) {
      const res = await request(app).post(`/state/courses/${id}/rules`).set(auth(t)).send(body);
      expect(res.status).toBe(403);
    }
  });

  it("rejects rule numbers outside 0-100 (400)", async () => {
    const id = await createCourse();
    const res = await request(app)
      .post(`/state/courses/${id}/rules`)
      .set(auth(tokens.state))
      .send({ minAttendance: 101, minMarks: 50, practicalMinMarks: null });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("batch upload", () => {
  it("A1: bad rows return every error and save nothing", async () => {
    const courseId = await createCourse();
    const csv = [HEADER, "Good,+910000000101,90,70", "Bad,+910000000102,120,70", ",+910000000103,90,70"].join("\n");
    const res = await upload(tokens.tsr, courseId, csv);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("UPLOAD_INVALID");
    expect(res.body.error.details.errors).toHaveLength(2);
    expect(await prisma.batch.count({ where: { courseId } })).toBe(0);
    expect(await prisma.batchCandidate.count({ where: { batch: { courseId } } })).toBe(0);
  });

  it("a valid upload saves the batch with per-candidate reasons and the rule version", async () => {
    const courseId = await createCourse();
    const res = await upload(tokens.tsr, courseId, GOOD_CSV);
    expect(res.status).toBe(201);
    expect(res.body.batch.status).toBe("DRAFT");
    expect(res.body.batch.ruleVersion).toBe(1);
    expect(res.body.summary).toEqual({ total: 2, qualifying: 1, notQualifying: 1 });

    const detail = await request(app).get(`/centre/batches/${res.body.batch.id}`).set(auth(tokens.tsr));
    expect(detail.status).toBe(200);
    const [asha, ravi] = detail.body.batch.candidates;
    expect(asha.qualifies).toBe(true);
    expect(ravi.qualifies).toBe(false);
    expect(ravi.reasons.join(" ")).toContain("Attendance 60 is below the minimum of 75");
  });

  it("A2: a rule change does not touch decided batches; new batches use the new version", async () => {
    const courseId = await createCourse();
    const first = await upload(tokens.tsr, courseId, GOOD_CSV);
    expect(first.body.summary.qualifying).toBe(1);

    const v2 = await request(app)
      .post(`/state/courses/${courseId}/rules`)
      .set(auth(tokens.state))
      .send({ minAttendance: 75, minMarks: 80, practicalMinMarks: null });
    expect(v2.status).toBe(201);
    expect(v2.body.rule.version).toBe(2);

    const oldBatch = await request(app).get(`/centre/batches/${first.body.batch.id}`).set(auth(tokens.tsr));
    expect(oldBatch.body.batch.ruleVersion).toBe(1);
    expect(oldBatch.body.batch.qualifyingCount).toBe(1);

    const second = await upload(tokens.tsr, courseId, GOOD_CSV);
    expect(second.body.batch.ruleVersion).toBe(2);
    expect(second.body.summary.qualifying).toBe(0);

    const results = await prisma.qualificationResult.findMany({
      where: { candidate: { batchId: first.body.batch.id } },
      include: { ruleVersion: true },
    });
    expect(results.every((r) => r.ruleVersion.version === 1)).toBe(true);
  });

  it("requires the practical column when the course has a practical criterion", async () => {
    const courseId = await createCourse(50);
    const res = await upload(tokens.tsr, courseId, GOOD_CSV);
    expect(res.status).toBe(422);
    expect(res.body.error.details.errors[0]).toMatchObject({ code: "MISSING_HEADER", field: "practical_marks" });
  });

  it("returns 400 when no file is attached", async () => {
    const courseId = await createCourse();
    const res = await request(app).post("/centre/batches").set(auth(tokens.tsr)).field("courseId", courseId);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("FILE_REQUIRED");
  });

  it("only centres can upload (officer and candidate get 403)", async () => {
    const courseId = await createCourse();
    for (const t of [tokens.officer, tokens.candidate, tokens.state]) {
      const res = await upload(t, courseId, GOOD_CSV);
      expect(res.status).toBe(403);
    }
  });

  it("a centre cannot see another centre's batch (404) or list it", async () => {
    const courseId = await createCourse();
    const res = await upload(tokens.tsr, courseId, GOOD_CSV);
    const id = res.body.batch.id;

    const other = await request(app).get(`/centre/batches/${id}`).set(auth(tokens.ekm));
    expect(other.status).toBe(404);

    const list = await request(app).get("/centre/batches").set(auth(tokens.ekm));
    expect(list.body.items.some((b: { id: string }) => b.id === id)).toBe(false);
  });
});

describe("audit and immutability", () => {
  it("records an audit event for the upload, and the database refuses to change it", async () => {
    const courseId = await createCourse();
    const res = await upload(tokens.tsr, courseId, GOOD_CSV);
    const event = await prisma.auditEvent.findFirst({ where: { targetId: res.body.batch.id, action: "BATCH_UPLOADED" } });
    expect(event).not.toBeNull();
    expect(event!.newState).toBe("DRAFT");
    expect(event!.ruleVersionId).toBeTruthy();
    expect(event!.correlationId).toBeTruthy();

    await expect(prisma.auditEvent.deleteMany({ where: { id: event!.id } })).rejects.toThrow();
    await expect(prisma.auditEvent.updateMany({ where: { id: event!.id }, data: { reason: "tampered" } })).rejects.toThrow();
  });

  it("the database refuses to edit or delete a rule version", async () => {
    const courseId = await createCourse();
    await expect(prisma.courseRuleVersion.updateMany({ where: { courseId }, data: { minMarks: 1 } })).rejects.toThrow();
    await expect(prisma.courseRuleVersion.deleteMany({ where: { courseId } })).rejects.toThrow();
  });
});
