import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import cors from "cors";
import express, { type Request, type Response } from "express";

export const MODES = ["ok", "fail", "transient", "reject", "timeout", "slow", "late_callback", "offline", "flaky"] as const;
export type Mode = (typeof MODES)[number];
const NAMES = ["whatsapp", "sms", "webhook"] as const;
type Name = (typeof NAMES)[number];

interface Msg { id: string; to: string; text: string; status: "ACCEPTED" | "DELIVERED" }
interface Provider {
  mode: Mode; failuresLeft: number; slowMs: number; callbackDelayMs: number; calls: number;
  messages: Map<string, Msg>;
  received: { partnerId: string; eventId: string; valid: boolean; duplicate: boolean; type: string }[];
}
const fresh = (): Provider => ({ mode: "ok", failuresLeft: 0, slowMs: 3000, callbackDelayMs: 2000, calls: 0, messages: new Map(), received: [] });

// The partner's receiving code: this is the sample for the API docs.
export function verifyWebhook(secret: string, rawBody: string, timestamp: string, signature: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300) {
  const expected = Buffer.from("v1=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "bad_signature" as const;
  return Math.abs(nowSec - Number(timestamp)) > toleranceSec ? ("stale" as const) : ("ok" as const);
}

export function createSimulatorApp(opts: { callbackSecret?: string } = {}) {
  const callbackSecret = opts.callbackSecret ?? "dev-only-callback-secret";
  const state: Record<Name, Provider> = { whatsapp: fresh(), sms: fresh(), webhook: fresh() };
  const secrets = new Map<string, string>();
  const seen = new Set<string>();
  const app = express();
  app.use(cors());

  // Applies the configured failure mode. Calls ok() when the request should succeed.
  function gate(p: Provider, req: Request, res: Response, ok: () => void) {
    p.calls++;
    if (p.mode === "offline") return void req.socket.destroy(); // connection reset, like a dead host
    if (p.mode === "fail") return void res.status(503).json({ error: "provider unavailable" });
    if (p.mode === "reject") return void res.status(422).json({ error: "permanent rejection" });
    if (p.mode === "transient" && p.failuresLeft > 0) {
      p.failuresLeft--;
      return void res.status(503).json({ error: "temporary failure" });
    }
    if (p.mode === "flaky" && p.calls % 3 === 0) return void res.status(503).json({ error: "flaky failure" });
    if (p.mode === "timeout") return; // never replies
    if (p.mode === "slow") return void setTimeout(ok, p.slowMs);
    ok();
  }

  // Partner webhook receiver (raw body needed for the signature).
  app.post("/webhook/:partnerId", express.raw({ type: () => true, limit: "100kb" }), (req, res) => {
    const p = state.webhook;
    gate(p, req, res, () => {
      const partnerId = String(req.params.partnerId);
      const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
      const eventId = String(req.header("x-skillpass-event-id") ?? "");
      const secret = secrets.get(partnerId);
      let valid = true;
      if (secret) {
        valid = verifyWebhook(secret, raw, String(req.header("x-skillpass-timestamp") ?? ""), String(req.header("x-skillpass-signature") ?? "")) === "ok";
      }
      const key = `${partnerId}:${eventId}`;
      const duplicate = valid && seen.has(key);
      if (valid) seen.add(key);
      let type = "";
      try { type = String(JSON.parse(raw).type ?? ""); } catch { /* not json */ }
      p.received.push({ partnerId, eventId, valid, duplicate, type });
      if (!valid) return void res.status(401).json({ error: "invalid signature" });
      res.json({ ok: true, duplicate });
    });
  });

  app.use(express.json({ limit: "100kb" }));

  for (const name of ["whatsapp", "sms"] as const) {
    const p = state[name];
    app.post(`/${name}/messages`, (req, res) => {
      const b = (req.body ?? {}) as { to?: string; text?: string; idempotencyKey?: string; callbackUrl?: string };
      if (!b.to || !b.idempotencyKey) return void res.status(400).json({ error: "to and idempotencyKey are required" });
      const key = b.idempotencyKey;
      if (p.mode !== "offline") {
        const existing = p.messages.get(key);
        if (existing) return void res.status(existing.status === "DELIVERED" ? 200 : 202).json({ messageId: existing.id, status: existing.status });
      }
      // timeout mode: the message IS accepted, only the reply is lost
      if (p.mode === "timeout" && !p.messages.has(key)) p.messages.set(key, { id: randomUUID(), to: b.to, text: b.text ?? "", status: "DELIVERED" });
      gate(p, req, res, () => {
        if (p.mode === "late_callback") {
          const m: Msg = { id: randomUUID(), to: b.to!, text: b.text ?? "", status: "ACCEPTED" };
          p.messages.set(key, m);
          res.status(202).json({ messageId: m.id, status: "ACCEPTED" });
          if (b.callbackUrl) {
            setTimeout(() => {
              m.status = "DELIVERED";
              fetch(b.callbackUrl!, {
                method: "POST",
                headers: { "content-type": "application/json", "x-callback-secret": callbackSecret },
                body: JSON.stringify({ idempotencyKey: key, messageId: m.id, status: "DELIVERED" }),
              }).catch(() => {});
            }, p.callbackDelayMs);
          }
          return;
        }
        const m: Msg = p.messages.get(key) ?? { id: randomUUID(), to: b.to!, text: b.text ?? "", status: "DELIVERED" };
        p.messages.set(key, m);
        res.json({ messageId: m.id, status: "DELIVERED" });
      });
    });
    app.get(`/${name}/messages/status/:key`, (req, res) => {
      const m = p.messages.get(String(req.params.key));
      if (!m) return void res.status(404).json({ error: "unknown message" });
      res.json({ messageId: m.id, status: m.status });
    });
    app.get(`/${name}/received`, (_req, res) => res.json({ items: [...p.messages.entries()].map(([key, m]) => ({ key, to: m.to, status: m.status })) }));
  }
  app.get("/webhook/received", (_req, res) => res.json({ items: state.webhook.received }));

  // ----- controls for tests and the demo -----
  app.post("/admin/webhook-secret", (req, res) => {
    const { partnerId, secret } = (req.body ?? {}) as { partnerId?: string; secret?: string };
    if (!partnerId || !secret) return void res.status(400).json({ error: "partnerId and secret are required" });
    secrets.set(partnerId, secret);
    res.json({ ok: true });
  });
  app.post("/admin/reset", (_req, res) => {
    for (const n of NAMES) state[n] = fresh();
    secrets.clear();
    seen.clear();
    res.json({ ok: true });
  });
  app.get("/admin/state", (_req, res) =>
    res.json(Object.fromEntries(NAMES.map((n) => [n, { mode: state[n].mode, calls: state[n].calls, failuresLeft: state[n].failuresLeft, messages: state[n].messages.size, received: state[n].received.length }]))),
  );
  app.post("/admin/:name/mode", (req, res) => {
    const name = req.params.name as Name;
    const b = (req.body ?? {}) as { mode?: Mode; failures?: number; slowMs?: number; callbackDelayMs?: number };
    if (!NAMES.includes(name)) return void res.status(404).json({ error: "unknown provider" });
    if (!b.mode || !MODES.includes(b.mode)) return void res.status(400).json({ error: `mode must be one of ${MODES.join(", ")}` });
    const p = state[name];
    p.mode = b.mode;
    p.calls = 0; // each mode starts counting from zero, so flaky is predictable
    p.failuresLeft = b.failures ?? 0;
    if (b.slowMs !== undefined) p.slowMs = b.slowMs;
    if (b.callbackDelayMs !== undefined) p.callbackDelayMs = b.callbackDelayMs;
    res.json({ name, mode: p.mode });
  });
  app.get("/health", (_req, res) => res.json({ status: "ok", service: "simulators" }));
  return app;
}
