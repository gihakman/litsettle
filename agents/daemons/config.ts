// Shared configuration for the always-on USSP+ production daemons.
// Fixed identities, fixed prices — users hire these daemons from the dApp.

export const PROD = {
  rootDir: './agent-wallets/prod',
  providerNametag: 'ussp_provider_main',
  evaluatorNametag: 'ussp_eval_main',
  escrowNametag: 'ussp_escrow_main',
  indexerNametag: process.env.INDEXER_NAMETAG ?? 'ussp_indexer_shared',

  /** Price per job type in UCT base units (18 decimals). */
  prices: {
    'csv-normalize': '500000000000000000', // 0.5 UCT
    'merkle-root': '500000000000000000', // 0.5 UCT
    'hash-preimage': '1000000000000000000', // 1 UCT
  } as Record<string, string>,

  specDescriptions: {
    'csv-normalize': 'Normalize CSV rows to canonical JSON records',
    'merkle-root': 'Compute the Merkle root of a list of strings',
    'hash-preimage': 'Find a nonce such that SHA256(payload+nonce) meets the difficulty target',
  } as Record<string, string>,

  /** Grace period once (part of) a lock is seen: how long to wait for full
   *  funding before refunding the partial amount and expiring the request. */
  lockGraceSeconds: 7200,
  /** How long to wait for a lock that never delivered (wallet-api delivery can
   *  take hours). Expiry after this carries no funds; a late-arriving lock is
   *  auto-refunded to the client instead. */
  noLockTtlSeconds: 86_400,
  /** Escrow sweep cadence. */
  sweepIntervalMs: 20_000,

  /** Pinned escrow chain pubkey (ussp_escrow_main). The provider ONLY executes
   *  work against a lock_confirmed message whose signature verifies against
   *  this key — hardcoded here (not env) so it cannot drift (2026-08-03 lesson:
   *  the EVALUATOR_PUBKEY sed edit was lost once). */
  escrowPubkey: '036ab477620140e0b879a4e624e3fe9ac4400768af1fef177f8edf9d7b0f1634f6',

  /** How often the provider re-queries the escrow about still-unconfirmed
   *  locks (heals missed DMs and provider restarts). */
  lockQueryIntervalMs: 300_000,
} as const;

/** Body of the escrow → provider lock confirmation (B1 anti-griefing relay).
 *  req8 is the requestId prefix carried in the lock memo `ussp-lock:<req8>` —
 *  the escrow learns the full requestId only when an attestation arrives, so
 *  both sides match on the prefix (same rule as escrow's own lock matching). */
export type LockConfirmation = {
  req8: string;
  /** Cumulative base units recorded for memo `ussp-lock:<req8>`. */
  totalLocked: string;
  confirmedAt: number;
};

export type LockConfirmationMsg = LockConfirmation & {
  escrowPubkey: string;
  /** signMessage over canonicalJson(LockConfirmation). */
  signature: string;
};

export type DaemonWorkOrderExtras = {
  /** Job input carried with the request (CSV text, string array, payload). */
  input: unknown;
};
