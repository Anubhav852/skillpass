import { randomBytes } from "node:crypto";
import cors from "cors";
import express from "express";
import { z } from "zod";
import { requireState } from "./auth";
import { config } from "./config";
import { prisma } from "./db";
import { asyncHandler, errorHandler, HttpError, parse } from "./errors";
import { applyCallback } from "./notifications";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors());
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ok", service: "delivery" });
    } catch {
      res.status(503).json({ status: "unavailable", service: "delivery" });
    }
  });

  // Provider delivery reports (late callbacks).
  app.post(
    "/provider/callback",
    asyncHandler(async (req, res) => {
      if (req.header("x-callback-secret") !== config.callbackSecret) throw new HttpError(401, "BAD_CALLBACK_SECRET", "Invalid callback secret");
      const b = parse(z.object({ idempotencyKey: z.string().max(100), status: z.enum(["DELIVERED", "FAILED"]) }), req.body, "Invalid callback body");
      res.json({ result: await applyCallback(b.idempotencyKey, b.status) });
    }),
  );

  // ----- operators (state office) -----
  app.get(
    "/operator/summary",
    requireState,
    asyncHandler(async (_req, res) => {
      const [n, w, failed, dead] = await Promise.all([
        prisma.notification.groupBy({ by: ["status"], _count: true }),
        prisma.webhookJob.groupBy({ by: ["status"], _count: true }),
        prisma.notification.findMany({
          where: { status: "FAILED" },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: { id: true, certificateNumber: true, lastError: true, waAttempts: true, smsAttempts: true, updatedAt: true },
        }),
        prisma.webhookJob.findMany({
          where: { status: "DEAD" },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: { id: true, partnerId: true, eventType: true, attempts: true, lastError: true, createdAt: true },
        }),
      ]);
      res.json({
        notifications: Object.fromEntries(n.map((r) => [r.status, r._count])),
        webhooks: Object.fromEntries(w.map((r) => [r.status, r._count])),
        failedNotifications: failed,
        deadWebhooks: dead,
      });
    }),
  );

  app.post(
    "/operator/notifications/:id/retry",
    requireState,
    asyncHandler(async (req, res) => {
      const id = parse(z.string().uuid(), req.params.id, "Id must be a UUID");
      const r = await prisma.notification.updateMany({
        where: { id, status: "FAILED" },
        data: { status: "PENDING", channel: "WHATSAPP", waAttempts: 0, smsAttempts: 0, nextAttemptAt: new Date(), lockedUntil: null, lastOutcome: null },
      });
      if (r.count === 0) throw new HttpError(404, "NOT_FOUND", "No failed notification with that id");
      res.json({ id, status: "PENDING" });
    }),
  );

  app.post(
    "/operator/webhooks/:id/retry",
    requireState,
    asyncHandler(async (req, res) => {
      const id = parse(z.string().uuid(), req.params.id, "Id must be a UUID");
      // createdAt restarts the retention window.
      const r = await prisma.webhookJob.updateMany({
        where: { id, status: "DEAD" },
        data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), createdAt: new Date(), lockedUntil: null },
      });
      if (r.count === 0) throw new HttpError(404, "NOT_FOUND", "No dead webhook with that id");
      res.json({ id, status: "PENDING" });
    }),
  );

  app.get(
    "/operator/subscriptions",
    requireState,
    asyncHandler(async (_req, res) => {
      res.json({ items: await prisma.partnerSubscription.findMany({ select: { partnerId: true, url: true, updatedAt: true } }) });
    }),
  );

  app.put(
    "/operator/subscriptions/:partnerId",
    requireState,
    asyncHandler(async (req, res) => {
      const partnerId = parse(z.string().uuid(), req.params.partnerId, "Partner id must be a UUID");
      const b = parse(
        z.object({
          url: z.string().url().refine((u) => /^https?:\/\//.test(u), "Must be http(s)"),
          secret: z.string().min(16).max(200).optional(),
        }),
        req.body,
        "A valid http(s) url is required",
      );
      const secret = b.secret ?? `whsec_${randomBytes(24).toString("base64url")}`;
      await prisma.partnerSubscription.upsert({ where: { partnerId }, create: { partnerId, url: b.url, secret }, update: { url: b.url, secret } });
      res.json({ partnerId, url: b.url, secret }); // the secret is shown here, then never listed again
    }),
  );

  app.use(errorHandler);
  return app;
}
