import { z } from "zod";
import { prisma } from "./db";
import { messageFor } from "./notifications";

export interface Envelope {
  eventId: string;
  eventType: string;
  occurredAt?: string;
  data: Record<string, unknown>;
}

const issued = z.object({
  certificateId: z.string().min(1),
  certificateNumber: z.string().min(1),
  verificationId: z.string().min(1),
  candidateName: z.string().min(1),
  candidatePhone: z.string().min(5),
  courseName: z.string().min(1),
});
const changed = z.object({
  certificateNumber: z.string().min(1),
  checkedByPartnerIds: z.array(z.string()).default([]),
  replacementCertificateNumber: z.string().optional(),
});

const log = (message: string, extra: object = {}) => console.log(JSON.stringify({ level: "warn", message, ...extra }));

// Safe to call twice with the same event: the processed_events insert is the gate.
export async function handleEnvelope(env: Envelope): Promise<void> {
  if (!env || typeof env.eventId !== "string") return log("ignored malformed message");

  if (env.eventType === "CertificateIssued") {
    const d = issued.safeParse(env.data);
    if (!d.success) return log("ignored invalid CertificateIssued", { eventId: env.eventId });
    await prisma.$transaction(async (tx) => {
      const first = await tx.processedEvent.createMany({ data: [{ eventId: env.eventId }], skipDuplicates: true });
      if (first.count === 0) return;
      await tx.notification.createMany({
        data: [{ certificateId: d.data.certificateId, certificateNumber: d.data.certificateNumber, recipientPhone: d.data.candidatePhone, message: messageFor(d.data) }],
        skipDuplicates: true, // a second event for the same certificate cannot create a second notification
      });
    });
    return;
  }

  if (env.eventType === "CertificateCancelled" || env.eventType === "CertificateReplaced") {
    const d = changed.safeParse(env.data);
    if (!d.success) return log("ignored invalid certificate change", { eventId: env.eventId });
    // Minimal payload: no phone, no internal ids, no reason text.
    const body = JSON.stringify({
      eventId: env.eventId,
      type: env.eventType === "CertificateCancelled" ? "certificate.cancelled" : "certificate.replaced",
      occurredAt: env.occurredAt ?? new Date().toISOString(),
      certificate: {
        number: d.data.certificateNumber,
        status: env.eventType === "CertificateCancelled" ? "CANCELLED" : "REPLACED",
        replacedBy: d.data.replacementCertificateNumber ?? null,
      },
    });
    await prisma.$transaction(async (tx) => {
      const first = await tx.processedEvent.createMany({ data: [{ eventId: env.eventId }], skipDuplicates: true });
      if (first.count === 0) return;
      await tx.webhookJob.createMany({
        data: d.data.checkedByPartnerIds.map((partnerId) => ({ eventId: env.eventId, partnerId, eventType: env.eventType, body })),
        skipDuplicates: true,
      });
    });
  }
}
