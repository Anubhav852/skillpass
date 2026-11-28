import type { Prisma } from "./generated/client";

// One helper for every audit record. Always called inside the same transaction as the change
// it describes, so the history can never disagree with the data.
export interface AuditInput {
  actor: { id: string; role: string } | null;
  action: string;
  targetType: string;
  targetId: string;
  reason?: string;
  oldState?: string;
  newState?: string;
  ruleVersionId?: string;
  correlationId: string;
  data?: Prisma.InputJsonValue;
}

export async function writeAudit(tx: Prisma.TransactionClient, e: AuditInput): Promise<void> {
  await tx.auditEvent.create({
    data: {
      actorId: e.actor?.id,
      actorRole: e.actor?.role ?? "SYSTEM",
      action: e.action,
      targetType: e.targetType,
      targetId: e.targetId,
      reason: e.reason,
      oldState: e.oldState,
      newState: e.newState,
      ruleVersionId: e.ruleVersionId,
      correlationId: e.correlationId,
      data: e.data,
    },
  });
}
