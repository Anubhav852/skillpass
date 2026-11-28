import cors from "cors";
import express from "express";
import { prisma } from "./db";

// Verification and download routes are added in the next step.
export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors());
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ok", service: "certificate" });
    } catch {
      res.status(503).json({ status: "unavailable", service: "certificate" });
    }
  });

  return app;
}
