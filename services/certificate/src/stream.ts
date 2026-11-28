import { readToken } from "./auth";
import { config } from "./config";
import { prisma } from "./db";
import { asyncHandler, HttpError } from "./errors";

const TYPES = ["CertificateIssued", "CertificateCancelled", "CertificateReplaced"];

function refsOf(type: string, data: unknown): string[] {
  const d = (data ?? {}) as { certificateId?: string; oldCertificateId?: string; replacement?: { certificateId?: string } };
  if (type === "CertificateReplaced") return [d.oldCertificateId, d.replacement?.certificateId].filter((x): x is string => Boolean(x));
  return d.certificateId ? [d.certificateId] : [];
}

// One-way live updates (SSE) read from the durable ledger, not from memory.
// The event id is the ledger sequence, so a reconnecting browser (Last-Event-ID) replays what it missed.
// EventSource cannot set headers, so the demo token travels in the query string (documented limitation).
export const streamHandler = asyncHandler(async (req, res) => {
  const user = readToken(String(req.query.token ?? ""));
  if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in first");

  const given = Number(req.header("last-event-id") ?? req.query.cursor);
  let cursor = Number.isFinite(given)
    ? given
    : Number((await prisma.ledgerEvent.findFirst({ orderBy: { seq: "desc" }, select: { seq: true } }))?.seq ?? 0);

  res.status(200).set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  res.write("retry: 2000\n\n");

  let busy = false;
  let closed = false;
  const tick = async () => {
    if (busy || closed) return;
    busy = true;
    try {
      const events = await prisma.ledgerEvent.findMany({
        where: { seq: { gt: cursor }, type: { in: TYPES } },
        orderBy: { seq: "asc" },
        take: 200,
        select: { seq: true, type: true, data: true },
      });
      if (events.length > 0) {
        const items = events.map((e) => ({ e, ids: refsOf(e.type, e.data) }));
        const certs = await prisma.certificate.findMany({
          where: { id: { in: [...new Set(items.flatMap((i) => i.ids))] } },
          select: { id: true, certificateNumber: true, status: true, candidatePhone: true },
        });
        const byId = new Map(certs.map((c) => [c.id, c]));
        for (const { e, ids } of items) {
          // authorization: the state office sees everything, a candidate only their own certificates
          const visible = ids.flatMap((id) => byId.get(id) ?? []).filter((c) => user.role === "STATE" || c.candidatePhone === user.phone);
          if (visible.length > 0 && !closed) {
            const payload = { type: e.type, certificates: visible.map((c) => ({ id: c.id, certificateNumber: c.certificateNumber, status: c.status })) };
            res.write(`id: ${e.seq}\nevent: certificate\ndata: ${JSON.stringify(payload)}\n\n`);
          }
          cursor = Number(e.seq);
        }
      }
    } catch {
      /* try again on the next tick */
    } finally {
      busy = false;
    }
  };
  const poll = setInterval(tick, config.streamPollMs);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    closed = true;
    clearInterval(poll);
    clearInterval(ping);
  });
  void tick();
});
