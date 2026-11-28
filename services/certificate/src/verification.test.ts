import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { handleEnvelope } from "./consumer";
import { prisma } from "./db";
import { createApp } from "./app";
import { RateLimiter, VerifyCache, type Counter, type KV } from "./limits";
import { generatePendingPdfs } from "./pdfWorker";
import { rebuildReadModel } from "./rebuild";
import { MemoryFileStore } from "./storage";
import { approvedEnvelope } from "./testkit";

class MapKV implements KV {
  map = new Map<string, string>();
  async get(k: string) { return this.map.get(k) ?? null; }
  async set(k: string, v: string) { this.map.set(k, v); }
  async del(keys: string[]) { keys.forEach((k) => this.map.delete(k)); }
}
class FailingKV implements KV {
  async get(): Promise<string | null> { throw new Error("redis down"); }
  async set(): Promise<void> { throw new Error("redis down"); }
  async del(): Promise<void> { throw new Error("redis down"); }
}
class FailingCounter implements Counter {
  async incr(): Promise<number> { throw new Error("redis down"); }
}

const store = new MemoryFileStore();
const kv = new MapKV();
const app = createApp({ store, limiter: new RateLimiter(null), cache: new VerifyCache(kv) });
const appRedisDown = createApp({ store, limiter: new RateLimiter(new FailingCounter()), cache: new VerifyCache(new FailingKV()) });

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (role: "STATE" | "CANDIDATE", phone?: string) =>
  (await request(app).post("/auth/demo-login").send({ role, phone })).body.token as string;

async function issue(n: number) {
  const env = approvedEnvelope({ n });
  await handleEnvelope(env);
  return prisma.certificate.findMany({ where: { batchId: env.aggregateId }, orderBy: { candidateName: "asc" } });
}
const verify = (code: string, a = app) => request(a).get(`/verify/${code}`);
const cancel = (t: string, number: string, reason = "Issued by mistake") =>
  request(app).post(`/state/certificates/${number}/cancel`).set(bearer(t)).send({ reason });
const mkPartner = async (state: string, limit?: number) =>
  (await request(app).post("/state/partners").set(bearer(state)).send({ name: `Portal ${Math.random()}`, rateLimitPerMinute: limit })).body as {
    id: string;
    apiKey: string;
  };
const bulk = (key: string, numbers: string[], a = app) => request(a).post("/partner/verify").set("x-api-key", key).send({ numbers });
const binary = (res: any, cb: any) => {
  const chunks: Buffer[] = [];
  res.on("data", (d: Buffer) => chunks.push(d));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
};

let state: string;
beforeAll(async () => {
  state = await login("STATE");
});

describe("public verification", () => {
  it("works without login by number or QR id, returns only minimal data, and says NOT_FOUND for unknowns", async () => {
    const [c] = await issue(1);
    const byNumber = await verify(c.certificateNumber);
    expect(byNumber.status).toBe(200);
    expect(byNumber.body.status).toBe("VALID");
    expect(byNumber.body.certificateNumber).toBe(c.certificateNumber);
    const text = JSON.stringify(byNumber.body);
    for (const secret of [c.candidatePhone, c.id, c.batchId, c.verificationId, c.candidateId]) expect(text).not.toContain(secret);

    const byQr = await verify(c.verificationId);
    expect(byQr.body.certificateNumber).toBe(c.certificateNumber);
    expect((await verify(c.certificateNumber.toLowerCase())).body.status).toBe("VALID");

    expect((await verify("NSM-AAAA-AAAA-AAAA")).status).toBe(404);
    expect((await verify("NSM-AAAA-AAAA-AAAA")).body.status).toBe("NOT_FOUND");
    expect((await verify("garbage")).body.status).toBe("NOT_FOUND");
    expect((await request(app).get(`/verify/${c.certificateNumber}/download`)).status).toBe(404); // no file access
  });

  it("still answers from Postgres when Redis is unavailable", async () => {
    const [c] = await issue(1);
    expect((await verify(c.certificateNumber, appRedisDown)).body.status).toBe("VALID");
    expect((await verify(c.verificationId, appRedisDown)).body.status).toBe("VALID");
  });
});

