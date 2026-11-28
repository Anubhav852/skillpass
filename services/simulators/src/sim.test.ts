import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createSimulatorApp, verifyWebhook } from "./app";
import { createHmac } from "node:crypto";

const send = (app: ReturnType<typeof createSimulatorApp>, key: string, extra = {}) =>
  request(app).post("/whatsapp/messages").send({ to: "+910000000001", text: "hi", idempotencyKey: key, ...extra });
const mode = (app: ReturnType<typeof createSimulatorApp>, name: string, body: object) => request(app).post(`/admin/${name}/mode`).send(body);

describe("provider simulators", () => {
  it("ok, same key returns the same message, status endpoint knows it", async () => {
    const app = createSimulatorApp();
    const a = await send(app, "k1");
    const b = await send(app, "k1");
    expect(a.status).toBe(200);
    expect(b.body.messageId).toBe(a.body.messageId);
    expect((await request(app).get("/whatsapp/messages/status/k1")).body.status).toBe("DELIVERED");
    expect((await request(app).get("/whatsapp/messages/status/nope")).status).toBe(404);
  });

  it("transient fails N times then recovers; reject is permanent; flaky fails every third call", async () => {
    const app = createSimulatorApp();
    await mode(app, "whatsapp", { mode: "transient", failures: 2 });
    expect([(await send(app, "a")).status, (await send(app, "b")).status, (await send(app, "c")).status]).toEqual([503, 503, 200]);
    await mode(app, "whatsapp", { mode: "reject" });
    expect((await send(app, "d")).status).toBe(422);
    await mode(app, "whatsapp", { mode: "flaky" });
    const codes = [(await send(app, "e1")).status, (await send(app, "e2")).status, (await send(app, "e3")).status];
    expect(codes).toEqual([200, 200, 503]);
  });

  it("timeout accepts the message but never replies; offline resets the connection", async () => {
    const app = createSimulatorApp();
    await mode(app, "whatsapp", { mode: "timeout" });
    await expect(send(app, "t1").timeout(200)).rejects.toBeTruthy();
    expect((await request(app).get("/whatsapp/messages/status/t1")).body.status).toBe("DELIVERED");
    await mode(app, "whatsapp", { mode: "offline" });
    await expect(send(app, "t2").timeout(500)).rejects.toBeTruthy();
    await mode(app, "whatsapp", { mode: "ok" }); // recover
    expect((await send(app, "t3")).status).toBe(200);
  });

  it("late_callback answers 202 and later posts a delivery report with the secret", async () => {
    const got: { secret: unknown; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => { got.push({ secret: req.headers["x-callback-secret"], body }); res.end("{}"); });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/cb`;
    const app = createSimulatorApp({ callbackSecret: "s3cret" });
    await mode(app, "whatsapp", { mode: "late_callback", callbackDelayMs: 50 });
    const r = await send(app, "L1", { callbackUrl: url });
    expect(r.status).toBe(202);
    for (let i = 0; i < 40 && got.length === 0; i++) await new Promise((x) => setTimeout(x, 50));
    expect(got).toHaveLength(1);
    expect(got[0]!.secret).toBe("s3cret");
    expect(JSON.parse(got[0]!.body)).toMatchObject({ idempotencyKey: "L1", status: "DELIVERED" });
    server.close();
  });

  it("webhook receiver detects tampering, stale timestamps and replays", async () => {
    const app = createSimulatorApp();
    await request(app).post("/admin/webhook-secret").send({ partnerId: "p1", secret: "topsecret-topsecret" });
    const body = JSON.stringify({ type: "certificate.cancelled" });
    const ts = Math.floor(Date.now() / 1000);
    const sig = (t: number, b: string) => "v1=" + createHmac("sha256", "topsecret-topsecret").update(`${t}.${b}`).digest("hex");
    const post = (b: string, t: number, s: string, id = "evt-1") =>
      request(app).post("/webhook/p1").set({ "content-type": "application/json", "x-skillpass-event-id": id, "x-skillpass-timestamp": String(t), "x-skillpass-signature": s }).send(b);
    expect((await post(body, ts, sig(ts, body))).status).toBe(200);
    expect((await post(body, ts, sig(ts, body))).body.duplicate).toBe(true); // replay of the same event id
    expect((await post(body + " ", ts, sig(ts, body), "evt-2")).status).toBe(401); // tampered
    expect((await post(body, ts - 3600, sig(ts - 3600, body), "evt-3")).status).toBe(401); // stale
    expect(verifyWebhook("x", "b", "1", "v1=00")).toBe("bad_signature");
  });
});
