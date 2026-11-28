import "dotenv/config";

export const config = {
  port: Number(process.env.CERT_PORT ?? 4002),
  publicVerifyBaseUrl: process.env.PUBLIC_VERIFY_BASE_URL ?? "http://localhost:5173/verify",
  kafkaBrokers: (process.env.KAFKA_BROKERS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  kafkaTopic: process.env.KAFKA_TOPIC ?? "skillpass.events",
  s3: {
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9100",
    bucket: process.env.S3_BUCKET ?? "skillpass-certificates",
    accessKey: process.env.S3_ACCESS_KEY ?? "minio_local",
    secretKey: process.env.S3_SECRET_KEY ?? "minio_local_pw",
  },
  redisUrl: process.env.REDIS_URL ?? "",
  authSecret: process.env.CERT_AUTH_SECRET ?? "dev-only-secret-change-me",
  demoAuth: process.env.DEMO_AUTH !== "false",
  publicLimitPerMinute: Number(process.env.PUBLIC_LIMIT_PER_MINUTE ?? 600),
  partnerDefaultLimit: Number(process.env.PARTNER_DEFAULT_LIMIT ?? 5000),
  streamPollMs: Number(process.env.STREAM_POLL_MS ?? 1000),
};
