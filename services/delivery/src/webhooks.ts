import { config } from "./config";
import { prisma } from "./db";
import { backoff, dueWhere } from "./notifications";
import { signBody } from "./signing";

export async function attemptWebhook(id: string, now: Date): Promise<boolean> {
  const claimed = await prisma.webhookJob.updateMany({
    where: { id, ...dueWhere(now) },
    data: { lockedUntil: new Date(now.getTime() + config.leaseMs) },
  });
  if (claimed.count !== 1) return false;
  const job = await prisma.webhookJob.findUniqueOrThrow({ where: { id } });
  const sub = await prisma.partnerSubscription.findUnique({ where: { partnerId: job.partnerId } });
  if (!sub) {
    await prisma.webhookJob.update({ where: { id }, data: { status: "DEAD", lockedUntil: null, lastError: "no webhook subscription registered for this partner" } });
    return true;
  }
  const ts = Math.floor(now.getTime() / 1000);
  let error: string | null = null;
  try {
    const res = await fetch(sub.url, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        "x-skillpass-event-id": job.eventId,
        "x-skillpass-timestamp": String(ts),
        "x-skillpass-signature": signBody(sub.secret, ts, job.body),
      },
      body: job.body,
      signal: AbortSignal.timeout(config.webhookTimeoutMs),
    });
    if (!res.ok) error = `HTTP ${res.status}`;
  } catch (e) {
    error = (e as Error).name === "TimeoutError" ? "timeout" : "connection failed";
  }
  const attempts = job.attempts + 1;
  if (!error) {
    await prisma.webhookJob.update({ where: { id }, data: { status: "DELIVERED", attempts, deliveredAt: now, lockedUntil: null, lastError: null } });
    return true;
  }
  const expired = now.getTime() - job.createdAt.getTime() > config.webhookMaxAgeMs;
  await prisma.webhookJob.update({
    where: { id },
    data: {
      attempts,
      lastError: error,
      lockedUntil: null,
      ...(expired ? { status: "DEAD" } : { nextAttemptAt: new Date(now.getTime() + backoff(attempts, config.webhookBackoffBaseMs, config.webhookBackoffMaxMs)) }),
    },
  });
  return true;
}
