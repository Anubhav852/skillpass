import { createHash, randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth, requireRole, signToken } from "./auth";
import { config } from "./config";
import { prisma } from "./db";
import { asyncHandler, HttpError, parse } from "./errors";
import type { RateLimiter, VerifyCache } from "./limits";
import { cancelCertificate, decideCorrection, requestCorrection } from "./ops";
import type { FileStore } from "./storage";
import { classify, lookupMany, type PublicResult } from "./verify";

export interface Deps {
  store: FileStore;
  limiter: RateLimiter;
  cache: VerifyCache;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const newApiKey = () => `skp_${randomBytes(24).toString("base64url")}`;
const idParam = z.string().uuid();

export function buildRouter({ store, limiter, cache }: Deps): Router {
  const r = Router();
  const corr = (res: Response) => res.locals.requestId as string;

  async function throttle(res: Response, key: string, limit: number, by = 1) {
    const h = await limiter.hit(key, limit, by);
    if (!h.allowed) {
      res.set("Retry-After", String(h.retryAfterSec));
      throw new HttpError(429, "RATE_LIMITED", "Too many requests. Try again later.");
    }
  }

  // ---------- demo sign-in ----------
  r.post(
    "/auth/demo-login",
    asyncHandler(async (req, res) => {
      if (!config.demoAuth) throw new HttpError(404, "NOT_FOUND", "Not found");
      const b = parse(
        z.object({ role: z.enum(["STATE", "CANDIDATE"]), phone: z.string().trim().min(5).max(20).optional() }),
        req.body,
        "Send a role, and a phone number for a candidate",
      );
      if (b.role === "CANDIDATE" && !b.phone) throw new HttpError(400, "VALIDATION_FAILED", "A candidate needs a phone number");
      const user = { id: b.role === "STATE" ? "state-office" : `candidate:${b.phone}`, role: b.role, phone: b.phone ?? null };
      res.json({ token: signToken(user), user });
    }),
  );

  // ---------- public verification (no login) ----------
  r.get(
    "/verify/:code",
    asyncHandler(async (req, res) => {
      await throttle(res, `ip:${req.ip}`, config.publicLimitPerMinute);
      res.set("Cache-Control", "no-store");
      const key = classify(req.params.code);
      if (!key) return res.status(404).json(await notFound());
      const cacheKey = `v:${key.kind}:${key.value}`;
      const hit = (await cache.get(cacheKey)) as PublicResult | null;
      if (hit) return res.json(hit);
      const [found] = await lookupMany([req.params.code]);
      if (found.result.status === "NOT_FOUND") return res.status(404).json(found.result);
      await cache.set(cacheKey, found.result);
      res.json(found.result);
    }),
  );
  const notFound = async () => (await lookupMany(["x"]))[0].result;

  // ---------- partner API ----------
  const partnerAuth = asyncHandler(async (req, _res, next) => {
    const key = req.header("x-api-key");
    if (!key) throw new HttpError(401, "API_KEY_REQUIRED", "Send your key in the x-api-key header");
    const p = await prisma.partnerKey.findUnique({ where: { keyHash: sha256(key) } });
    if (!p || p.status !== "ACTIVE") throw new HttpError(401, "INVALID_API_KEY", "The API key is not valid");
    req.partner = p;
    next();
  });

  r.post(
    "/partner/verify",
    partnerAuth,
    asyncHandler(async (req, res) => {
      const p = req.partner!;
      const body = parse(
        z.object({ numbers: z.array(z.string().max(64)).min(1).max(1000) }),
        req.body,
        "Send {\"numbers\": [...]} with 1 to 1000 entries",
      );
      res.locals.partnerLog = { partnerId: p.id, count: body.numbers.length };
      // Checked before any database lookup, so an over-limit partner costs almost nothing.
      await throttle(res, `partner:${p.id}`, p.rateLimitPerMinute, body.numbers.length);

      const found = await lookupMany(body.numbers);
      const ids = [...new Set(found.map((f) => f.certificateId).filter((x): x is string => Boolean(x)))];
      if (ids.length > 0) {
        // Persisted check history: step 8 notifies these partners if the certificate changes.
        await prisma.$executeRaw`
          INSERT INTO partner_checks ("partnerId", "certificateId")
          SELECT ${p.id}::text, x FROM unnest(${ids}::text[]) AS x
          ON CONFLICT ("partnerId", "certificateId") DO UPDATE SET "lastCheckedAt" = now()`;
      }
      res.json({ results: found.map((f, i) => ({ input: body.numbers[i], ...f.result })) });
    }),
  );

  // ---------- state office: partner keys ----------
  const state = [requireAuth, requireRole("STATE")];

  r.post(
    "/state/partners",
    ...state,
    asyncHandler(async (req, res) => {
      const b = parse(
        z.object({ name: z.string().trim().min(2).max(100), rateLimitPerMinute: z.number().int().min(1).max(100000).optional() }),
        req.body,
        "A partner name is required",
      );
      const apiKey = newApiKey();
      const p = await prisma.partnerKey.create({
        data: {
          partnerName: b.name,
          keyHash: sha256(apiKey),
          keyPrefix: apiKey.slice(0, 8),
          rateLimitPerMinute: b.rateLimitPerMinute ?? config.partnerDefaultLimit,
        },
      });
      // The key is shown once. Only its hash is stored.
      res.status(201).json({ id: p.id, name: p.partnerName, apiKey, rateLimitPerMinute: p.rateLimitPerMinute });
    }),
  );

  r.get(
    "/state/partners",
    ...state,
    asyncHandler(async (_req, res) => {
      const items = await prisma.partnerKey.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, partnerName: true, keyPrefix: true, rateLimitPerMinute: true, status: true, createdAt: true, rotatedAt: true },
      });
      res.json({ items });
    }),
  );

  r.post(
    "/state/partners/:id/rotate",
    ...state,
    asyncHandler(async (req, res) => {
      const id = parse(idParam, req.params.id, "Partner id must be a UUID");
      const exists = await prisma.partnerKey.findUnique({ where: { id } });
      if (!exists) throw new HttpError(404, "PARTNER_NOT_FOUND", "Partner not found");
      const apiKey = newApiKey();
      await prisma.partnerKey.update({
        where: { id },
        data: { keyHash: sha256(apiKey), keyPrefix: apiKey.slice(0, 8), status: "ACTIVE", rotatedAt: new Date() },
      });
      res.json({ id, apiKey }); // the old key stops working at once
    }),
  );

  r.post(
    "/state/partners/:id/revoke",
    ...state,
    asyncHandler(async (req, res) => {
      const id = parse(idParam, req.params.id, "Partner id must be a UUID");
      const done = await prisma.partnerKey.updateMany({ where: { id }, data: { status: "REVOKED" } });
      if (done.count === 0) throw new HttpError(404, "PARTNER_NOT_FOUND", "Partner not found");
      res.json({ id, status: "REVOKED" });
    }),
  );

  // ---------- state office: certificates and corrections ----------
  const numberParam = (req: Request) => {
    const k = classify(String(req.params.number));
    if (!k || k.kind !== "number") throw new HttpError(400, "VALIDATION_FAILED", "Not a certificate number");
    return k.value;
  };

  r.get(
    "/state/certificates/:number",
    ...state,
    asyncHandler(async (req, res) => {
      const c = await prisma.certificate.findUnique({ where: { certificateNumber: numberParam(req) } });
      if (!c) throw new HttpError(404, "CERTIFICATE_NOT_FOUND", "Certificate not found");
      const ids = [c.id, c.replacedById, c.replacesId].filter((x): x is string => Boolean(x));
      const history = await prisma.ledgerEvent.findMany({
        where: { aggregateId: { in: ids } },
        orderBy: { seq: "asc" },
        select: { seq: true, type: true, aggregateId: true, aggregateVersion: true, createdAt: true, data: true },
      });
      res.json({ certificate: c, history });
    }),
  );

  r.post(
    "/state/certificates/:number/cancel",
    ...state,
    asyncHandler(async (req, res) => {
      const number = numberParam(req);
      const b = parse(z.object({ reason: z.string().trim().min(5).max(500) }), req.body, "A reason of at least 5 characters is required");
      const evict = await cancelCertificate(req.user!, number, b.reason, corr(res));
      await cache.evict(evict); // after the commit
      res.json({ certificateNumber: number, status: "CANCELLED" });
    }),
  );

  r.get(
    "/state/corrections",
    ...state,
    asyncHandler(async (req, res) => {
      const status = parse(z.enum(["PENDING", "APPROVED", "REJECTED"]).default("PENDING"), req.query.status, "Unknown status");
      const items = await prisma.correctionRequest.findMany({ where: { status }, orderBy: { createdAt: "asc" }, take: 200 });
      res.json({ items });
    }),
  );

  r.post(
    "/state/corrections/:id/decision",
    ...state,
    asyncHandler(async (req, res) => {
      const id = parse(idParam, req.params.id, "Request id must be a UUID");
      const b = parse(
        z.object({ decision: z.enum(["APPROVE", "REJECT"]), reason: z.string().trim().min(5).max(500) }),
        req.body,
        "A decision and a reason of at least 5 characters are required",
      );
      const out = await decideCorrection(req.user!, id, b.decision, b.reason, corr(res));
      await cache.evict(out.evict);
      res.json({ decision: b.decision, newCertificateNumber: out.newCertificateNumber });
    }),
  );

  // ---------- candidate: only their own certificates ----------
  const cand = [requireAuth, requireRole("CANDIDATE")];

  r.get(
    "/candidate/certificates",
    ...cand,
    asyncHandler(async (req, res) => {
      const rows = await prisma.certificate.findMany({ where: { candidatePhone: req.user!.phone! }, orderBy: { issuedAt: "desc" } });
      res.json({
        items: rows.map((c) => ({
          id: c.id,
          certificateNumber: c.certificateNumber,
          courseName: c.courseName,
          status: c.status,
          issuedAt: c.issuedAt,
          generation: c.generation,
        })),
      });
    }),
  );

  r.get(
    "/candidate/certificates/:id/download",
    ...cand,
    asyncHandler(async (req, res) => {
      const id = parse(idParam, req.params.id, "Certificate id must be a UUID");
      const c = await prisma.certificate.findFirst({ where: { id, candidatePhone: req.user!.phone! } });
      if (!c) throw new HttpError(404, "CERTIFICATE_NOT_FOUND", "Certificate not found");
      if (c.status !== "VALID") throw new HttpError(409, "NOT_VALID", `This certificate is ${c.status}`);
      const file = await prisma.certificateFile.findUnique({ where: { certificateId: c.id } });
      const bytes = file ? await store.get(file.objectKey) : null;
      if (!bytes) throw new HttpError(404, "PDF_NOT_READY", "The PDF is still being prepared. Try again shortly.");
      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${c.certificateNumber}.pdf"`,
        "Cache-Control": "private, no-store",
      });
      res.send(bytes);
    }),
  );

  r.post(
    "/candidate/certificates/:id/corrections",
    ...cand,
    asyncHandler(async (req, res) => {
      const id = parse(idParam, req.params.id, "Certificate id must be a UUID");
      const b = parse(
        z.object({ newName: z.string().trim().min(2).max(120), reason: z.string().trim().min(5).max(500) }),
        req.body,
        "A corrected name and a reason of at least 5 characters are required",
      );
      const created = await requestCorrection(req.user!, id, b.newName, b.reason, corr(res));
      res.status(201).json({ id: created.id, status: created.status });
    }),
  );

  r.get(
    "/candidate/corrections",
    ...cand,
    asyncHandler(async (req, res) => {
      const items = await prisma.correctionRequest.findMany({
        where: { requesterPhone: req.user!.phone! },
        orderBy: { createdAt: "desc" },
        select: { id: true, certificateId: true, newName: true, status: true, decisionReason: true, createdAt: true, decidedAt: true },
      });
      res.json({ items });
    }),
  );

  return r;
}
