import type { Prisma } from "./generated/client";

export interface EmitArgs {
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  data: Record<string, unknown>;
}

// Written in the same transaction as the change it announces.
export async function emit(tx: Prisma.TransactionClient, e: EmitArgs): Promise<void> {
  await tx.outboxEvent.create({
    data: {
      eventType: e.eventType,
      aggregateType: e.aggregateType,
      aggregateId: e.aggregateId,
      aggregateVersion: e.aggregateVersion,
      correlationId: e.correlationId,
      data: e.data as unknown as Prisma.InputJsonValue,
    },
  });
}
