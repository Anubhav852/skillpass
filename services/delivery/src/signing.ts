import { createHmac, timingSafeEqual } from "node:crypto";

// Signature = "v1=" + hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`).
// Receivers must (1) recompute it over the RAW body, (2) reject old timestamps, (3) ignore repeated event ids.
export const signBody = (secret: string, timestamp: number | string, rawBody: string): string =>
  "v1=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");

export type SignatureCheck = "ok" | "bad_signature" | "stale";

export function verifySignature(a: {
  secret: string;
  rawBody: string;
  timestamp: string;
  signature: string;
  nowSec?: number;
  toleranceSec?: number;
}): SignatureCheck {
  const expected = Buffer.from(signBody(a.secret, a.timestamp, a.rawBody));
  const given = Buffer.from(a.signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "bad_signature";
  const now = a.nowSec ?? Math.floor(Date.now() / 1000);
  return Math.abs(now - Number(a.timestamp)) > (a.toleranceSec ?? 300) ? "stale" : "ok";
}
