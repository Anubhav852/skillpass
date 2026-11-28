import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "./db";
import { runEscalationSweep } from "./escalation";
import {
  app, auth, districtDecide, loadActors, loginAs, newBatch, submit, toDistrictApproved,
  type Actors, type DemoUser,
} from "./testkit";

let a: Actors;
let thrIds: string[];
let ekmTokens: string[];
let ekmIds: string[];

const me = async (t: string) => (await request(app).get("/me").set(auth(t))).body.user.id as string;
const setLeave = (t: string, onLeave: boolean) => request(app).put("/district/me/leave").set(auth(t)).send({ onLeave });
const resetLeave = async () => {
  for (const t of [...a.thr, ...ekmTokens]) await setLeave(t, false);
};
const backdate = (id: string, hours: number) =>
  prisma.batch.update({ where: { id }, data: { stageEnteredAt: new Date(Date.now() - hours * 3_600_000) } });
const sweep = (ids: string[]) => runEscalationSweep({ batchIds: ids });
const stuck = async (id: string) => {
  const res = await request(app).get("/state/stuck").set(auth(a.state));
  return (res.body.items as { id: string; overdue: boolean; escalations: string[] }[]).find((i) => i.id === id);
};
const handover = (t: string, id: string, toOfficerId: string, reason: string) =>
  request(app).post(`/district/batches/${id}/handover`).set(auth(t)).send({ toOfficerId, reason });

beforeAll(async () => {
  a = await loadActors();
  thrIds = await Promise.all(a.thr.map(me));
  const users: DemoUser[] = (await request(app).get("/auth/demo-users")).body.users;
  ekmTokens = await Promise.all(users.filter((u) => u.role === "DISTRICT_OFFICER" && u.districtCode === "EKM").map(loginAs));
  ekmIds = await Promise.all(ekmTokens.map(me));
});
beforeEach(resetLeave);
afterAll(resetLeave);

describe("handover", () => {
  it("the outgoing officer loses authority at once; the colleague gains it; bad targets are refused", async () => {
    const id = await newBatch(a);
    await submit(a.tsr, id);

    // thr[0], thr[1], thr[2] are all assigned. Hand thr[0]'s work to an Ernakulam colleague.
    expect((await handover(a.thr[0], id, thrIds[0], "Going on leave")).body.error.code).toBe("INVALID_TARGET");
    expect((await handover(a.thr[0], id, thrIds[1], "Going on leave")).body.error.code).toBe("ALREADY_ASSIGNED");

    const ok = await handover(a.thr[0], id, ekmIds[0], "Going on leave");
    expect(ok.status).toBe(200);

    expect((await districtDecide(a.thr[0], id, "APPROVE")).status).toBe(404);
    expect((await request(app).get(`/district/batches/${id}`).set(auth(a.thr[0]))).status).toBe(404);
    expect((await handover(a.thr[0], id, ekmIds[0], "Again")).status).toBe(404);

    const queue = await request(app).get("/district/queue").set(auth(ekmTokens[0]));
    expect(queue.body.items.some((b: { id: string }) => b.id === id)).toBe(true);
    expect((await districtDecide(ekmTokens[0], id, "APPROVE")).status).toBe(200);

    expect(await prisma.handoverRecord.count({ where: { batchId: id, initiatedBy: "OFFICER" } })).toBe(1);
    expect(await prisma.auditEvent.count({ where: { targetId: id, action: "HANDOVER_RECORDED" } })).toBe(1);

    // The covering officer has decided, so they cannot hand the batch on any more.
    const late = await handover(ekmTokens[0], id, ekmIds[1], "Too late");
    expect(late.body.error.code).toBe("ALREADY_DECIDED");
  });
});

describe("deadlines and escalation", () => {
  it("district: nothing before 75% of the SLA, a reminder after, an overdue escalation after the deadline, each once", async () => {
    const id = await newBatch(a);
    await submit(a.tsr, id);
    expect(await sweep([id])).toEqual({ reminders: 0, reassigned: 0, escalated: 0 });

    await backdate(id, 40); // default SLA is 48h, reminder at 75% = 36h
    expect(await sweep([id])).toEqual({ reminders: 1, reassigned: 0, escalated: 0 });
    expect(await sweep([id])).toEqual({ reminders: 0, reassigned: 0, escalated: 0 });

    await backdate(id, 49);
    expect(await sweep([id])).toEqual({ reminders: 0, reassigned: 0, escalated: 1 });
    expect(await sweep([id])).toEqual({ reminders: 0, reassigned: 0, escalated: 0 });

    const item = await stuck(id);
    expect(item!.overdue).toBe(true);
    expect(item!.escalations.sort()).toEqual(["OVERDUE_ESCALATED", "REMINDER"]);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: id, eventType: "EscalationRaised" } })).toBe(2);
  });

  it("state review is covered too", async () => {
    const id = await toDistrictApproved(a);
    await backdate(id, 73); // state SLA is 72h
    expect(await sweep([id])).toEqual({ reminders: 1, reassigned: 0, escalated: 1 });
    expect((await stuck(id))!.escalations).toContain("OVERDUE_ESCALATED");
  });

  it("A9: officers on leave with ten pending batches are covered before the deadline", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      const id = await newBatch(a);
      await submit(a.tsr, id);
      await backdate(id, 40);
      ids.push(id);
    }
    await setLeave(a.thr[0], true);
    await setLeave(a.thr[1], true);

    const totals = await sweep(ids);
    expect(totals).toEqual({ reminders: 10, reassigned: 10, escalated: 0 }); // 40h is before the 48h deadline

    for (const id of ids) {
      const active = await prisma.approvalAssignment.findMany({ where: { batchId: id, active: true } });
      const available = active.filter((x) => x.officerId !== thrIds[0] && x.officerId !== thrIds[1]);
      expect(available.length).toBeGreaterThanOrEqual(2);
    }

    // The first batch can still finish with the covering officer.
    const active = await prisma.approvalAssignment.findMany({ where: { batchId: ids[0], active: true } });
    const cover = active.map((x) => x.officerId).find((x) => ekmIds.includes(x))!;
    expect((await districtDecide(a.thr[2], ids[0], "APPROVE")).status).toBe(200);
    const done = await districtDecide(ekmTokens[ekmIds.indexOf(cover)], ids[0], "APPROVE");
    expect(done.body.batchStatus).toBe("STATE_REVIEW");
  }, 60000);

  it("with nobody left to cover, it escalates to the state office, which can assign an officer", async () => {
    const id = await newBatch(a);
    await submit(a.tsr, id);
    await backdate(id, 40);
    for (const t of [a.thr[0], a.thr[1], ...ekmTokens]) await setLeave(t, true);

    expect(await sweep([id])).toEqual({ reminders: 1, reassigned: 0, escalated: 1 });
    expect((await stuck(id))!.escalations).toContain("CAPACITY_ESCALATED");

    await setLeave(ekmTokens[0], false);
    const assign = await request(app).post(`/state/batches/${id}/assign`).set(auth(a.state)).send({ officerId: ekmIds[0], reason: "Covering two officers on leave" });
    expect(assign.status).toBe(200);
    expect((await request(app).post(`/state/batches/${id}/assign`).set(auth(a.tsr)).send({ officerId: ekmIds[0], reason: "Not allowed" })).status).toBe(403);
    expect((await districtDecide(ekmTokens[0], id, "APPROVE")).status).toBe(200);
  });
});
