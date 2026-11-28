import { randomBytes } from "node:crypto";

// 32 symbols, no 0/O/1/I. 256 is a multiple of 32, so the mapping has no bias.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Random and non-sequential: 60 bits. Uniqueness is enforced by the database; callers retry on a collision.
export function newCertificateNumber(): string {
  const s = Array.from(randomBytes(12), (b) => ALPHABET[b % 32]).join("");
  return `NSM-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

// The value inside the QR code: 128 random bits, no personal data, not a database id.
export function newVerificationId(): string {
  return randomBytes(16).toString("base64url");
}
