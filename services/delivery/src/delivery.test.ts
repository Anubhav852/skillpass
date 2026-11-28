import "dotenv/config";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { signToken } from "./auth";
import { config } from "./config";
import { handleEnvelope } from "./consumer";
import { prisma } from "./db";
import { httpProviders, type Providers } from "./providers";
import { signBody, verifySignature } from "./signing";
import { runCycle } from "./worker";

const app = createApp();
const stateAuth = { authorization: `Bearer ${signToken({ id: "state-office", role: "STATE", phone: null })}` };
const candAuth = { authorization: `Bearer ${signToken({ id: "c", role: "CANDIDATE", phone: "+910000000001" })}` };

// Fake time: always a little ahead of "now" so rows created by the test are already due.
const clock = () => {
  const base = Date.now() + 10_000;
  return (min: number) => new Date(base + min * 60_000);
};

type Action = "ok" | "accept" | "503" | "422" | "hang";
const servers: Server[] = [];
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterAll(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function startFake(behave: (n: number, key: string) => Action = () => "ok") {
  const f = { behave, calls: [] as string[], status: new Map<string, string>(), url: "" };
  f.url = await listen(
    createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const u = req.url ?? "";
        if (req.method === "GET" && u.startsWith("/messages/status/")) {
          const s = f.status.get(decodeURIComponent(u.slice("/messages/status/".length)));
          res.statusCode = s ? 200 : 404;
          res.end(JSON.stringify({ status: s }));
          return;
        }
        const key = String(JSON.parse(Buffer.concat(chunks).toString() || "{}").idempotencyKey);
        f.calls.push(key);
        const act = f.behave(f.calls.length, key);
        if (act === "hang") return void f.status.set(key, "DELIVERED"); // accepted, reply lost
        if (act === "503" || act === "422") { res.statusCode = Number(act); res.end("{}"); return; }
        f.status.set(key, act === "accept" ? "ACCEPTED" : "DELIVERED");
        res.statusCode = act === "accept" ? 202 : 200;
        res.end(JSON.stringify({ status: act === "accept" ? "ACCEPTED" : "DELIVERED" }));
      });
    }),
  );
  return f;
}

async function startReceiver() {
  const r = { up: true, got: [] as { headers: IncomingMessage["headers"]; body: string }[], url: "" };
  r.url = await listen(
    createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (!r.up) { res.statusCode = 503; res.end(); return; }
        r.got.push({ headers: req.headers, body });
        res.end("{}");
      });
    }),
  );
  return r;
}

const providers = (wa: { url: string }, sms: { url: string }): Providers => httpProviders({ whatsappUrl: wa.url, smsUrl: sms.url, timeoutMs: 300 });

