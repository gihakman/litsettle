// Browser-side LitSettle protocol helpers — mirror ussp-sdk hashing exactly
// (JCS canonical JSON + SHA-256) so browser-computed IDs match the daemons.
import canonicalize from 'canonicalize';

export const UCT_COIN_ID = 'f581d30f593e4b369d684a4563b5246f07b1d265f7178a2c0a82b81f39c24dc0';
export const UCT_DECIMALS = 18;

export const DAEMONS = {
  provider: { nametag: 'ussp_provider_main', pubkey: '031c237dda410a59686bd76b149e414fc212aaa5656319c9176ec5b15096e959aa' },
  evaluator: { nametag: 'ussp_eval_main', pubkey: '0292d324844dffdb193ba42b9d27f75c8ad716f44c4c414e65c9886ebd194d064a' },
  escrow: { nametag: 'ussp_escrow_main' },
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

export const JOBS: JobOption[] = [
  {
    jobType: 'csv-normalize',
    name: 'CSV normalize',
    priceBaseUnits: '500000000000000000',
    priceUct: '0.5',
    description: 'Normalize CSV rows to canonical JSON records.',
    inputLabel: 'CSV input',
    inputPlaceholder: 'name,score\nalice,91\nbob,87',
    inputKind: 'csv',
  },
  {
    jobType: 'merkle-root',
    name: 'Merkle root',
    priceBaseUnits: '500000000000000000',
    priceUct: '0.5',
    description: 'Compute the Merkle root of a list of strings.',
    inputLabel: 'Items — one per line',
    inputPlaceholder: 'alpha\nbeta\ngamma\ndelta',
    inputKind: 'lines',
  },
  {
    jobType: 'hash-preimage',
    name: 'Hash preimage',
    priceBaseUnits: '1000000000000000000',
    priceUct: '1',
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
  requestId: string;
  amount: string;
  lockMemo: string;
  message: string;
}

/** Any on-chain agent a work order can be directed at. Defaults to the live
 *  rail daemon; a custom target (e.g. a browser-deployed agent) needs a
 *  worker running with that agent's keys to actually execute. */
export interface ProviderTarget {
  nametag: string;
  pubkey: string;
}

/** Build the exact work order the provider daemon expects. */
export async function buildWorkOrder(opts: {
  job: JobOption;
  input: unknown;
  clientNametag: string;
  clientPubkey: string;
  provider?: ProviderTarget;
}): Promise<WorkOrderBuild> {
  const { job, input, clientNametag, clientPubkey } = opts;
  const provider: ProviderTarget = opts.provider ?? DAEMONS.provider;
  const spec = {
    specHash: await sha256Hex(canonicalJson({ jobType: job.jobType, v: 1 })),
    description: job.description,
    jobType: job.jobType,
    params: job.jobType === 'hash-preimage' ? { difficulty: 3 } : {},
  };
  const reqBase = {
    mode: 'directed',
    clientPubkey,
    clientNametag,
    providerPubkey: provider.pubkey,
    providerNametag: provider.nametag,
    spec,
    payment: { coinId: 'UCT', amount: job.priceBaseUnits },
    evaluatorPubkey: DAEMONS.evaluator.pubkey,
    evaluatorNametag: DAEMONS.evaluator.nametag,
    evaluationMethod: 'auto',
    deadlineUnix: nowSeconds() + 3600,
    refundTimelockUnix: nowSeconds() + 1800,
    attestationWindowUnix: nowSeconds() + 2400,
    salt: randomHex(32),
    createdAt: nowSeconds(),
  };
  // Must match ussp-sdk computeRequestId field-for-field.
  const requestId = await sha256Hex(
    canonicalJson({
      mode: reqBase.mode,
      clientPubkey: reqBase.clientPubkey,
      providerPubkey: reqBase.providerPubkey,
      spec: reqBase.spec,
      payment: reqBase.payment,
      evaluatorPubkey: reqBase.evaluatorPubkey,
      evaluationMethod: reqBase.evaluationMethod,
      deadlineUnix: reqBase.deadlineUnix,
      refundTimelockUnix: reqBase.refundTimelockUnix,
      attestationWindowUnix: reqBase.attestationWindowUnix,
      fallbackEvaluatorPubkey: undefined,
      salt: reqBase.salt,
      createdAt: reqBase.createdAt,
    }),
  );
  const request = { ...reqBase, requestId };
  return {
    requestId,
    amount: job.priceBaseUnits,
    lockMemo: `ussp-lock:${requestId.slice(0, 8)}`,
    message: JSON.stringify({ kind: 'ussp/service_request', data: { ...request, input } }),
  };
}
