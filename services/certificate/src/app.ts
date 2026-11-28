import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import { prisma } from "./db";
import { errorHandler } from "./errors";
import { buildRouter, type Deps } from "./routes";
import { streamHandler } from "./stream";

export function createApp(deps: Deps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors());
  app.use(express.json({ limit: "200kb" }));

  // Request id on every response, and one log line per partner call (no payload, no keys).
  app.use((req, res, next) => {
    const id = req.header("x-request-id") ?? randomUUID();
    res.locals.requestId = id;
    res.setHeader("x-request-id", id);
    const started = Date.now();
    res.on("finish", () => {
      const p = res.locals.partnerLog as { partnerId: string; count: number } | undefined;
      if (p && process.env.NODE_ENV !== "test") {
        console.log(JSON.stringify({ level: "info", message: "partner request", requestId: id, ...p, status: res.statusCode, latencyMs: Date.now() - started }));
      }
    });
    next();
  });

  app.get("/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ok", service: "certificate" });
    } catch {
      res.status(503).json({ status: "unavailable", service: "certificate" });
    }
  });

  app.get("/stream", streamHandler);
  app.use(buildRouter(deps));
  app.use(errorHandler);
  return app;
}
