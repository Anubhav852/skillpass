import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { prisma } from "./db";

const app = createApp();
const HEADER = "name,phone,attendance_percent,marks";
const tokens: Record<string, string> = {};
let thr: string[] = []; // three Thrissur officers
let ekm: string[] = []; // two Ernakulam officers

interface DemoUser {
  id: string;
  role: string;
  centreCode: string | null;
  districtCode: string | null;
}

async function loginAs(user: DemoUser): Promise<string> {
  const res = await request(app).post("/auth/demo-login").send({ userId: user.id });
  expect(res.status).toBe(200);
  return res.body.token;
}

beforeAll(async () => {
  const res = await request(app).get("/auth/demo-users");
  const users: DemoUser[] = res.body.users;
  const officers = users.filter((u) => u.role === "DISTRICT_OFFICER");
  tokens.tsr = await loginAs(users.find((u) => u.centreCode === "TSR-01")!);
  tokens.ekm = await loginAs(users.find((u) => u.centreCode === "EKM-01")!);
  tokens.state = await loginAs(users.find((u) => u.role === "STATE")!);
  tokens.candidate = await loginAs(users.find((u) => u.role === "CANDIDATE")!);
  thr = await Promise.all(officers.filter((u) => u.districtCode === "THR").map(loginAs));
  ekm = await Promise.all(officers.filter((u) => u.districtCode === "EKM").map(loginAs));
  expect(thr).toHaveLength(3);
  expect(ekm.length).toBeGreaterThanOrEqual(2);
});

const auth = (t: string) => ({ authorization: `Bearer ${t}` });

function csv(rows: number): string {
  const lines = [HEADER];
  for (let i = 0; i < rows; i++) lines.push(`Candidate ${i},+91${9000000000 + i},90,70`);
  return lines.join("\n");
}

