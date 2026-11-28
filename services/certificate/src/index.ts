import { createApp } from "./app";
import { config } from "./config";
import { handleEnvelope } from "./consumer";
import { PgCounter, RateLimiter, RedisCounter, RedisKV, VerifyCache, makeRedis } from "./limits";
import { KafkaPublisher, makeKafka, runConsumer } from "./kafka";
import { generatePendingPdfs } from "./pdfWorker";
import { startRelay } from "./relay";
import { S3FileStore } from "./storage";

const log = (level: string, message: string, extra: object = {}) =>
  console.log(JSON.stringify({ level, message, ...extra }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const redis = makeRedis(config.redisUrl);
const store = S3FileStore.fromConfig();
createApp({
  store,
  limiter: new RateLimiter(redis ? new RedisCounter(redis) : null, new PgCounter()),
  cache: new VerifyCache(redis ? new RedisKV(redis) : null),
}).listen(config.port, () => log("info", `certificate service listening on ${config.port}`));

// PDF worker: picks up certificates without a stored file. Safe to repeat; it resumes after a crash.
let bucketReady = false;
let busy = false;
setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    if (!bucketReady) {
      await store.ensureBucket();
      bucketReady = true;
    }
    let n: number;
    do {
      n = await generatePendingPdfs(store);
      if (n > 0) log("info", "pdfs stored", { count: n });
    } while (n > 0);
  } catch (e) {
    log("error", "pdf worker failed", { message: String(e) });
  } finally {
    busy = false;
  }
}, 2000);

// Event consumer and outbox relay: only when a broker is configured.
if (config.kafkaBrokers.length > 0) {
  const kafka = makeKafka(config.kafkaBrokers, "certificate-service");
  startRelay(new KafkaPublisher(kafka, config.kafkaTopic), (e) => log("error", "outbox relay failed", { message: String(e) }));
  void (async () => {
    for (;;) {
      try {
        await runConsumer(kafka, config.kafkaTopic, "certificate-service", async (event) => {
          const result = await handleEnvelope(event);
          if (event.eventType === "BatchApproved") log("info", "batch approved handled", { eventId: event.eventId, result });
        });
        log("info", "consumer started", { brokers: config.kafkaBrokers });
        return;
      } catch (e) {
        log("error", "consumer could not start, retrying", { message: String(e) });
        await sleep(5000);
      }
    }
  })();
} else {
  log("warn", "KAFKA_BROKERS not set: consumer and relay are off");
}
