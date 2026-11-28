import { config } from "./config";
import { prisma } from "./db";
import { attemptNotification, dueWhere, reconcileStale } from "./notifications";
import type { Providers } from "./providers";
import { attemptWebhook } from "./webhooks";

async function inChunks<T>(items: T[], size: number, fn: (x: T) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

// One pass over everything that is due. `now` and `only` exist so tests control time and scope.
export async function runCycle(providers: Providers, now: Date = new Date(), only?: { notificationIds?: string[]; webhookIds?: string[] }) {
  await reconcileStale(providers, now, only?.notificationIds);
  const notifs = await prisma.notification.findMany({
    where: { ...dueWhere(now), ...(only?.notificationIds ? { id: { in: only.notificationIds } } : {}) },
    orderBy: { nextAttemptAt: "asc" },
    take: config.batchSize,
    select: { id: true },
  });
  await inChunks(notifs, config.concurrency, (n) => attemptNotification(n.id, providers, now));
  const hooks = await prisma.webhookJob.findMany({
    where: { ...dueWhere(now), ...(only?.webhookIds ? { id: { in: only.webhookIds } } : {}) },
    orderBy: { nextAttemptAt: "asc" },
    take: config.batchSize,
    select: { id: true },
  });
  await inChunks(hooks, config.concurrency, (h) => attemptWebhook(h.id, now));
  return { notifications: notifs.length, webhooks: hooks.length };
}

export function startWorker(providers: Providers) {
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runCycle(providers);
    } catch (e) {
      console.log(JSON.stringify({ level: "error", message: "worker cycle failed", detail: String(e) }));
    } finally {
      running = false;
    }
  }, config.pollMs);
}
