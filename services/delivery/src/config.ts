import "dotenv/config";

const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.DELIVERY_PORT, 4003),
  kafkaBrokers: (process.env.KAFKA_BROKERS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  kafkaTopic: process.env.KAFKA_TOPIC ?? "skillpass.events",
  kafkaGroup: process.env.KAFKA_GROUP ?? "skillpass-delivery",
  whatsappUrl: process.env.WHATSAPP_URL ?? "http://localhost:4010/whatsapp",
  smsUrl: process.env.SMS_URL ?? "http://localhost:4010/sms",
  callbackBaseUrl: process.env.CALLBACK_BASE_URL ?? "http://localhost:4003",
  callbackSecret: process.env.CALLBACK_SECRET ?? "dev-only-callback-secret",
  webUrl: process.env.PUBLIC_WEB_URL ?? "http://localhost:5173",
  authSecret: process.env.CERT_AUTH_SECRET ?? "dev-only-secret-change-me",
  // Assumptions (the brief gives no numbers): 3 WhatsApp tries, then 3 SMS tries, bounded backoff.
  whatsappMaxAttempts: num(process.env.WHATSAPP_MAX_ATTEMPTS, 3),
  smsMaxAttempts: num(process.env.SMS_MAX_ATTEMPTS, 3),
  providerTimeoutMs: num(process.env.PROVIDER_TIMEOUT_MS, 3000),
  backoffBaseMs: num(process.env.BACKOFF_BASE_MS, 2000),
  backoffMaxMs: num(process.env.BACKOFF_MAX_MS, 60_000),
  reportWaitMs: num(process.env.REPORT_WAIT_MS, 300_000),
  leaseMs: num(process.env.LEASE_MS, 60_000),
  pollMs: num(process.env.WORKER_POLL_MS, 1000),
  batchSize: num(process.env.WORKER_BATCH, 50),
  concurrency: num(process.env.WORKER_CONCURRENCY, 10),
  // Webhooks: 1 min doubling up to 15 min, kept for 48 hours, then DEAD (operators see it).
  webhookBackoffBaseMs: num(process.env.WEBHOOK_BACKOFF_BASE_MS, 60_000),
  webhookBackoffMaxMs: num(process.env.WEBHOOK_BACKOFF_MAX_MS, 15 * 60_000),
  webhookMaxAgeMs: num(process.env.WEBHOOK_MAX_AGE_HOURS, 48) * 3_600_000,
  webhookTimeoutMs: num(process.env.WEBHOOK_TIMEOUT_MS, 5000),
};
