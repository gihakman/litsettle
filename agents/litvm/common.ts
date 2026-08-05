// Shared plumbing for the LitVM rail daemons: env config, chain clients,
// Nostr transport, contract ABI, attestation signing.
//
// Replaces the Sphere wallet + wallet-api mailbox the Unicity daemons used.
// Each daemon has ONE secret: an EVM private key in the environment. Its
// Nostr identity is domain-separated from that key (no second secret).
import { createHash } from 'crypto';
import {
  createPublicClient, createWalletClient, http,
  encodeAbiParameters, keccak256,
  type Address, type Hex,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { getPublicKey, nip17, SimplePool, type Event } from 'nostr-tools';

/* ── chain ─────────────────────────────────────────────────────────── */

export const CHAIN_ID = 4441;
export const RPC_URL = process.env.LITVM_RPC ?? 'https://liteforge.rpc.caldera.xyz/http';
export const ESCROW_ADDRESS = (process.env.ESCROW_ADDRESS ??
  '0x56a8bc33e7287c7891be0576a247fc4a2bfd7a45') as Address;

export const liteforge = {
  id: CHAIN_ID,
  name: 'LitVM LiteForge',
  nativeCurrency: { name: 'zkLTC', symbol: 'zkLTC', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
} as const;

export const publicClient = createPublicClient({ chain: liteforge, transport: http() });

export function walletFor(keyEnv: string) {
  const raw = process.env[keyEnv];
  if (!raw) throw new Error(`${keyEnv} not set — the daemon's EVM private key (env only, never in files)`);
  const account = privateKeyToAccount(raw as Hex);
  const wallet = createWalletClient({ account, chain: liteforge, transport: http() });
  return { account, wallet };
}

/* ── nostr ─────────────────────────────────────────────────────────── */

export const NOSTR_RELAYS = (process.env.NOSTR_RELAYS ?? 'wss://relay.damus.io,wss://nos.lol,wss://relay.nostr.band')
  .split(',').map((s) => s.trim()).filter(Boolean);

/** Domain-separated Nostr key: sha256("litsettle nostr identity v1:" + evmKey).
 *  Deterministic per daemon, never equals the EVM key itself. */
export function nostrKeyFromEvm(evmPrivKeyHex: string): { privkey: Uint8Array; pubkey: string } {
  const privkey = createHash('sha256').update(`litsettle nostr identity v1:${evmPrivKeyHex}`).digest();
  return { privkey: new Uint8Array(privkey), pubkey: getPublicKey(new Uint8Array(privkey)) };
}

export const pool = new SimplePool();

/** Gift-wrap (NIP-17) a protocol message to a recipient pubkey. */
export async function sendDm(privkey: Uint8Array, toPubkey: string, payload: unknown): Promise<void> {
  const wrap = nip17.wrapEvent(privkey, { publicKey: toPubkey }, JSON.stringify(payload));
  await Promise.any(pool.publish(NOSTR_RELAYS, wrap));
}

export interface DmMessage {
  /** Parsed JSON payload (has .kind), or null if not protocol JSON. */
  payload: any;
  /** Sender's Nostr pubkey (the rumor author). */
  from: string;
  createdAt: number;
  /** Gift-wrap event id — for dedupe. */
  wrapId: string;
}

/** Subscribe to gift-wrapped DMs addressed to `pubkey`. Returns a closer. */
export function subscribeDms(pubkey: string, privkey: Uint8Array, onDm: (dm: DmMessage) => void): () => void {
  const sub = pool.subscribeMany(NOSTR_RELAYS, { kinds: [1059], '#p': [pubkey] }, {
    onevent(ev: Event) {
      try {
        const rumor = nip17.unwrapEvent(ev, privkey);
        let payload: any = null;
        try { payload = JSON.parse(rumor.content); } catch { /* not JSON */ }
        onDm({ payload, from: rumor.pubkey, createdAt: rumor.created_at, wrapId: ev.id });
      } catch { /* undecryptable / not for us */ }
    },
  });
  return () => sub.close();
}

/* ── escrow contract ───────────────────────────────────────────────── */

export const ESCROW_ABI = [
  {
    type: 'function', name: 'lock', stateMutability: 'payable',
    inputs: [
      { name: 'requestId', type: 'bytes32' }, { name: 'provider', type: 'address' },
      { name: 'evaluator', type: 'address' }, { name: 'fallbackEvaluator', type: 'address' },
      { name: 'specHash', type: 'bytes32' }, { name: 'deadlineUnix', type: 'uint64' },
      { name: 'refundTimelockUnix', type: 'uint64' },
    ],
    outputs: [],
  },
  {
    type: 'function', name: 'settle', stateMutability: 'nonpayable',
    inputs: [
      { name: 'requestId', type: 'bytes32' }, { name: 'provider', type: 'address' },
      { name: 'stepsRoot', type: 'bytes32' }, { name: 'outputHash', type: 'bytes32' },
      { name: 'attestationSig', type: 'bytes' },
    ],
    outputs: [],
  },
  {
    type: 'function', name: 'dishonor', stateMutability: 'nonpayable',
    inputs: [
      { name: 'requestId', type: 'bytes32' }, { name: 'provider', type: 'address' },
      { name: 'reasonHash', type: 'bytes32' }, { name: 'attestationSig', type: 'bytes' },
    ],
    outputs: [],
  },
  {
    type: 'function', name: 'refund', stateMutability: 'nonpayable',
    inputs: [{ name: 'requestId', type: 'bytes32' }], outputs: [],
  },
  {
    type: 'function', name: 'getLock', stateMutability: 'view',
    inputs: [{ name: 'requestId', type: 'bytes32' }],
    outputs: [{
      type: 'tuple',
      components: [
        { name: 'client', type: 'address' }, { name: 'provider', type: 'address' },
        { name: 'evaluator', type: 'address' }, { name: 'fallbackEvaluator', type: 'address' },
        { name: 'amount', type: 'uint256' }, { name: 'deadlineUnix', type: 'uint64' },
        { name: 'refundTimelockUnix', type: 'uint64' }, { name: 'specHash', type: 'bytes32' },
        { name: 'state', type: 'uint8' },
      ],
    }],
  },
] as const;

export const LOCK_STATE = { None: 0, Locked: 1, Settled: 2, Refunded: 3, Dishonored: 4 } as const;

export async function readLock(requestId: Hex) {
  return publicClient.readContract({
    address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: 'getLock', args: [requestId],
  });
}

/* ── attestations ──────────────────────────────────────────────────── */

export const OUTCOME_OK = 1;
export const OUTCOME_DISHONOR = 2;

/** EIP-191 personal-sign over the contract's exact attestation digest:
 *  keccak256(abi.encode(chainid, escrow, requestId, provider, outcome, specHash, h1, h2)).
 *  Signed LOCALLY by the account object (raw-RPC nodes have no personal_sign). */
export async function signAttestation(opts: {
  account: PrivateKeyAccount;
  requestId: Hex;
  provider: Address;
  outcome: number;
  specHash: Hex;
  h1: Hex; // stepsRoot (ok) or reasonHash (dishonor)
  h2: Hex; // outputHash (ok) or 0x0 (dishonor)
}): Promise<Hex> {
  const inner = keccak256(
    encodeAbiParameters(
      [
        { type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }, { type: 'address' },
        { type: 'uint8' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' },
      ],
      [
        BigInt(CHAIN_ID), ESCROW_ADDRESS, opts.requestId, opts.provider,
        opts.outcome, opts.specHash, opts.h1, opts.h2,
      ],
    ),
  );
  // local personal_sign of the raw 32-byte digest — matches the contract's
  // "\x19Ethereum Signed Message:\n32" wrapper exactly.
  return opts.account.signMessage({ message: { raw: inner } });
}

export const asBytes32 = (hex: string): Hex => (hex.startsWith('0x') ? hex : `0x${hex}`) as Hex;
export const ZERO32 = ('0x' + '0'.repeat(64)) as Hex;

export function log(tag: string, ...args: unknown[]) {
  console.log(`[${new Date().toISOString()}] [${tag}]`, ...args);
}