function issuedEnv() {
  const certId = randomUUID();
  const phone = `+9190${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
  return {
    certId, phone,
    env: {
      eventId: randomUUID(), eventType: "CertificateIssued",
      data: { certificateId: certId, certificateNumber: `NSM-T${certId.slice(0, 3)}-AAAA-BBBB`, verificationId: "v".repeat(22), candidateName: "Test Person", candidatePhone: phone, courseName: "Course A" },
    },
  };
}
const notif = (certificateId: string) => prisma.notification.findUniqueOrThrow({ where: { certificateId } });

async function drain(ids: string[], p: Providers, at: (m: number) => Date, max = 30) {
  for (let i = 0; i < max; i++) {
    await runCycle(p, at(i * 10), { notificationIds: ids });
    const open = await prisma.notification.count({ where: { id: { in: ids }, status: { in: ["PENDING", "AWAITING_REPORT"] } } });
    if (open === 0) break;
  }
  return prisma.notification.findMany({ where: { id: { in: ids } } });
}

describe("notifications", () => {
  it("WhatsApp success delivers once", async () => {
    const wa = await startFake(), sms = await startFake();
    const { env, certId } = issuedEnv();
    await handleEnvelope(env);
    const n = await notif(certId);
    const [row] = await drain([n.id], providers(wa, sms), clock());
    expect(row!.status).toBe("DELIVERED");
    expect(row!.deliveredVia).toBe("WHATSAPP");
    expect(wa.calls).toHaveLength(1);
    expect(sms.calls).toHaveLength(0);
    expect(row!.message).toContain(env.data.certificateNumber);
  });

  it("WhatsApp fails 3 times, then SMS delivers", async () => {
    const wa = await startFake(() => "503"), sms = await startFake();
    const { env, certId } = issuedEnv();
    await handleEnvelope(env);
    const n = await notif(certId);
    const [row] = await drain([n.id], providers(wa, sms), clock());
    expect(row!.status).toBe("DELIVERED");
    expect(row!.deliveredVia).toBe("SMS");
    expect(wa.calls).toHaveLength(config.whatsappMaxAttempts);
    expect(sms.calls).toHaveLength(1);
    expect(await prisma.notificationAttempt.count({ where: { notificationId: n.id } })).toBe(config.whatsappMaxAttempts + 1);
  });

  it("both providers failing ends FAILED, visible to operators, and an operator retry recovers it", async () => {
    const wa = await startFake(() => "503"), sms = await startFake(() => "503");
    const { env, certId, phone } = issuedEnv();
    await handleEnvelope(env);
    const n = await notif(certId);
    const p = providers(wa, sms);
    const at = clock();
    expect((await drain([n.id], p, at))[0]!.status).toBe("FAILED");

    const summary = await request(app).get("/operator/summary").set(stateAuth);
    expect(summary.status).toBe(200);
    expect(summary.body.failedNotifications.some((x: { id: string }) => x.id === n.id)).toBe(true);
    expect(JSON.stringify(summary.body)).not.toContain(phone); // no phone numbers in operator views

    wa.behave = () => "ok";
    expect((await request(app).post(`/operator/notifications/${n.id}/retry`).set(stateAuth)).status).toBe(200);
    expect((await drain([n.id], p, clock()))[0]!.status).toBe("DELIVERED");
  });

  it("provider accepts then times out: the next attempt checks status instead of sending again", async () => {
    const wa = await startFake((n) => (n === 1 ? "hang" : "ok")), sms = await startFake();
    const { env, certId } = issuedEnv();
    await handleEnvelope(env);
    const n = await notif(certId);
    const [row] = await drain([n.id], providers(wa, sms), clock());
    expect(row!.status).toBe("DELIVERED");
    expect(wa.calls).toHaveLength(1);
  });

  it("late callback completes delivery; wrong secret refused; duplicate callback harmless; a lost callback is reconciled", async () => {
    const wa = await startFake(() => "accept"), sms = await startFake();
    const a = issuedEnv(), b = issuedEnv();
    await handleEnvelope(a.env);
    await handleEnvelope(b.env);
    const na = await notif(a.certId), nb = await notif(b.certId);
    const p = providers(wa, sms);
    const at = clock();
    await runCycle(p, at(0), { notificationIds: [na.id, nb.id] });
    expect((await notif(a.certId)).status).toBe("AWAITING_REPORT");

    const key = `${na.id}:WHATSAPP`;
    const cb = (secret: string) => request(app).post("/provider/callback").set("x-callback-secret", secret).send({ idempotencyKey: key, status: "DELIVERED" });
    expect((await cb("wrong")).status).toBe(401);
    expect((await cb(config.callbackSecret)).body.result).toBe("applied");
    expect((await cb(config.callbackSecret)).body.result).toBe("ignored");
    expect((await notif(a.certId)).status).toBe("DELIVERED");

    wa.status.set(`${nb.id}:WHATSAPP`, "DELIVERED"); // provider delivered but its callback was lost
    await runCycle(p, at(10), { notificationIds: [nb.id] });
    expect((await notif(b.certId)).status).toBe("DELIVERED");
    expect(wa.calls).toHaveLength(2); // one send each, never repeated
  });

  it("duplicate events and a second event for the same certificate create one notification", async () => {
    const { env, certId } = issuedEnv();
    await handleEnvelope(env);
    await handleEnvelope(env);
    await handleEnvelope({ ...env, eventId: randomUUID() });
    expect(await prisma.notification.count({ where: { certificateId: certId } })).toBe(1);
    expect(await prisma.processedEvent.count({ where: { eventId: env.eventId } })).toBe(1);
  });

  it("an active lease blocks other workers, an expired one (crashed worker) is picked up, concurrent cycles send once", async () => {
    const wa = await startFake(), sms = await startFake();
    const { env, certId } = issuedEnv();
    await handleEnvelope(env);
    const n = await notif(certId);
    const p = providers(wa, sms);
    const at = clock();
    await prisma.notification.update({ where: { id: n.id }, data: { lockedUntil: at(5) } }); // another worker holds it
    await runCycle(p, at(0), { notificationIds: [n.id] });
    expect(wa.calls).toHaveLength(0);
    await Promise.all([runCycle(p, at(10), { notificationIds: [n.id] }), runCycle(p, at(10), { notificationIds: [n.id] })]); // lease expired
    expect(wa.calls).toHaveLength(1);
    expect((await notif(certId)).status).toBe("DELIVERED");
  });

  it("75 notifications with a flaky WhatsApp all reach their candidates, one record each", async () => {
    const wa = await startFake((n) => (n % 3 === 0 ? "503" : "ok")), sms = await startFake();
    const made = Array.from({ length: 75 }, issuedEnv);
    for (const m of made) await handleEnvelope(m.env);
    const rows = await prisma.notification.findMany({ where: { certificateId: { in: made.map((m) => m.certId) } } });
    expect(rows).toHaveLength(75);
    const done = await drain(rows.map((r) => r.id), providers(wa, sms), clock());
    expect(done.filter((r) => r.status === "DELIVERED")).toHaveLength(75);
  }, 60_000);
});

describe("partner webhooks", () => {
  it("signatures detect tampering and old timestamps", () => {
    const body = '{"a":1}';
    const sig = signBody("secret-secret-secret", 1000, body);
    const base = { secret: "secret-secret-secret", rawBody: body, timestamp: "1000", signature: sig, nowSec: 1000 };
    expect(verifySignature(base)).toBe("ok");
    expect(verifySignature({ ...base, rawBody: body + " " })).toBe("bad_signature");
    expect(verifySignature({ ...base, secret: "other-other-other-x" })).toBe("bad_signature");
    expect(verifySignature({ ...base, nowSec: 1000 + 3600 })).toBe("stale");
  });

  it("only partners that checked the certificate are notified; a one-hour outage is recovered with the same signed event", async () => {
    const rx = await startReceiver();
    const partnerA = randomUUID(), partnerNoSub = randomUUID(), partnerNeverChecked = randomUUID();
    const put = await request(app).put(`/operator/subscriptions/${partnerA}`).set(stateAuth).send({ url: rx.url });
    expect(put.status).toBe(200);
    const secret = put.body.secret as string;

    const env = {
      eventId: randomUUID(), eventType: "CertificateCancelled",
      data: { certificateId: randomUUID(), certificateNumber: "NSM-WEBH-AAAA-BBBB", verificationId: "x".repeat(22), reason: "Issued by mistake", checkedByPartnerIds: [partnerA, partnerNoSub] },
    };
    await handleEnvelope(env);
    await handleEnvelope(env);
    const jobs = await prisma.webhookJob.findMany({ where: { eventId: env.eventId } });
    expect(jobs).toHaveLength(2); // partnerNeverChecked gets nothing
    expect(jobs.some((j) => j.partnerId === partnerNeverChecked)).toBe(false);
    const a = jobs.find((j) => j.partnerId === partnerA)!, c = jobs.find((j) => j.partnerId === partnerNoSub)!;
    const p = providers(await startFake(), await startFake());
    const at = clock();

    rx.up = false; // partner portal offline
    for (let m = 0; m <= 60; m += 5) await runCycle(p, at(m), { webhookIds: [a.id, c.id] });
    const mid = await prisma.webhookJob.findUniqueOrThrow({ where: { id: a.id } });
    expect(mid.status).toBe("PENDING");
    expect(mid.attempts).toBeGreaterThanOrEqual(4);
    expect(rx.got).toHaveLength(0);
    const noSub = await prisma.webhookJob.findUniqueOrThrow({ where: { id: c.id } });
    expect(noSub.status).toBe("DEAD");
    expect(noSub.lastError).toContain("no webhook subscription");

    rx.up = true; // an hour later the portal is back
    await runCycle(p, at(76), { webhookIds: [a.id] });
    expect(rx.got).toHaveLength(1);
    expect((await prisma.webhookJob.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("DELIVERED");

    const g = rx.got[0]!;
    const ts = String(g.headers["x-skillpass-timestamp"]);
    const sig = String(g.headers["x-skillpass-signature"]);
    expect(g.headers["x-skillpass-event-id"]).toBe(env.eventId);
    expect(verifySignature({ secret, rawBody: g.body, timestamp: ts, signature: sig, nowSec: Number(ts) })).toBe("ok");
    expect(verifySignature({ secret, rawBody: g.body + "x", timestamp: ts, signature: sig, nowSec: Number(ts) })).toBe("bad_signature");
    const parsed = JSON.parse(g.body);
    expect(parsed).toMatchObject({ type: "certificate.cancelled", certificate: { number: "NSM-WEBH-AAAA-BBBB", status: "CANCELLED" } });
    expect(g.body).not.toContain(env.data.certificateId);
    expect(g.body).not.toContain(env.data.verificationId);
    expect(g.body).not.toContain("Issued by mistake");
  }, 60_000);

  it("retries that run past the retention window end DEAD, show up for operators, and can be retried", async () => {
    const rx = await startReceiver();
    const partner = randomUUID();
    await request(app).put(`/operator/subscriptions/${partner}`).set(stateAuth).send({ url: rx.url });
    const env = { eventId: randomUUID(), eventType: "CertificateReplaced", data: { certificateNumber: "NSM-DEAD-AAAA-BBBB", replacementCertificateNumber: "NSM-NEWW-AAAA-BBBB", checkedByPartnerIds: [partner] } };
    await handleEnvelope(env);
    const job = await prisma.webhookJob.findFirstOrThrow({ where: { eventId: env.eventId } });
    await prisma.webhookJob.update({ where: { id: job.id }, data: { createdAt: new Date(Date.now() - 49 * 3_600_000) } });
    const p = providers(await startFake(), await startFake());
    const at = clock();

    rx.up = false;
    await runCycle(p, at(0), { webhookIds: [job.id] });
    expect((await prisma.webhookJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("DEAD");
    const summary = await request(app).get("/operator/summary").set(stateAuth);
    expect(summary.body.deadWebhooks.some((j: { id: string }) => j.id === job.id)).toBe(true);

    rx.up = true;
    expect((await request(app).post(`/operator/webhooks/${job.id}/retry`).set(stateAuth)).status).toBe(200);
    await runCycle(p, at(1), { webhookIds: [job.id] });
    expect((await prisma.webhookJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("DELIVERED");
    expect(JSON.parse(rx.got[0]!.body).certificate.replacedBy).toBe("NSM-NEWW-AAAA-BBBB");
  }, 60_000);
});

describe("operator access", () => {
  it("needs the state office", async () => {
    expect((await request(app).get("/operator/summary")).status).toBe(401);
    expect((await request(app).get("/operator/summary").set(candAuth)).status).toBe(403);
    expect((await request(app).put(`/operator/subscriptions/${randomUUID()}`).set(candAuth).send({ url: "http://x.test" })).status).toBe(403);
  });
});
