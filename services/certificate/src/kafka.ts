import { Kafka, logLevel, type Consumer, type Producer } from "kafkajs";
import type { EventEnvelope, EventPublisher } from "./relay";

export function makeKafka(brokers: string[], clientId: string): Kafka {
  return new Kafka({ clientId, brokers, logLevel: logLevel.WARN });
}

// Messages are keyed by aggregate id, so one batch or certificate always lands in one partition, in order.
export class KafkaPublisher implements EventPublisher {
  private producer: Producer;
  private connected = false;

  constructor(
    kafka: Kafka,
    private topic: string,
  ) {
    this.producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
  }

  async publish(messages: { key: string; value: string }[]): Promise<void> {
    if (!this.connected) {
      await this.producer.connect();
      this.connected = true;
    }
    await this.producer.send({ topic: this.topic, acks: -1, messages });
  }
}

// The offset is committed only after the handler finishes, so a crash means the event is delivered again.
export async function runConsumer(
  kafka: Kafka,
  topic: string,
  groupId: string,
  handler: (event: EventEnvelope) => Promise<void>,
): Promise<Consumer> {
  const consumer = kafka.consumer({ groupId });
  await consumer.connect();
  await consumer.subscribe({ topic, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ message }) => {
      if (!message.value) return;
      await handler(JSON.parse(message.value.toString()) as EventEnvelope);
    },
  });
  return consumer;
}
