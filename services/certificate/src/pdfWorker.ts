import { prisma } from "./db";
import { Prisma } from "./generated/client";
import { renderCertificatePdf } from "./pdf";
import type { FileStore } from "./storage";

export const pdfKeyFor = (certificateId: string) => `certificates/${certificateId}.pdf`;

// Renders and stores a PDF for every valid certificate that has none yet. The object key is
// derived from the certificate id, so a crash between "stored" and "recorded" just repeats
// the same write on the next run. Returns how many files it stored.
export async function generatePendingPdfs(
  store: FileStore,
  opts: { limit?: number; certificateIds?: string[] } = {},
): Promise<number> {
  const limit = opts.limit ?? 50;
  const filter = opts.certificateIds?.length ? Prisma.sql`AND c.id IN (${Prisma.join(opts.certificateIds)})` : Prisma.empty;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT c.id
    FROM certificates c
    LEFT JOIN certificate_files f ON f."certificateId" = c.id
    WHERE f."certificateId" IS NULL AND c.status = 'VALID' ${filter}
    ORDER BY c."issuedAt", c.id
    LIMIT ${limit}`;

  let stored = 0;
  for (const { id } of rows) {
    const cert = await prisma.certificate.findUnique({ where: { id } });
    if (!cert || cert.status !== "VALID") continue;
    const pdf = await renderCertificatePdf(cert);
    const key = pdfKeyFor(id);
    await store.put(key, pdf);
    await prisma.certificateFile.createMany({
      data: [{ certificateId: id, objectKey: key, sizeBytes: pdf.length }],
      skipDuplicates: true,
    });
    stored++;
  }
  return stored;
}
