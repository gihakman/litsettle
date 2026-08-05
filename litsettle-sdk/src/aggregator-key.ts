import fs from 'fs';
import path from 'path';
import { getPublicKey, signMessage, NETWORKS } from '@unicitylabs/sphere-sdk';

/** Structural subset of Sphere we need — avoids nominal-type conflicts when the
 *  SDK is deduped into multiple node_modules copies across a monorepo. */
export interface SphereLike {
  deriveAddress(index: number): { privateKey: string };
}

export const SGW_CHALLENGE_PREFIX = 'unicity:sgw:auth:v1\n';

export class SgwChallengeError extends Error {
  constructor(message: string) {
    super(`SGW challenge invalid: ${message}`);
    this.name = 'SgwChallengeError';
  }
}

export interface SgwChallengeExpected {
  network: string;
  pubkey: string;
  nonce: string;
}

export function verifySgwChallenge(challenge: string, expected: SgwChallengeExpected): void {
  if (!challenge.startsWith(SGW_CHALLENGE_PREFIX)) {
    throw new SgwChallengeError('prefix mismatch');
  }
  let body: unknown;
  try {
    body = JSON.parse(challenge.slice(SGW_CHALLENGE_PREFIX.length));
  } catch {
    throw new SgwChallengeError('JSON parse failed');
  }
  if (!body || typeof body !== 'object') throw new SgwChallengeError('not a JSON object');
  const b = body as Record<string, string>;
  if (!b.network || !b.pubkey || !b.nonce || !b.issuedAt || !b.expiresAt) {
    throw new SgwChallengeError('missing required fields');
  }
  if (b.network.toLowerCase() !== expected.network.toLowerCase()) {
    throw new SgwChallengeError('network mismatch');
  }
  if (b.pubkey !== expected.pubkey) throw new SgwChallengeError('pubkey mismatch');
  if (b.nonce !== expected.nonce) throw new SgwChallengeError('nonce mismatch');

  const now = Date.now();
  const issuedAt = new Date(b.issuedAt).getTime();
  const expiresAt = new Date(b.expiresAt).getTime();
  if (Number.isNaN(issuedAt) || Number.isNaN(expiresAt)) {
    throw new SgwChallengeError('invalid timestamps');
  }
  if (issuedAt > now + 5 * 60 * 1000) throw new SgwChallengeError('issued too far in the future');
  if (expiresAt < now) throw new SgwChallengeError('challenge expired');
  if (expiresAt - issuedAt > 60 * 60 * 1000) throw new SgwChallengeError('validity window too long');
}

export interface ResolvedAggregatorKey {
  apiKey: string;
  source: 'env' | 'saved' | 'provisioned';
}

export interface ProvisionResult {
  apiKey: string;
  plan: string;
  created: boolean;
}

export interface ResolveAggregatorKeyOptions {
  sphere: SphereLike;
  network: string;
  dataDir: string;
  envKey?: string;
}

export async function resolveAggregatorKey(opts: ResolveAggregatorKeyOptions): Promise<ResolvedAggregatorKey> {
  const filePath = path.join(opts.dataDir, 'aggregator-key.json');

  if (opts.envKey?.trim()) {
    return { apiKey: opts.envKey.trim(), source: 'env' };
  }

  try {
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ProvisionResult>;
    if (saved.apiKey) return { apiKey: saved.apiKey, source: 'saved' };
  } catch {
    // fall through to provision
  }

  const result = await provisionAggregatorKey(opts.sphere, opts.network);
  fs.mkdirSync(opts.dataDir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ ...result, provisionedAt: new Date().toISOString() }, null, 2));
  return { apiKey: result.apiKey, source: 'provisioned' };
}

export async function provisionAggregatorKey(sphere: SphereLike, network: string): Promise<ProvisionResult> {
  const base = (NETWORKS as Record<string, { aggregatorUrl: string } | undefined>)[network]?.aggregatorUrl;
  if (!base) throw new Error(`Unknown network: ${network}`);

  const { privateKey } = sphere.deriveAddress(0);
  const pubkey = getPublicKey(privateKey);

  const challengeRes = await fetch(`${base}/auth/challenge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pubkey }),
  });
  if (!challengeRes.ok) throw new Error(`SGW /auth/challenge failed: ${challengeRes.status}`);
  const { nonce, challenge } = (await challengeRes.json()) as { nonce: string; challenge: string };

  verifySgwChallenge(challenge, { network, pubkey, nonce });
  const signature = signMessage(privateKey, challenge);

  const verifyRes = await fetch(`${base}/auth/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nonce, signature }),
  });
  if (!verifyRes.ok) {
    const body = (await verifyRes.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `SGW /auth/verify failed: ${verifyRes.status}`);
  }
  return (await verifyRes.json()) as ProvisionResult;
}
