import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "./db";
import {
  HEADER, app, auth, csv, districtDecide, loadActors, newBatch, qualityDecide, stateDecide, submit,
  toDistrictApproved, type Actors,
} from "./testkit";

// Asha and Meera qualify. Ravi fails attendance.
const CSV_A = `${HEADER}\nAsha,+919000000001,90,70\nRavi,+919000000002,60,90\nMeera,+919000000003,80,50`;

let a: Actors;
beforeAll(async () => {
  a = await loadActors();
});

interface Cand { id: string; name: string }
const detail = async (id: string) => (await request(app).get(`/state/batches/${id}`).set(auth(a.state))).body.batch;
const approvedEvent = async (id: string) =>
  (await prisma.outboxEvent.findFirst({ where: { aggregateId: id, eventType: "BatchApproved" } }))?.data as unknown as {
    candidates: { name: string; overridden: boolean }[];
    ruleVersion: number;
  } | undefined;

describe("quality review", () => {
  it("passes a large batch to state review; others are refused; return needs a reason", async () => {
    const id = await toDistrictApproved(a, csv(50));
    const queue = await request(app).get("/quality/queue").set(auth(a.quality));
    expect(queue.body.items.some((b: { id: string }) => b.id === id)).toBe(true);

    for (const t of [a.tsr, a.state, a.thr[0], a.candidate]) {
      expect((await qualityDecide(t, id, "PASS")).status).toBe(403);
    }
    const noReason = await qualityDecide(a.quality, id, "RETURN");
    expect(noReason.status).toBe(400);

    const ok = await qualityDecide(a.quality, id, "PASS");
    expect(ok.status).toBe(200);
    expect(ok.body.batchStatus).toBe("STATE_REVIEW");
    expect(await prisma.outboxEvent.count({ where: { aggregateId: id, eventType: "QualityReviewCompleted" } })).toBe(1);
  });

  it("refuses a quality decision on a batch that is not in quality review", async () => {
    const id = await toDistrictApproved(a); // small batch: goes straight to state review
    const res = await qualityDecide(a.quality, id, "PASS");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INVALID_TRANSITION");
  });
});

describe("state office", () => {
  it("approval emits one BatchApproved event with only the eligible candidates", async () => {
    const id = await toDistrictApproved(a, CSV_A);
    const res = await stateDecide(a.state, id, "APPROVE");
    expect(res.status).toBe(200);
    expect(res.body.batchStatus).toBe("APPROVED");

    const ev = await approvedEvent(id);
    expect(ev!.candidates.map((c) => c.name)).toEqual(["Asha", "Meera"]);
    expect(ev!.candidates.every((c) => !c.overridden)).toBe(true);
    expect(ev!.ruleVersion).toBe(1);
    expect(await prisma.auditEvent.count({ where: { targetId: id, action: "STATE_DECISION_RECORDED", newState: "APPROVED" } })).toBe(1);
  });

  it("a failing candidate is issued only with an override and a reason", async () => {
    const id = await toDistrictApproved(a, CSV_A);
    const cands: (Cand & { qualifies: boolean })[] = (await detail(id)).candidates;
    const ravi = cands.find((c) => c.name === "Ravi")!;
    const asha = cands.find((c) => c.name === "Asha")!;
    const post = (token: string, body: object) =>
      request(app).post(`/state/batches/${id}/overrides`).set(auth(token)).send(body);

    expect((await post(a.state, { candidateId: ravi.id, reason: "short" })).status).toBe(400);
    expect((await post(a.state, { candidateId: asha.id, reason: "Candidate already qualifies" })).body.error.code).toBe("ALREADY_QUALIFIES");
    for (const t of [a.tsr, a.thr[0], a.candidate]) {
      expect((await post(t, { candidateId: ravi.id, reason: "Medical absence documented" })).status).toBe(403);
    }

    expect((await post(a.state, { candidateId: ravi.id, reason: "Medical absence documented" })).status).toBe(201);
    expect((await post(a.state, { candidateId: ravi.id, reason: "Medical absence documented" })).body.error.code).toBe("ALREADY_OVERRIDDEN");

    await stateDecide(a.state, id, "APPROVE");
    const ev = await approvedEvent(id);
    expect(ev!.candidates).toHaveLength(3);
    expect(ev!.candidates.find((c) => c.name === "Ravi")!.overridden).toBe(true);

    const audit = await prisma.auditEvent.findFirst({ where: { targetId: id, action: "OVERRIDE_RECORDED" } });
    expect(audit!.reason).toBe("Medical absence documented");
    expect(audit!.actorId).toBeTruthy();

    const late = await post(a.state, { candidateId: asha.id, reason: "After approval is too late" });
    expect(late.status).toBe(409);
  });

  it("two simultaneous approvals emit BatchApproved exactly once", async () => {
    const id = await toDistrictApproved(a, CSV_A);
    const [x, y] = await Promise.all([stateDecide(a.state, id, "APPROVE"), stateDecide(a.state, id, "APPROVE")]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: id, eventType: "BatchApproved" } })).toBe(1);
  });

  it("a batch with nobody eligible cannot be approved", async () => {
    const id = await toDistrictApproved(a, `${HEADER}\nRavi,+919000000002,60,90`);
    const res = await stateDecide(a.state, id, "APPROVE");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOTHING_TO_ISSUE");
  });

  it("only the state office can use state endpoints", async () => {
    const id = await toDistrictApproved(a);
    for (const t of [a.tsr, a.thr[0], a.quality, a.candidate]) {
      expect((await stateDecide(t, id, "APPROVE")).status).toBe(403);
      expect((await request(app).get(`/state/batches/${id}`).set(auth(t))).status).toBe(403);
    }
  });

  it("the database refuses to change a stage decision", async () => {
    const id = await toDistrictApproved(a);
    await stateDecide(a.state, id, "APPROVE");
    await expect(prisma.stageDecision.deleteMany({ where: { batchId: id } })).rejects.toThrow();
    await expect(prisma.stageDecision.updateMany({ where: { batchId: id }, data: { decision: "REJECT" } })).rejects.toThrow();
  });
});

