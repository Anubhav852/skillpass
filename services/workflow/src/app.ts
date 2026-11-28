import cors from "cors";
import express from "express";
import { prisma } from "./db";
import { errorHandler, notFound, requestId } from "./errors";
import { authRouter } from "./routes/auth";
import { rolesRouter } from "./routes/roles";
import { handoverRouter } from "./routes/handover";
import { reviewRouter } from "./routes/review";
import { resubmitRouter } from "./routes/resubmit";
import { stagesRouter } from "./routes/stages";
import { batchesRouter } from "./routes/batches";
import { coursesRouter } from "./routes/courses";

export function createApp() {
  const app = express();
  app.use(requestId);
  app.use(cors());
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "workflow" });
  });

  // Readiness: can we reach our own database?
  app.get("/ready", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ready", service: "workflow" });
    } catch {
      res.status(503).json({ status: "not_ready", service: "workflow" });
    }
  });

  app.use(authRouter);
  app.use(coursesRouter);
  app.use(batchesRouter);
  app.use(reviewRouter);
  app.use(handoverRouter);
  app.use(resubmitRouter);
  app.use(stagesRouter);
  app.use(rolesRouter);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
