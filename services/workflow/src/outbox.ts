import { randomUUID } from "node:crypto";
import type { Prisma } from "./generated/client";

// Versioned event envelope, stored in the same transaction as the change it announces.
export interface OutboxInput {
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  data: Prisma.InputJsonValue;
}

export async function emit(tx: Prisma.TransactionClient, e: OutboxInput): Promise<void> {
  await tx.outboxEvent.create({ data: { id: randomUUID(), schemaVersion: 1, ...e } });
}
