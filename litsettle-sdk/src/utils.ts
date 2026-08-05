import canonicalize from 'canonicalize';
import { createHash, randomBytes } from 'crypto';

export const UsspKinds = {
  SERVICE_REQUEST: 9000,
  SERVICE_SUBMISSION: 9001,
  ATTESTATION: 9002,
  SETTLEMENT_RECEIPT: 9003,
  SERVICE_LISTING: 9005,
  SERVICE_ACCEPTANCE: 9010,
  DISPUTE_NOTE: 9011,
} as const;

export function sha256(input: string | Uint8Array): string {
  const data = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  return createHash('sha256').update(data).digest('hex');
}

export function canonicalJson(obj: unknown): string {
  const out = canonicalize(obj);
  if (out === undefined) throw new Error('canonicalJson failed');
  return out;
}

export function canonicalHash(obj: unknown): string {
  return sha256(canonicalJson(obj));
}

export function randomHex(size = 32): string {
  return randomBytes(size).toString('hex');
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function timestampMs(): number {
  return Date.now();
}

export function stripPrefix(hexOrAddress: string): string {
  return hexOrAddress.replace(/^0x/, '');
}

export function asHex(input: string | Uint8Array): string {
  if (typeof input === 'string') return stripPrefix(input).toLowerCase();
  return Buffer.from(input).toString('hex').toLowerCase();
}
