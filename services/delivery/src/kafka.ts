import { Kafka } from "kafkajs";
import { config } from "./config";
import { handleEnvelope, type Envelope } from "./consumer";

// At-least-once: if handleEnvelope throws (e.g. database down) the message is retried.
export async function startConsumer(): Promise<void> {
  if (config.kafkaBrokers.length === 0) {
    console.log(JSON.stringify({ level: "warn", message: "KAFKA_BROKERS empty: not consuming events" }));
    return;
  }
  const kafka = new Kafka({ clientId: "skillpass-delivery", brokers: config.kafkaBrokers });
  const consumer = kafka.consumer({ groupId: config.kafkaGroup });
  await consumer.connect();
  await consumer.subscribe({ topic: config.kafkaTopic, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ message }) => {
      let env: Envelope;
      try {
        env = JSON.parse(message.value?.toString() ?? "");
      } catch {
        console.log(JSON.stringify({ level: "warn", message: "skipped unparseable message" }));
        return;
      }
      await handleEnvelope(env);
    },
  });
}