describe("cancellation", () => {
  it("A7: only the state office can cancel; the next check says CANCELLED; the cache cannot serve a stale VALID", async () => {
    const [c] = await issue(1);
    const candidate = await login("CANDIDATE", c.candidatePhone);
    expect((await verify(c.certificateNumber)).body.status).toBe("VALID");
    expect([...kv.map.keys()].some((k) => k.includes(c.certificateNumber))).toBe(true); // it was cached

    const path = `/state/certificates/${c.certificateNumber}/cancel`;
    expect((await request(app).post(path).send({ reason: "Issued by mistake" })).status).toBe(401);
    expect((await request(app).post(path).set(bearer(candidate)).send({ reason: "Issued by mistake" })).status).toBe(403);
    expect((await request(app).post(path).set(bearer(state)).send({ reason: "no" })).status).toBe(400);

    const [x, y] = await Promise.all([cancel(state, c.certificateNumber), cancel(state, c.certificateNumber)]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);

    expect((await verify(c.certificateNumber)).body.status).toBe("CANCELLED");
    expect((await verify(c.verificationId)).body.status).toBe("CANCELLED");
    expect((await cancel(state, c.certificateNumber)).body.error.code).toBe("NOT_VALID");
    expect(await prisma.outboxEvent.count({ where: { aggregateId: c.id, eventType: "CertificateCancelled" } })).toBe(1);
    expect(await prisma.ledgerEvent.count({ where: { aggregateId: c.id, type: "CertificateCancelled" } })).toBe(1);

    const detail = await request(app).get(`/state/certificates/${c.certificateNumber}`).set(bearer(state));
    expect(detail.body.history.map((h: { type: string }) => h.type)).toEqual(["CertificateIssued", "CertificateCancelled"]);
  });
});

