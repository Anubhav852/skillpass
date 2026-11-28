import { createHmac, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { config } from "./config";
import { HttpError } from "./errors";
import type { PartnerKey } from "./generated/client";

export interface AuthUser {
  id: string;
  role: "STATE" | "CANDIDATE";
  phone: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      partner?: PartnerKey;
    }
  }
}

const sign = (payload: string) => createHmac("sha256", config.authSecret).update(payload).digest("base64url");

// Demo identity stand-in (like the workflow service's demo login). Production would use a real
// identity provider and OTP for candidates. Tokens are signed and expire.
export function signToken(u: AuthUser, ttlSec = 8 * 3600): string {
  const payload = Buffer.from(JSON.stringify({ ...u, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readToken(token: string): AuthUser | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof d.exp !== "number" || d.exp < Date.now() / 1000) return null;
    return { id: d.id, role: d.role, phone: d.phone ?? null };
  } catch {
    return null;
  }
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  const h = req.header("authorization") ?? "";
  const user = h.startsWith("Bearer ") ? readToken(h.slice(7)) : null;
  if (!user) return next(new HttpError(401, "UNAUTHENTICATED", "Sign in first"));
  req.user = user;
  next();
};

export const requireRole =
  (role: AuthUser["role"]): RequestHandler =>
  (req, _res, next) =>
    req.user?.role === role ? next() : next(new HttpError(403, "FORBIDDEN", "Your role cannot do this"));
