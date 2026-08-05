import fs from 'fs';
import path from 'path';
import { getPublicKey, signMessage, NETWORKS } from '@unicitylabs/sphere-sdk';
import { verifySgwChallenge } from './sgw.js';

/**
 * Resolve the per-wallet aggregator (SGW) API key.
 * Fallback chain: env override → saved file → provision fresh key via challenge/sign/verify.
 * This is the same flow the official bot example uses, and avoids the shared
 * public testnet2 key's global rate limit.
 */
export async function resolveAggregatorKey(sphere, { network, dataDir, envKey }) {
  const file = path.join(dataDir, 'aggregator-key.json');

  if (envKey?.trim()) {
    return { apiKey: envKey.trim(), source: 'env' };
  }

  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.apiKey) {
      return { apiKey: saved.apiKey, source: 'saved' };
    }
  } catch {
    // missing or corrupt — fall through to provision
  }

  const result = await provisionAggregatorKey(sphere, network);

  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ ...result, provisionedAt: new Date().toISOString() }, null, 2),
  );

  return { apiKey: result.apiKey, source: 'provisioned' };
}

export async function provisionAggregatorKey(sphere, network) {
  const base = NETWORKS[network]?.aggregatorUrl;
  if (!base) throw new Error(`Unknown network: ${network}`);

  const { privateKey } = sphere.deriveAddress(0); // stable wallet identity
  const pubkey = getPublicKey(privateKey);

  const challengeRes = await fetch(`${base}/auth/challenge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pubkey }),
  });
  if (!challengeRes.ok) {
    throw new Error(`SGW /auth/challenge failed: ${challengeRes.status}`);
  }
  const { nonce, challenge } = await challengeRes.json();

  verifySgwChallenge(challenge, { network, pubkey, nonce });
  const signature = signMessage(privateKey, challenge);

  const verifyRes = await fetch(`${base}/auth/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nonce, signature }),
  });
  if (!verifyRes.ok) {
    const body = await verifyRes.json().catch(() => null);
    throw new Error(body?.error ?? `SGW /auth/verify failed: ${verifyRes.status}`);
  }
  return await verifyRes.json();
}
