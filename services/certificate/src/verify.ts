import { prisma } from "./db";

export type VerifyStatus = "VALID" | "CANCELLED" | "REPLACED" | "NOT_FOUND";

// Only what is needed to establish authenticity. No phone, no internal ids, no file access.
export interface PublicResult {
  status: VerifyStatus;
  certificateNumber: string | null;
  candidateName: string | null;
  courseName: string | null;
  issuedAt: string | null;
  statusChangedAt: string | null;
  replacedBy: string | null;
}

export const NOT_FOUND: PublicResult = {
  status: "NOT_FOUND",
  certificateNumber: null,
  candidateName: null,
  courseName: null,
  issuedAt: null,
  statusChangedAt: null,
  replacedBy: null,
};

const NUMBER_RE = /^NSM-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const VID_RE = /^[A-Za-z0-9_-]{22}$/;

export function classify(raw: string): { kind: "number" | "vid"; value: string } | null {
  const s = raw.trim();
  const up = s.toUpperCase();
  if (NUMBER_RE.test(up)) return { kind: "number", value: up };
  if (VID_RE.test(s)) return { kind: "vid", value: s };
  return null;
}

// The single source of verification answers for the public page, QR scans and the partner API.
// It always reads the authoritative database.
export async function lookupMany(codes: string[]): Promise<{ result: PublicResult; certificateId: string | null }[]> {
  const keys = codes.map(classify);
  const numbers = [...new Set(keys.flatMap((k) => (k?.kind === "number" ? [k.value] : [])))];
  const vids = [...new Set(keys.flatMap((k) => (k?.kind === "vid" ? [k.value] : [])))];

  const rows =
    numbers.length || vids.length
      ? await prisma.certificate.findMany({
          where: { OR: [{ certificateNumber: { in: numbers } }, { verificationId: { in: vids } }] },
        })
      : [];
  const byNumber = new Map(rows.map((r) => [r.certificateNumber, r]));
  const byVid = new Map(rows.map((r) => [r.verificationId, r]));

  const replacedIds = rows.map((r) => r.replacedById).filter((x): x is string => Boolean(x));
  const repl = replacedIds.length
    ? await prisma.certificate.findMany({ where: { id: { in: replacedIds } }, select: { id: true, certificateNumber: true } })
    : [];
  const replNumber = new Map(repl.map((r) => [r.id, r.certificateNumber]));

  return keys.map((k) => {
    const row = !k ? undefined : k.kind === "number" ? byNumber.get(k.value) : byVid.get(k.value);
    if (!row) return { result: NOT_FOUND, certificateId: null };
    return {
      certificateId: row.id,
      result: {
        status: row.status,
        certificateNumber: row.certificateNumber,
        candidateName: row.candidateName,
        courseName: row.courseName,
        issuedAt: row.issuedAt.toISOString(),
        statusChangedAt: row.statusChangedAt?.toISOString() ?? null,
        replacedBy: row.replacedById ? (replNumber.get(row.replacedById) ?? null) : null,
      },
    };
  });
}