describe("returned batches", () => {
  it("centre sees the reason, uploads a corrected file, resubmits, and round 2 starts clean", async () => {
    const id = await toDistrictApproved(a, CSV_A);
    expect((await stateDecide(a.state, id, "RETURN")).body.error.code).toBe("REASON_REQUIRED");
    const ret = await stateDecide(a.state, id, "RETURN", "Marks sheet is unsigned");
    expect(ret.body.batchStatus).toBe("RETURNED");

    const fb = await request(app).get(`/centre/batches/${id}/feedback`).set(auth(a.tsr));
    expect(fb.body.status).toBe("RETURNED");
    expect(fb.body.items.some((i: { stage: string; reason: string }) => i.stage === "STATE" && i.reason === "Marks sheet is unsigned")).toBe(true);

    const put = await request(app)
      .put(`/centre/batches/${id}/upload`)
      .set(auth(a.tsr))
      .attach("file", Buffer.from(csv(4)), "fixed.csv");
    expect(put.status).toBe(200);
    expect(put.body.batch.status).toBe("DRAFT");
    expect(put.body.summary.total).toBe(4);
    const detailRes = await request(app).get(`/centre/batches/${id}`).set(auth(a.tsr));
    expect(detailRes.body.batch.candidates).toHaveLength(4);

    expect((await submit(a.tsr, id)).status).toBe(200);
    expect((await prisma.batch.findUniqueOrThrow({ where: { id } })).submissionCount).toBe(2);

    // Round 1 decisions do not count: the same officers can decide again.
    expect((await districtDecide(a.thr[0], id, "APPROVE")).status).toBe(200);
    expect((await districtDecide(a.thr[1], id, "APPROVE")).body.batchStatus).toBe("STATE_REVIEW");
    const final = await stateDecide(a.state, id, "APPROVE");
    expect(final.body.batchStatus).toBe("APPROVED");
  });

  it("a bad corrected file changes nothing", async () => {
    const id = await toDistrictApproved(a, CSV_A);
    await stateDecide(a.state, id, "RETURN", "Please check the marks again");
    const put = await request(app)
      .put(`/centre/batches/${id}/upload`)
      .set(auth(a.tsr))
      .attach("file", Buffer.from(`${HEADER}\nBad,+919000000009,150,70`), "bad.csv");
    expect(put.status).toBe(422);
    const batch = await prisma.batch.findUniqueOrThrow({ where: { id } });
    expect(batch.status).toBe("RETURNED");
    expect(await prisma.batchCandidate.count({ where: { batchId: id } })).toBe(3);
  });

  it("only a returned batch can be corrected, and only by its own centre", async () => {
    const id = await newBatch(a); // still a draft
    const put = (token: string) =>
      request(app).put(`/centre/batches/${id}/upload`).set(auth(token)).attach("file", Buffer.from(csv(2)), "x.csv");
    expect((await put(a.tsr)).status).toBe(409);
    expect((await put(a.ekm)).status).toBe(404);
  });
});
