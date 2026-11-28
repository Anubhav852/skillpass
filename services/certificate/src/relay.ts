import { prisma } from "./db";
import { Prisma } from "./generated/client";

// The versioned envelope every event message uses.
export interface EventEnvelope {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: string;
  correlationId: string;
  data: Record<string, unknown>;
}

export interface EventPublisher {
  publish(messages: { key: string; value: string }[]): Promise<void>;
}

interface Row {
  id: string;
  eventType: string;
  schemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  occurredAt: Date;
  data: Record<string, unknown>;
}

function toEnvelope(r: Row): EventEnvelope {
  return {
    eventId: r.id,
    eventType: r.eventType,
    schemaVersion: r.schemaVersion,
    aggregateType: r.aggregateType,
    aggregateId: r.aggregateId,
    aggregateVersion: r.aggregateVersion,
    occurredAt: r.occurredAt.toISOString(),
    correlationId: r.correlationId,
    data: r.data,
  };
}

// Publishes unpublished outbox rows in `seq` order. If publishing fails, the transaction rolls back
// and the rows stay unpublished, so nothing is lost. If the broker accepted the messages but the
// database update fails, they are sent again: delivery is at-least-once and consumers dedupe on eventId.
// Run one relay per service so per-aggregate order is kept.
export async function relayOnce(
  publisher: EventPublisher,
  opts: { limit?: number; aggregateIds?: string[] } = {},
): Promise<number> {
  const limit = opts.limit ?? 100;
  const filter = opts.aggregateIds?.length
    ? Prisma.sql`AND "aggregateId" IN (${Prisma.join(opts.aggregateIds)})`
    : Prisma.empty;
  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<Row[]>`
        SELECT id, "eventType", "schemaVersion", "aggregateType", "aggregateId", "aggregateVersion",
               "correlationId", "occurredAt", data
        FROM outbox_events
        WHERE "publishedAt" IS NULL ${filter}
        ORDER BY seq
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return 0;
      await publisher.publish(rows.map((r) => ({ key: r.aggregateId, value: JSON.stringify(toEnvelope(r)) })));
      await tx.outboxEvent.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { publishedAt: new Date() } });
      return rows.length;
    },
    { timeout: 30000 },
  );
}

// Polls the outbox. Errors (for example the broker being down) are reported and retried next tick.
export function startRelay(publisher: EventPublisher, onError: (e: unknown) => void, intervalMs = 1000): () => void {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      while ((await relayOnce(publisher)) > 0) {
        /* drain */
      }
    } catch (e) {
      onError(e);
    } finally {
      running = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
