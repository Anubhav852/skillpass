import { prisma } from "./db";
import type { Prisma } from "./generated/client";
import { approvedSchema, isUnique, issueForBatch } from "./issue";
import type { EventEnvelope } from "./relay";

export type HandleResult = "processed" | "duplicate" | "dead_lettered";

async function markProcessed(db: Prisma.TransactionClient | typeof prisma, env: EventEnvelope): Promise<void> {
  try {
    await db.processedEvent.create({ data: { eventId: env.eventId, eventType: env.eventType } });
  } catch (e) {
    if (!isUnique(e)) throw e; // another worker finished the same event first
  }
}

// Called for every message. The event id is recorded only after all of its work is done, so a crash
// means the event comes back; per-candidate dedupe in issueOne makes the second pass safe.
export async function handleEnvelope(env: EventEnvelope, opts: { failAfter?: number } = {}): Promise<HandleResult> {
  if (await prisma.processedEvent.findUnique({ where: { eventId: env.eventId } })) return "duplicate";

  if (env.eventType === "BatchApproved") {
    const parsed = approvedSchema.safeParse(env.data);
    if (!parsed.success) {
      await prisma.$transaction(async (tx) => {
        await tx.deadLetter.create({
          data: {
            eventId: env.eventId,
            eventType: env.eventType,
            reason: parsed.error.message.slice(0, 2000),
            payload: env as unknown as Prisma.InputJsonValue,
          },
        });
        await markProcessed(tx, env);
      });
      return "dead_lettered";
    }
    await issueForBatch(env, parsed.data, opts);
  }
  // Other event types (including this service's own) need nothing here.
  await markProcessed(prisma, env);
  return "processed";
}
