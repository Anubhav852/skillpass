import { config } from "./config";
import { prisma } from "./db";
import type { Notification } from "./generated/client";
import type { Channel, Outcome, Providers } from "./providers";

export const backoff = (n: number, base: number, max: number) => Math.min(base * 2 ** (n - 1), max);

export function messageFor(d: { candidateName: string; certificateNumber: string; courseName: string; verificationId: string }): string {
  return (
    `Hello ${d.candidateName}, your certificate ${d.certificateNumber} for ${d.courseName} is ready. ` +
    `Sign in to download it: ${config.webUrl}/candidate . Anyone can verify it: ${config.webUrl}/verify/${d.verificationId}`
  );
}

const dueWhere = (now: Date) => ({
  status: "PENDING",
  nextAttemptAt: { lte: now },
  OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
});

// Writes the outcome, decides the next step: retry, fall back to SMS, or give up (FAILED).
async function record(n: Notification, channel: Channel, out: Outcome, now: Date, sent = true): Promise<void> {
  const wa = n.waAttempts + (sent && channel === "WHATSAPP" ? 1 : 0);
  const sms = n.smsAttempts + (sent && channel === "SMS" ? 1 : 0);
  const base = { waAttempts: wa, smsAttempts: sms, lockedUntil: null, lastOutcome: out.kind, lastError: out.detail ?? null };
  await prisma.$transaction(async (tx) => {
    await tx.notificationAttempt.create({ data: { notificationId: n.id, channel, outcome: out.kind, detail: out.detail } });
    if (out.kind === "DELIVERED") {
      await tx.notification.update({ where: { id: n.id }, data: { ...base, status: "DELIVERED", deliveredVia: channel, deliveredAt: now, reportDueAt: null } });
      return;
    }
    if (out.kind === "ACCEPTED") {
      await tx.notification.update({ where: { id: n.id }, data: { ...base, status: "AWAITING_REPORT", reportDueAt: new Date(now.getTime() + config.reportWaitMs) } });
      return;
    }
    const used = channel === "WHATSAPP" ? wa : sms;
    const max = channel === "WHATSAPP" ? config.whatsappMaxAttempts : config.smsMaxAttempts;
    if (out.kind === "PERMANENT" || used >= max) {
      if (channel === "WHATSAPP") await tx.notification.update({ where: { id: n.id }, data: { ...base, status: "PENDING", channel: "SMS", nextAttemptAt: now, reportDueAt: null } });
      else await tx.notification.update({ where: { id: n.id }, data: { ...base, status: "FAILED", reportDueAt: null } });
      return;
    }
    await tx.notification.update({
      where: { id: n.id },
      data: { ...base, status: "PENDING", reportDueAt: null, nextAttemptAt: new Date(now.getTime() + backoff(used, config.backoffBaseMs, config.backoffMaxMs)) },
    });
  });
}

export async function attemptNotification(id: string, providers: Providers, now: Date): Promise<boolean> {
  // Claim with a lease. A crashed worker's lease expires and the job is picked up again.
  const claimed = await prisma.notification.updateMany({
    where: { id, ...dueWhere(now) },
    data: { lockedUntil: new Date(now.getTime() + config.leaseMs) },
  });
  if (claimed.count !== 1) return false;
  const n = await prisma.notification.findUniqueOrThrow({ where: { id } });
  const channel = n.channel as Channel;
  const key = `${n.id}:${channel}`;
  let out: Outcome | null = null;
  let sent = true;
  if (n.lastOutcome === "TIMEOUT") {
    // The provider may have accepted it before timing out: look before sending again.
    const s = await providers.status(channel, key);
    if (s) {
      out = s;
      sent = false;
    }
  }
  if (!out) out = await providers.send(channel, { to: n.recipientPhone, text: n.message, key, callbackUrl: `${config.callbackBaseUrl}/provider/callback` });
  await record(n, channel, out, now, sent);
  return true;
}

// Delivery report from the provider. Safe to receive twice.
export async function applyCallback(key: string, status: "DELIVERED" | "FAILED", now = new Date()): Promise<"applied" | "ignored"> {
  const [id, ch] = key.split(":");
  if (!id || (ch !== "WHATSAPP" && ch !== "SMS")) return "ignored";
  const n = await prisma.notification.findUnique({ where: { id } });
  if (!n || n.status === "DELIVERED") return "ignored";
  if (status === "DELIVERED") {
    await record(n, ch, { kind: "DELIVERED", detail: "delivery report" }, now, false);
    return "applied";
  }
  if (n.status === "AWAITING_REPORT" && n.channel === ch) {
    await record(n, ch, { kind: "TRANSIENT", detail: "provider reported failure" }, now, false);
    return "applied";
  }
  return "ignored";
}

// Accepted but no report for too long: ask the provider; otherwise count it as a failed try.
export async function reconcileStale(providers: Providers, now: Date, ids?: string[]): Promise<void> {
  const due = await prisma.notification.findMany({
    where: { status: "AWAITING_REPORT", reportDueAt: { lte: now }, ...(ids ? { id: { in: ids } } : {}) },
    take: config.batchSize,
  });
  for (const n of due) {
    const claimed = await prisma.notification.updateMany({
      where: { id: n.id, status: "AWAITING_REPORT", reportDueAt: { lte: now } },
      data: { reportDueAt: new Date(now.getTime() + config.leaseMs) },
    });
    if (claimed.count !== 1) continue;
    const ch = n.channel as Channel;
    const s = await providers.status(ch, `${n.id}:${ch}`);
    await record(n, ch, s?.kind === "DELIVERED" ? s : { kind: "TRANSIENT", detail: "no delivery report" }, now, false);
  }
}

export { dueWhere };
