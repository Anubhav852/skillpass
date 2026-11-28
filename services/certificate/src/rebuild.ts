import { prisma } from "./db";
import { applyLedgerEvent } from "./ledger";

// Recreates the whole certificates table from the ledger in one transaction, so readers
// see either the old table or the new one, never a half-built one.
export async function rebuildReadModel(): Promise<{ events: number }> {
  return prisma.$transaction(
    async (tx) => {
      await tx.certificate.deleteMany();
      let cursor = 0;
      let events = 0;
      for (;;) {
        const page = await tx.ledgerEvent.findMany({ where: { seq: { gt: cursor } }, orderBy: { seq: "asc" }, take: 500 });
        if (page.length === 0) break;
        for (const ev of page) await applyLedgerEvent(tx, ev);
        cursor = page[page.length - 1].seq;
        events += page.length;
      }
      return { events };
    },
    { timeout: 120000 },
  );
}
