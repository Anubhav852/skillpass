import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { handleEnvelope } from "./consumer";
import { prisma } from "./db";
import { generatePendingPdfs } from "./pdfWorker";
import { rebuildReadModel } from "./rebuild";
import { relayOnce, type EventEnvelope } from "./relay";
import { MemoryFileStore } from "./storage";
import { FlakyStore, MemoryPublisher, approvedEnvelope, makeCandidates, phone } from "./testkit";

const batchIdOf = (e: EventEnvelope) => e.aggregateId;
const certsOf = (e: EventEnvelope) => prisma.certificate.findMany({ where: { batchId: batchIdOf(e) }, orderBy: { candidateId: "asc" } });

describe("certificate issuance", () => {
  it("A4 (half): a batch of 75 yields one certificate each, with random identifiers and the full snapshot", async () => {
    const env = approvedEnvelope({ n: 75 });
    expect(await handleEnvelope(env)).toBe("processed");

    const certs = await certsOf(env);
    expect(certs).toHaveLength(75);
    expect(new Set(certs.map((c) => c.certificateNumber)).size).toBe(75);
    expect(new Set(certs.map((c) => c.verificationId)).size).toBe(75);
    for (const c of certs) {
      expect(c.certificateNumber).toMatch(/^NSM-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(c.verificationId).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(c.verificationId).not.toContain(c.batchId);
      expect(c.status).toBe("VALID");
      expect(c.ruleVersion).toBe(3);
      expect(c.criteriaHash).toMatch(/^hash-/);
    }
    expect(certs.filter((c) => c.overridden)).toHaveLength(7); // every 10th candidate is an override
    expect(await prisma.ledgerEvent.count({ where: { sourceEventId: env.eventId, type: "CertificateIssued" } })).toBe(75);
    expect(
      await prisma.outboxEvent.count({ where: { eventType: "CertificateIssued", data: { path: ["batchId"], equals: batchIdOf(env) } } }),
    ).toBe(75);
  });

  it("the same event twice, even at the same time, creates no duplicates", async () => {
    const env = approvedEnvelope({ n: 10 });
    await Promise.all([handleEnvelope(env), handleEnvelope(env)]);
    expect(await certsOf(env)).toHaveLength(10);
    expect(await prisma.ledgerEvent.count({ where: { sourceEventId: env.eventId, type: "CertificateIssued" } })).toBe(10);
    expect(await handleEnvelope(env)).toBe("duplicate");
    expect(await certsOf(env)).toHaveLength(10);
  });

  it("A5: a worker crash halfway resumes with no gaps and no duplicates", async () => {
    const candidates = makeCandidates(10);
    const env = approvedEnvelope({ candidates });
    await expect(handleEnvelope(env, { failAfter: 4 })).rejects.toThrow("simulated worker crash");
    expect(await certsOf(env)).toHaveLength(4);
    expect(await prisma.processedEvent.findUnique({ where: { eventId: env.eventId } })).toBeNull();

    expect(await handleEnvelope(env)).toBe("processed"); // the restarted worker gets the event again
    const certs = await certsOf(env);
    expect(certs).toHaveLength(10);
    expect(new Set(certs.map((c) => c.certificateNumber)).size).toBe(10);
    expect(certs.map((c) => c.candidateId).sort()).toEqual(candidates.map((c) => c.candidateId).sort());
    expect(await prisma.ledgerEvent.count({ where: { sourceEventId: env.eventId, type: "CertificateIssued" } })).toBe(10);
  });

  it("only one valid certificate per person and course; a repeat is recorded, not issued", async () => {
    const course = `DUP${randomUUID().slice(0, 6).toUpperCase()}`;
    const person = makeCandidates(1)[0];
    const first = approvedEnvelope({ candidates: [person], course });
    await handleEnvelope(first);

    const again = approvedEnvelope({ candidates: [{ ...person, candidateId: randomUUID() }], course });
    expect(await handleEnvelope(again)).toBe("processed");
    expect(await certsOf(again)).toHaveLength(0);
    expect(await prisma.ledgerEvent.count({ where: { sourceEventId: again.eventId, type: "IssueSkipped" } })).toBe(1);
    expect(await prisma.certificate.count({ where: { candidatePhone: person.phone, courseCode: course, status: "VALID" } })).toBe(1);

    // The database itself refuses a second valid row for the same person and course.
    const [existing] = await certsOf(first);
    const { id: _id, ...rest } = existing;
    await expect(
      prisma.certificate.create({
        data: { ...rest, id: randomUUID(), certificateNumber: "NSM-TEST-TEST-TEST", verificationId: randomUUID(), candidateId: randomUUID() },
      }),
    ).rejects.toThrow();
  });

  it("an event with a bad payload goes to the dead-letter table and does not block", async () => {
    const env = approvedEnvelope({ n: 2 });
    (env.data as Record<string, unknown>).candidates = "not a list";
    expect(await handleEnvelope(env)).toBe("dead_lettered");
    expect(await prisma.deadLetter.count({ where: { eventId: env.eventId } })).toBe(1);
    expect(await handleEnvelope(env)).toBe("duplicate");
  });
});

describe("ledger and rebuild", () => {
  it("A11: the read model rebuilt from the ledger gives identical data, even after it is damaged", async () => {
    const env = approvedEnvelope({ n: 20 });
    await handleEnvelope(env);
    const snapshot = async () => JSON.stringify(await prisma.certificate.findMany({ orderBy: { id: "asc" } }));
    const before = await snapshot();
    const ledgerBefore = await prisma.ledgerEvent.count();

    const first = await rebuildReadModel();
    expect(first.events).toBe(ledgerBefore);
    expect(await snapshot()).toBe(before);

    await prisma.certificate.deleteMany({ where: { batchId: batchIdOf(env) } }); // simulate a lost or damaged read model
    expect(await certsOf(env)).toHaveLength(0);
    await rebuildReadModel();
    expect(await snapshot()).toBe(before);
    expect(await prisma.ledgerEvent.count()).toBe(ledgerBefore);
  });

  it("the database refuses to change or delete ledger entries", async () => {
    const env = approvedEnvelope({ n: 2 });
    await handleEnvelope(env);
    await expect(prisma.ledgerEvent.deleteMany({ where: { sourceEventId: env.eventId } })).rejects.toThrow();
    await expect(prisma.ledgerEvent.updateMany({ where: { sourceEventId: env.eventId }, data: { type: "X" } })).rejects.toThrow();
  });
});

describe("PDFs and events", () => {
  it("stores one private PDF per certificate and resumes after a storage failure", async () => {
    const env = approvedEnvelope({ n: 5 });
    await handleEnvelope(env);
    const ids = (await certsOf(env)).map((c) => c.id);

    const flaky = new FlakyStore(3); // the third write fails
    await expect(generatePendingPdfs(flaky, { certificateIds: ids })).rejects.toThrow("storage unavailable");
    expect(await prisma.certificateFile.count({ where: { certificateId: { in: ids } } })).toBe(2);

    expect(await generatePendingPdfs(flaky, { certificateIds: ids })).toBe(3); // resumes with the rest
    expect(await prisma.certificateFile.count({ where: { certificateId: { in: ids } } })).toBe(5);
    expect(flaky.files.size).toBe(5);
    for (const buf of flaky.files.values()) expect(buf.subarray(0, 4).toString()).toBe("%PDF");
    expect(await generatePendingPdfs(new MemoryFileStore(), { certificateIds: ids })).toBe(0);
  });

  it("CertificateIssued events go out through the outbox relay, keyed by certificate", async () => {
    const env = approvedEnvelope({ n: 3 });
    await handleEnvelope(env);
    const ids = (await certsOf(env)).map((c) => c.id);
    const pub = new MemoryPublisher();
    expect(await relayOnce(pub, { aggregateIds: ids })).toBe(3);
    const events = pub.sent.map((m) => JSON.parse(m.value));
    expect(events.every((e) => e.eventType === "CertificateIssued" && e.schemaVersion === 1)).toBe(true);
    expect(pub.sent.map((m) => m.key).sort()).toEqual([...ids].sort());
    expect(events[0].data.candidatePhone).toBeTruthy(); // the delivery worker needs the phone
    void phone;
  });
});