describe("downloads and corrections", () => {
  it("A8: an approved correction replaces the certificate, links old to new, keeps history, and only the owner can download", async () => {
    const [c] = await issue(1);
    const owner = await login("CANDIDATE", c.candidatePhone);
    const other = await login("CANDIDATE", "+919999900000");
    const reqBody = { newName: "Corrected Name", reason: "Spelling error on the form" };
    const post = (t: string) => request(app).post(`/candidate/certificates/${c.id}/corrections`).set(bearer(t)).send(reqBody);

    expect((await post(other)).status).toBe(404); // not their certificate
    expect((await request(app).get("/candidate/certificates").set(bearer(other))).body.items.some((i: { id: string }) => i.id === c.id)).toBe(false);
    const created = await post(owner);
    expect(created.status).toBe(201);
    expect((await post(owner)).body.error.code).toBe("PENDING_EXISTS");

    const pending = await request(app).get("/state/corrections").set(bearer(state));
    expect(pending.body.items.some((i: { id: string }) => i.id === created.body.id)).toBe(true);
    const decide = (t: string, decision: string, reason = "Documents checked") =>
      request(app).post(`/state/corrections/${created.body.id}/decision`).set(bearer(t)).send({ decision, reason });
    expect((await decide(owner, "APPROVE")).status).toBe(403);
    const approved = await decide(state, "APPROVE");
    expect(approved.status).toBe(200);
    expect((await decide(state, "APPROVE")).status).toBe(409);

    const oldRow = await prisma.certificate.findUniqueOrThrow({ where: { id: c.id } });
    const newRow = await prisma.certificate.findUniqueOrThrow({ where: { certificateNumber: approved.body.newCertificateNumber } });
    expect(oldRow.status).toBe("REPLACED");
    expect(oldRow.replacedById).toBe(newRow.id);
    expect(newRow.replacesId).toBe(c.id);
    expect(newRow.status).toBe("VALID");
    expect(newRow.candidateName).toBe("Corrected Name");
    expect(newRow.generation).toBe(2);

    const oldPublic = await verify(c.certificateNumber);
    expect(oldPublic.body.status).toBe("REPLACED");
    expect(oldPublic.body.replacedBy).toBe(newRow.certificateNumber);
    expect((await verify(newRow.certificateNumber)).body.status).toBe("VALID");
    expect(await prisma.certificate.count({ where: { candidatePhone: c.candidatePhone, courseCode: c.courseCode, status: "VALID" } })).toBe(1);

    expect(await prisma.outboxEvent.count({ where: { aggregateId: c.id, eventType: "CertificateReplaced" } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: newRow.id, eventType: "CertificateIssued" } })).toBe(1);
    const history = await request(app).get(`/state/certificates/${c.certificateNumber}`).set(bearer(state));
    expect(history.body.history.map((h: { type: string }) => h.type)).toEqual(["CertificateIssued", "CertificateReplaced"]);

    // Downloads: not ready, then ready; other people and old certificates are refused.
    const dl = (t: string, id: string) =>
      request(app).get(`/candidate/certificates/${id}/download`).set(bearer(t)).buffer(true).parse(binary);
    expect((await dl(owner, newRow.id)).status).toBe(404);
    await generatePendingPdfs(store, { certificateIds: [newRow.id] });
    const ok = await dl(owner, newRow.id);
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toContain("application/pdf");
    expect((ok.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
    expect((await dl(other, newRow.id)).status).toBe(404);
    expect((await request(app).get(`/candidate/certificates/${newRow.id}/download`)).status).toBe(401);
    expect((await dl(owner, c.id)).status).toBe(409);
  });

  it("a rejected correction changes nothing and the candidate can ask again", async () => {
    const [c] = await issue(1);
    const owner = await login("CANDIDATE", c.candidatePhone);
    const post = () =>
      request(app).post(`/candidate/certificates/${c.id}/corrections`).set(bearer(owner)).send({ newName: "Someone Else", reason: "Please change my name" });
    const first = await post();
    const rej = await request(app).post(`/state/corrections/${first.body.id}/decision`).set(bearer(state)).send({ decision: "REJECT", reason: "No supporting document" });
    expect(rej.status).toBe(200);
    expect((await prisma.certificate.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("VALID");
    const mine = await request(app).get("/candidate/corrections").set(bearer(owner));
    expect(mine.body.items[0].status).toBe("REJECTED");
    expect((await post()).status).toBe(201);
  });
});

describe("partner API", () => {
  it("keys are hashed, rotate and revoke work, and bad keys are refused", async () => {
    const candidate = await login("CANDIDATE", "+919999900001");
    expect((await request(app).post("/state/partners").set(bearer(candidate)).send({ name: "Nope Portal" })).status).toBe(403);

    const p = await mkPartner(state);
    expect(p.apiKey).toMatch(/^skp_/);
    const row = await prisma.partnerKey.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.keyHash).not.toContain(p.apiKey);
    expect(row.keyHash).not.toBe(p.apiKey);
    const list = await request(app).get("/state/partners").set(bearer(state));
    expect(JSON.stringify(list.body)).not.toContain(p.apiKey);

    expect((await request(app).post("/partner/verify").send({ numbers: ["x"] })).status).toBe(401);
    expect((await bulk("skp_wrong", ["x"])).status).toBe(401);
    expect((await bulk(p.apiKey, ["x"])).status).toBe(200);

    const rotated = (await request(app).post(`/state/partners/${p.id}/rotate`).set(bearer(state))).body;
    expect((await bulk(p.apiKey, ["x"])).status).toBe(401);
    expect((await bulk(rotated.apiKey, ["x"])).status).toBe(200);

    await request(app).post(`/state/partners/${p.id}/revoke`).set(bearer(state));
    expect((await bulk(rotated.apiKey, ["x"])).status).toBe(401);
  });

  it("A10/A11: 1,000 numbers return 1,000 results in input order, including unknown and invalid ones; more than 1,000 is refused", async () => {
    const certs = await issue(3);
    await cancel(state, certs[0].certificateNumber);
    const p = await mkPartner(state);
    const numbers = Array.from({ length: 1000 }, (_, i) =>
      i % 4 === 0 ? certs[i % 3].certificateNumber : i % 4 === 1 ? "NSM-AAAA-BBBB-CCCC" : i % 4 === 2 ? "bad" : certs[(i + 1) % 3].certificateNumber.toLowerCase(),
    );
    const res = await bulk(p.apiKey, numbers);
    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1000);
    res.body.results.forEach((r: { input: string; status: string; certificateNumber: string | null }, i: number) => {
      expect(r.input).toBe(numbers[i]);
      if (i % 4 === 0 || i % 4 === 3) {
        const c = certs[i % 4 === 0 ? i % 3 : (i + 1) % 3];
        expect(r.certificateNumber).toBe(c.certificateNumber);
        expect(r.status).toBe(c.id === certs[0].id ? "CANCELLED" : "VALID"); // latest status, same logic as the public page
      } else {
        expect(r.status).toBe("NOT_FOUND");
      }
    });
    expect((await bulk(p.apiKey, [...numbers, "NSM-AAAA-BBBB-CCCC"])).status).toBe(400);
    expect((await bulk(p.apiKey, [])).status).toBe(400);

    // Persisted check history, found certificates only.
    const checks = await prisma.partnerCheck.findMany({ where: { partnerId: p.id } });
    expect(checks.map((c) => c.certificateId).sort()).toEqual(certs.map((c) => c.id).sort());
  });

  it("A12: a partner over its limit is throttled without affecting another partner; Redis down falls back to Postgres", async () => {
    const [c1, c2] = await issue(2);
    const a = await mkPartner(state, 10);
    const b = await mkPartner(state, 10);
    const fakes = (n: number) => Array.from({ length: n }, () => "NSM-AAAA-BBBB-CCCC");

    expect((await bulk(a.apiKey, [c1.certificateNumber, ...fakes(5)])).status).toBe(200); // 6 of 10
    const over = await bulk(a.apiKey, [c2.certificateNumber, ...fakes(5)]); // 12 of 10
    expect(over.status).toBe(429);
    expect(over.headers["retry-after"]).toBeTruthy();
    expect(over.body.error.code).toBe("RATE_LIMITED");

    expect((await bulk(b.apiKey, [c1.certificateNumber, ...fakes(5)])).status).toBe(200); // B is unaffected
    const checksA = await prisma.partnerCheck.findMany({ where: { partnerId: a.id } });
    expect(checksA.map((c) => c.certificateId)).toEqual([c1.id]); // the throttled request did no lookups

    // Redis failing: the limiter uses Postgres and keeps enforcing the limit.
    const c = await mkPartner(state, 10);
    expect((await bulk(c.apiKey, fakes(6), appRedisDown)).status).toBe(200);
    expect((await bulk(c.apiKey, fakes(6), appRedisDown)).status).toBe(429);
  });
});

describe("rebuild after cancel and replace", () => {
  it("A11: the rebuilt read model equals the live one, including cancelled and replaced certificates", async () => {
    const snapshot = async () => JSON.stringify(await prisma.certificate.findMany({ orderBy: { id: "asc" } }));
    const before = await snapshot();
    expect(await prisma.certificate.count({ where: { status: "CANCELLED" } })).toBeGreaterThan(0);
    expect(await prisma.certificate.count({ where: { status: "REPLACED" } })).toBeGreaterThan(0);
    await rebuildReadModel();
    expect(await snapshot()).toBe(before);
  });
});
