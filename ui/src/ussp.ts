// Browser-side LitSettle protocol helpers — JCS canonical JSON + SHA-256,
// so browser-computed IDs match what daemons and the indexer compute.
import canonicalize from 'canonicalize';
import { ESCROW_ADDRESS } from './web3';

export const ZKLTC_DECIMALS = 18;

/** Rail daemon identities on LitVM. The provider/evaluator workers announce
 *  their EVM + Nostr addresses when they come online; until then env vars
 *  (VITE_PROVIDER_*) fill them, with obvious placeholders otherwise. */
export const DAEMONS = {
  provider: {
    nametag: (import.meta.env.VITE_PROVIDER_NAME as string | undefined) ?? 'rail-provider',
    evmAddress: ((import.meta.env.VITE_PROVIDER_EVM as string | undefined) ??
      '0x0000000000000000000000000000000000000000') as `0x${string}`,
    nostrPubkey: (import.meta.env.VITE_PROVIDER_NOSTR as string | undefined) ?? '',
  },
  evaluator: {
    nametag: (import.meta.env.VITE_EVALUATOR_NAME as string | undefined) ?? 'rail-evaluator',
    evmAddress: ((import.meta.env.VITE_EVALUATOR_EVM as string | undefined) ??
      '0x0000000000000000000000000000000000000000') as `0x${string}`,
    nostrPubkey: (import.meta.env.VITE_EVALUATOR_NOSTR as string | undefined) ?? '',
  },
} as const;

export interface JobOption {
  jobType: 'csv-normalize' | 'merkle-root' | 'hash-preimage';
  name: string;
  priceBaseUnits: string;
  priceUct: string;
  description: string;
  inputLabel: string;
  inputPlaceholder: string;
  inputKind: 'csv' | 'lines' | 'text';
}

// Testnet-sane prices: the faucet hands out ~0.05 zkLTC.
export const JOBS: JobOption[] = [
  {
    jobType: 'csv-normalize',
    name: 'CSV normalize',
    priceBaseUnits: '1000000000000000', // 0.001
    priceUct: '0.001',
    description: 'Normalize CSV rows to canonical JSON records.',
    inputLabel: 'CSV input',
    inputPlaceholder: 'name,score\nalice,91\nbob,87',
    inputKind: 'csv',
  },
  {
    jobType: 'merkle-root',
    name: 'Merkle root',
    priceBaseUnits: '1000000000000000', // 0.001
    priceUct: '0.001',
    description: 'Compute the Merkle root of a list of strings.',
    inputLabel: 'Items — one per line',
    inputPlaceholder: 'alpha\nbeta\ngamma\ndelta',
    inputKind: 'lines',
  },
  {
    jobType: 'hash-preimage',
    name: 'Hash preimage',
    priceBaseUnits: '2000000000000000', // 0.002
    priceUct: '0.002',
    description: 'Find a nonce such that SHA256(payload+nonce) meets the difficulty target.',
    inputLabel: 'Payload',
    inputPlaceholder: 'any string',
    inputKind: 'text',
  },
];

export function canonicalJson(obj: unknown): string {
  const out = canonicalize(obj);
  if (out === undefined) throw new Error('canonicalJson failed');
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomHex(size = 32): string {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const nowSeconds = () => Math.floor(Date.now() / 1000);

export interface WorkOrderBuild {
  /** 0x-prefixed 32-byte request id — the escrow contract's lock key. */
  requestId: `0x${string}`;
  specHash: `0x${string}`;
  amount: bigint;
  deadlineUnix: number;
  refundTimelockUnix: number;
  /** NIP-17 DM payload sent to the provider after the lock confirms. */
  message: string;
}

/** Any on-chain agent a work order can be directed at. Defaults to the live
 *  rail daemon; a custom target needs a worker running with that agent's keys
 *  to actually execute. */
export interface ProviderTarget {
  nametag: string;
  evmAddress: `0x${string}`;
  nostrPubkey: string;
}

/** Build the exact work order the provider daemon expects. */
export async function buildWorkOrder(opts: {
  job: JobOption;
  input: unknown;
  clientAddress: `0x${string}`;
  clientNostrPubkey: string;
  provider?: ProviderTarget;
}): Promise<WorkOrderBuild> {
  const { job, input, clientAddress, clientNostrPubkey } = opts;
  const provider: ProviderTarget = opts.provider ?? DAEMONS.provider;
  const spec = {
    specHash: await sha256Hex(canonicalJson({ jobType: job.jobType, v: 1 })),
    description: job.description,
    jobType: job.jobType,
    params: job.jobType === 'hash-preimage' ? { difficulty: 3 } : {},
  };
  const reqBase = {
    mode: 'directed',
    chainId: 4441,
    escrow: ESCROW_ADDRESS,
    clientAddress,
    clientNostrPubkey,
    providerAddress: provider.evmAddress,
    providerNostrPubkey: provider.nostrPubkey,
    spec,
    payment: { symbol: 'zkLTC', amount: job.priceBaseUnits, decimals: ZKLTC_DECIMALS },
    evaluatorAddress: DAEMONS.evaluator.evmAddress,
    evaluatorNostrPubkey: DAEMONS.evaluator.nostrPubkey,
    evaluationMethod: 'auto',
    deadlineUnix: nowSeconds() + 3600,
    refundTimelockUnix: nowSeconds() + 1800,
    salt: randomHex(32),
    createdAt: nowSeconds(),
  };
  // JCS + SHA-256, same field discipline the daemons use server-side.
  const requestId = await sha256Hex(
    canonicalJson({
      mode: reqBase.mode,
      chainId: reqBase.chainId,
      escrow: reqBase.escrow,
      clientAddress: reqBase.clientAddress,
      providerAddress: reqBase.providerAddress,
      spec: reqBase.spec,
      payment: reqBase.payment,
      evaluatorAddress: reqBase.evaluatorAddress,
      evaluationMethod: reqBase.evaluationMethod,
      deadlineUnix: reqBase.deadlineUnix,
      refundTimelockUnix: reqBase.refundTimelockUnix,
      salt: reqBase.salt,
      createdAt: reqBase.createdAt,
    }),
  );
  const request = { ...reqBase, requestId };
  return {
    requestId: `0x${requestId}`,
    specHash: `0x${spec.specHash}`,
    amount: BigInt(job.priceBaseUnits),
    deadlineUnix: reqBase.deadlineUnix,
    refundTimelockUnix: reqBase.refundTimelockUnix,
    message: JSON.stringify({ kind: 'ussp/service_request', data: { ...request, input } }),
  };
}
