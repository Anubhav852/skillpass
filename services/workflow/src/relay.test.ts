import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "./db";
import { relayOnce, type EventEnvelope, type EventPublisher } from "./relay";
import { loadActors, toDistrictApproved, type Actors } from "./testkit";

class MemoryPublisher implements EventPublisher {
  sent: { key: string; value: string }[] = [];
  failNext: "before" | "after" | null = null;
  async publish(messages: { key: string; value: string }[]) {
    if (this.failNext === "before") {
      this.failNext = null;
      throw new Error("broker down");
    }
    this.sent.push(...messages);
    if (this.failNext === "after") {
      this.failNext = null;
      throw new Error("connection lost after the broker accepted the messages");
    }
  }
  events(): EventEnvelope[] {
    return this.sent.map((m) => JSON.parse(m.value));
  }
}

let a: Actors;
beforeAll(async () => {
  a = await loadActors();
});

describe("outbox relay", () => {
  it("publishes events in order with the versioned envelope, then has nothing left", async () => {
    const id = await toDistrictApproved(a);
    const pub = new MemoryPublisher();
    expect(await relayOnce(pub, { aggregateIds: [id] })).toBe(3);

    const events = pub.events();
    expect(events.map((e) => e.eventType)).toEqual(["BatchSubmitted", "DistrictDecisionRecorded", "DistrictDecisionRecorded"]);
    expect(events.every((e) => e.aggregateId === id && e.schemaVersion === 1 && e.eventId && e.correlationId)).toBe(true);
    expect(events[0].aggregateVersion).toBeLessThan(events[2].aggregateVersion);
    expect(pub.sent.every((m) => m.key === id)).toBe(true);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: id, publishedAt: null } })).toBe(0);
    expect(await relayOnce(pub, { aggregateIds: [id] })).toBe(0);
  });

  it("a broker outage loses nothing: events stay in the outbox and go out when it recovers", async () => {
    const id = await toDistrictApproved(a);
    const pub = new MemoryPublisher();
    pub.failNext = "before";
    await expect(relayOnce(pub, { aggregateIds: [id] })).rejects.toThrow("broker down");
    expect(await prisma.outboxEvent.count({ where: { aggregateId: id, publishedAt: null } })).toBe(3);
    expect(pub.sent).toHaveLength(0);

    expect(await relayOnce(pub, { aggregateIds: [id] })).toBe(3);
    expect(pub.sent).toHaveLength(3);
  });

  it("delivery is at-least-once: a lost acknowledgement repeats events with the same eventId", async () => {
    const id = await toDistrictApproved(a);
    const pub = new MemoryPublisher();
    pub.failNext = "after";
    await expect(relayOnce(pub, { aggregateIds: [id] })).rejects.toThrow();
    await relayOnce(pub, { aggregateIds: [id] });

    expect(pub.sent).toHaveLength(6);
    expect(new Set(pub.events().map((e) => e.eventId)).size).toBe(3);
  });
});