async function newBatch(rows = 3, token = tokens.tsr): Promise<string> {
  const code = `R${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const course = await request(app)
    .post("/state/courses")
    .set(auth(tokens.state))
    .send({ code, name: `Review ${code}`, rule: { minAttendance: 75, minMarks: 40, practicalMinMarks: null } });
  const up = await request(app)
    .post("/centre/batches")
    .set(auth(token))
    .field("courseId", course.body.course.id)
    .attach("file", Buffer.from(csv(rows)), "batch.csv");
  expect(up.status).toBe(201);
  return up.body.batch.id;
}

const submit = (token: string, id: string) => request(app).post(`/centre/batches/${id}/submit`).set(auth(token));
const decide = (token: string, id: string, decision: string, reason?: string) =>
  request(app).post(`/district/batches/${id}/decision`).set(auth(token)).send({ decision, reason });
const status = async (id: string) => (await prisma.batch.findUniqueOrThrow({ where: { id } })).status;

describe("submit", () => {
  it("moves a draft to district review, assigns officers, writes audit and outbox", async () => {
    const id = await newBatch();
    const res = await submit(tokens.tsr, id);
    expect(res.status).toBe(200);
    expect(res.body.batch.status).toBe("DISTRICT_REVIEW");

    const mine = await request(app).get("/district/queue").set(auth(thr[0]));
    expect(mine.body.items.some((b: { id: string }) => b.id === id)).toBe(true);
    const other = await request(app).get("/district/queue").set(auth(ekm[0]));
    expect(other.body.items.some((b: { id: string }) => b.id === id)).toBe(false);

    const outbox = await prisma.outboxEvent.findFirst({ where: { aggregateId: id, eventType: "BatchSubmitted" } });
    expect(outbox).not.toBeNull();
    expect(outbox!.publishedAt).toBeNull();
    expect(outbox!.schemaVersion).toBe(1);
    expect(await prisma.auditEvent.count({ where: { targetId: id, action: "BATCH_SUBMITTED" } })).toBe(1);
  });

  it("refuses a second submit, including two at the same time", async () => {
    const id = await newBatch();
    const [a, b] = await Promise.all([submit(tokens.tsr, id), submit(tokens.tsr, id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const batch = await prisma.batch.findUniqueOrThrow({ where: { id } });
    expect(batch.submissionCount).toBe(1);
    expect(await prisma.approvalAssignment.count({ where: { batchId: id } })).toBe(3);
    const again = await submit(tokens.tsr, id);
    expect(again.body.error.code).toBe("INVALID_TRANSITION");
  });

  it("only the owning centre can submit", async () => {
    const id = await newBatch();
    expect((await submit(tokens.ekm, id)).status).toBe(404);
    expect((await submit(thr[0], id)).status).toBe(403);
    expect(await status(id)).toBe("DRAFT");
  });
});

describe("district decisions", () => {
  it("A3: two simultaneous approvals advance the batch exactly once", async () => {
    const id = await newBatch();
    await submit(tokens.tsr, id);
    const [a, b] = await Promise.all([decide(thr[0], id, "APPROVE"), decide(thr[1], id, "APPROVE")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.advanced, b.body.advanced].filter(Boolean)).toHaveLength(1);
    expect(await status(id)).toBe("STATE_REVIEW");
    expect(await prisma.approvalDecision.count({ where: { batchId: id } })).toBe(2);
    expect(
      await prisma.auditEvent.count({ where: { targetId: id, action: "DISTRICT_DECISION_RECORDED", newState: "STATE_REVIEW" } }),
    ).toBe(1);
  });

  it("the same officer cannot count twice, even with two simultaneous requests", async () => {
    const id = await newBatch();
    await submit(tokens.tsr, id);
    const [a, b] = await Promise.all([decide(thr[0], id, "APPROVE"), decide(thr[0], id, "APPROVE")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await status(id)).toBe("DISTRICT_REVIEW");
    expect(await prisma.approvalDecision.count({ where: { batchId: id } })).toBe(1);
    const later = await decide(thr[0], id, "APPROVE");
    expect(later.body.error.code).toBe("ALREADY_DECIDED");
  });

  it("disagreement keeps the batch in review and flags it; a third officer breaks the tie", async () => {
    const id = await newBatch();
    await submit(tokens.tsr, id);
    expect((await decide(thr[0], id, "APPROVE")).body.needsResolution).toBe(false);
    const second = await decide(thr[1], id, "RETURN", "Attendance sheet looks wrong");
    expect(second.body).toMatchObject({ advanced: false, needsResolution: true, batchStatus: "DISTRICT_REVIEW" });

    const queue = await request(app).get("/district/queue").set(auth(thr[2]));
    const item = queue.body.items.find((b: { id: string }) => b.id === id);
    expect(item.progress.needsResolution).toBe(true);

    const third = await decide(thr[2], id, "RETURN", "Agree, please recheck the sheet");
    expect(third.body).toMatchObject({ advanced: true, batchStatus: "RETURNED" });
  });

  it("a large batch goes to quality review before state review", async () => {
    const id = await newBatch(50); // default threshold is 50 candidates
    await submit(tokens.tsr, id);
    await decide(thr[0], id, "APPROVE");
    const res = await decide(thr[1], id, "APPROVE");
    expect(res.body.batchStatus).toBe("QUALITY_REVIEW");
  });

  it("reject and return need a reason; two rejects end the batch and nothing can follow", async () => {
    const id = await newBatch();
    await submit(tokens.tsr, id);
    const noReason = await decide(thr[0], id, "REJECT");
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.code).toBe("REASON_REQUIRED");

    await decide(thr[0], id, "REJECT", "Duplicate of an earlier batch");
    const second = await decide(thr[1], id, "REJECT", "Confirmed duplicate batch");
    expect(second.body.batchStatus).toBe("REJECTED");

    const late = await decide(thr[2], id, "APPROVE");
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("INVALID_TRANSITION");
  });

  it("officers from another district, and other roles, are kept out", async () => {
    const id = await newBatch();
    await submit(tokens.tsr, id);
    expect((await decide(ekm[0], id, "APPROVE")).status).toBe(404);
    expect((await request(app).get(`/district/batches/${id}`).set(auth(ekm[0]))).status).toBe(404);
    for (const t of [tokens.tsr, tokens.state, tokens.candidate]) {
      expect((await decide(t, id, "APPROVE")).status).toBe(403);
    }
    expect(await status(id)).toBe("DISTRICT_REVIEW");
  });

  it("an officer can open the batch detail with candidate outcomes and progress", async () => {
    const id = await newBatch();
    await submit(tokens.tsr, id);
    await decide(thr[0], id, "APPROVE");
    const res = await request(app).get(`/district/batches/${id}`).set(auth(thr[0]));
    expect(res.status).toBe(200);
    expect(res.body.batch.candidates).toHaveLength(3);
    expect(res.body.batch.progress).toMatchObject({ approve: 1, iDecided: true });
    expect(res.body.batch.decisions[0]).toMatchObject({ decision: "APPROVE", mine: true });
  });

  it("the database refuses to change a recorded decision", async () => {
    const id = await newBatch();
    await submit(tokens.tsr, id);
    await decide(thr[0], id, "APPROVE");
    await expect(prisma.approvalDecision.deleteMany({ where: { batchId: id } })).rejects.toThrow();
    await expect(prisma.approvalDecision.updateMany({ where: { batchId: id }, data: { decision: "REJECT" } })).rejects.toThrow();
  });
});
