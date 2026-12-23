/**
 * Secrets, certificate serials and certificate signatures (docs/DECISIONS.md sections 6, 7 and 9).
 */

import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/** sha256 of the device secret, as stored in users.secret_hash. The server never stores the secret itself. */
export function hashSecret(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest();
}

/** Constant-time comparison of two byte strings (false at once for different lengths, which leaks nothing useful). */
export function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A device secret is 32 random bytes in base64url (43 characters); a little longer is tolerated, shorter is refused. */
export const SECRET_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

/** No I, O, 0 or 1, so a serial read aloud or from a photo is hard to confuse. 32 symbols, 8 of them = 40 bits. */
const SERIAL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const SERIAL_PATTERN = /^HUE-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

export function newSerial(): string {
  const pick = (): string => Array.from({ length: 4 }, () => SERIAL_ALPHABET[randomInt(SERIAL_ALPHABET.length)]).join('');
  return `HUE-${pick()}-${pick()}`;
}

/** The fields a certificate signature covers (section 9: `serial|userId|colors|span|deckId|issuedAt`). */
export interface SignedBadgeFields {
  serial: string;
  userId: string;
  colors: number;
  memorySpanDays: number;
  deckId: string;
  /** Exact instant, serialised as ISO-8601 UTC with milliseconds. */
  issuedAt: Date;
}

export function badgePayload(f: SignedBadgeFields): string {
  return [f.serial, f.userId, f.colors, f.memorySpanDays, f.deckId, f.issuedAt.toISOString()].join('|');
}

export function signBadge(f: SignedBadgeFields, key: string | Uint8Array): string {
  return createHmac('sha256', key).update(badgePayload(f), 'utf8').digest('base64url');
}

export function verifyBadgeSignature(f: SignedBadgeFields, signature: string, key: string | Uint8Array): boolean {
  return safeEqual(Buffer.from(signBadge(f, key)), Buffer.from(signature));
}
