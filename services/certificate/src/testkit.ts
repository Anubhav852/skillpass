// Shared helpers for tests (excluded from the production build).
import { randomBytes, randomUUID } from "node:crypto";
import type { EventEnvelope, EventPublisher } from "./relay";
import { MemoryFileStore } from "./storage";

const base = 6_000_000_000 + Math.floor(Math.random() * 2_000_000_000);
let counter = 0;
export const phone = () => `+91${base + counter++}`;
export const courseCode = () => `T${randomBytes(4).toString("hex").toUpperCase()}`;

export interface TestCandidate {
  candidateId: string;
  row: number;
  name: string;
  phone: string;
  criteriaHash: string;
  qualifiedByRule: boolean;
  overridden: boolean;
}

export function makeCandidates(n: number): TestCandidate[] {
  return Array.from({ length: n }, (_, i) => ({
    candidateId: randomUUID(),
    row: i + 2,
    name: `Candidate ${i}`,
    phone: phone(),
    criteriaHash: `hash-${i}`,
    qualifiedByRule: i % 10 !== 9,
    overridden: i % 10 === 9,
  }));
}

// Builds the same envelope the workflow service's relay publishes for BatchApproved.
export function approvedEnvelope(
  opts: { candidates?: TestCandidate[]; n?: number; batchId?: string; course?: string } = {},
): EventEnvelope {
  const batchId = opts.batchId ?? randomUUID();
  return {
    eventId: randomUUID(),
    eventType: "BatchApproved",
    schemaVersion: 1,
    aggregateType: "BATCH",
    aggregateId: batchId,
    aggregateVersion: 7,
    occurredAt: new Date().toISOString(),
    correlationId: randomUUID(),
    data: {
      batchId,
      round: 1,
      decision: "APPROVE",
      resultingStatus: "APPROVED",
      courseCode: opts.course ?? courseCode(),
      courseName: "Test Course",
      ruleVersion: 3,
      ruleVersionId: randomUUID(),
      centreCode: "TSR-01",
      districtCode: "THR",
      candidates: opts.candidates ?? makeCandidates(opts.n ?? 5),
    },
  };
}

export class MemoryPublisher implements EventPublisher {
  sent: { key: string; value: string }[] = [];
  async publish(messages: { key: string; value: string }[]) {
    this.sent.push(...messages);
  }
}

// Fails on its Nth write, like a storage outage in the middle of a run.
export class FlakyStore extends MemoryFileStore {
  puts = 0;
  constructor(private failOn: number) {
    super();
  }
  async put(key: string, body: Buffer) {
    this.puts++;
    if (this.puts === this.failOn) throw new Error("storage unavailable");
    await super.put(key, body);
  }
}
