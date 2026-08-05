// Minimal SGW challenge verifier for per-wallet aggregator key provisioning.
// Mirrors the TypeScript implementation in sphere-sdk-connect-example/bot/src/sgwChallenge.ts

export const SGW_CHALLENGE_PREFIX = 'unicity:sgw:auth:v1\n';

export class SgwChallengeError extends Error {
  constructor(message) {
    super(`SGW challenge invalid: ${message}`);
    this.name = 'SgwChallengeError';
  }
}

export function verifySgwChallenge(challenge, { network, pubkey, nonce }) {
  if (!challenge.startsWith(SGW_CHALLENGE_PREFIX)) {
    throw new SgwChallengeError('prefix mismatch');
  }

  let body;
  try {
    body = JSON.parse(challenge.slice(SGW_CHALLENGE_PREFIX.length));
  } catch {
    throw new SgwChallengeError('JSON parse failed');
  }

  if (!body.network || !body.pubkey || !body.nonce || !body.issuedAt || !body.expiresAt) {
    throw new SgwChallengeError('missing required fields');
  }
  if (body.network.toLowerCase() !== network.toLowerCase()) {
    throw new SgwChallengeError('network mismatch');
  }
  if (body.pubkey !== pubkey) {
    throw new SgwChallengeError('pubkey mismatch');
  }
  if (body.nonce !== nonce) {
    throw new SgwChallengeError('nonce mismatch');
  }

  const now = Date.now();
  const issuedAt = new Date(body.issuedAt).getTime();
  const expiresAt = new Date(body.expiresAt).getTime();

  if (Number.isNaN(issuedAt) || Number.isNaN(expiresAt)) {
    throw new SgwChallengeError('invalid timestamps');
  }
  if (issuedAt > now + 5 * 60 * 1000) {
    throw new SgwChallengeError('issued too far in the future');
  }
  if (expiresAt < now) {
    throw new SgwChallengeError('challenge expired');
  }
  if (expiresAt - issuedAt > 60 * 60 * 1000) {
    throw new SgwChallengeError('validity window too long');
  }
}
