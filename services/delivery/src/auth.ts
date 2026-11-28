import { createHmac, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { config } from "./config";
import { HttpError } from "./errors";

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
    }
  }
}

// Same token format as the certificate service's demo login (shared dev secret).
const sign = (payload: string) => createHmac("sha256", config.authSecret).update(payload).digest("base64url");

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

export const requireState: RequestHandler = (req, _res, next) => {
  const h = req.header("authorization") ?? "";
  const user = h.startsWith("Bearer ") ? readToken(h.slice(7)) : null;
  if (!user) return next(new HttpError(401, "UNAUTHENTICATED", "Sign in first"));
  if (user.role !== "STATE") return next(new HttpError(403, "FORBIDDEN", "Your role cannot do this"));
  req.user = user;
  next();
};
