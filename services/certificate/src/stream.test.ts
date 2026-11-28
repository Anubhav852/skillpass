import type { AddressInfo } from "node:net";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app";
import { handleEnvelope } from "./consumer";
import { prisma } from "./db";
import { RateLimiter, VerifyCache } from "./limits";
import { MemoryFileStore } from "./storage";
import { approvedEnvelope } from "./testkit";

const app = createApp({ store: new MemoryFileStore(), limiter: new RateLimiter(null), cache: new VerifyCache(null) });
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const login = async (role: "STATE" | "CANDIDATE", phone?: string) => (await request(app).post("/auth/demo-login").send({ role, phone })).body.token as string;

async function openStream(base: string, token: string) {
  const ac = new AbortController();
  const res = await fetch(`${base}/stream?token=${encodeURIComponent(token)}`, { signal: ac.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = "";
  void (async () => { try { for (;;) { const { done, value } = await reader.read(); if (done) break; text += dec.decode(value); } } catch { /* closed */ } })();
  return {
    status: res.status,
    get text() { return text; },
    async waitFor(s: string, ms = 8000) {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (text.includes(s)) return true; await new Promise((r) => setTimeout(r, 50)); }
      return false;
    },
    close: () => ac.abort(),
  };
}

describe("partner audience and live stream", () => {
  it("the cancel event lists the partners that checked it; the live stream shows it only to the state office and the owner", async () => {
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = approvedEnvelope({ n: 1 });
    await handleEnvelope(env);
    const [c] = await prisma.certificate.findMany({ where: { batchId: env.aggregateId } });
    const state = await login("STATE");

    const noToken = await fetch(`${base}/stream`);
    expect(noToken.status).toBe(401);

    const sState = await openStream(base, state);
    const sOwner = await openStream(base, await login("CANDIDATE", c!.candidatePhone));
    const sOther = await openStream(base, await login("CANDIDATE", "+919999900077"));

    const partner = (await request(app).post("/state/partners").set(bearer(state)).send({ name: "Hook Portal" })).body as { id: string; apiKey: string };
    await request(app).post("/partner/verify").set("x-api-key", partner.apiKey).send({ numbers: [c!.certificateNumber] });
    const res = await request(app).post(`/state/certificates/${c!.certificateNumber}/cancel`).set(bearer(state)).send({ reason: "Issued by mistake" });
    expect(res.status).toBe(200);

    const ev = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: c!.id, eventType: "CertificateCancelled" } });
    expect(JSON.stringify(ev, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toContain(partner.id);

    expect(await sState.waitFor(c!.certificateNumber)).toBe(true);
    expect(await sOwner.waitFor(c!.certificateNumber)).toBe(true);
    await new Promise((r) => setTimeout(r, 1500));
    expect(sOther.text).not.toContain(c!.certificateNumber);
    for (const s of [sState, sOwner, sOther]) s.close();
    server.closeAllConnections();
    server.close();
  }, 30_000);
});
