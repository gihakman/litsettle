// LitSettle provider daemon (LitVM).
//
// Listens on Nostr for gift-wrapped ussp/service_request DMs, validates the
// order against the ON-CHAIN escrow lock (the contract is the anti-griefing
// source of truth — the old B1 signed-relay dance is gone), executes the
// deterministic job, and DMs the receipt to the evaluator + the output to
// the client.
//
// Run:  LITVM_PROVIDER_KEY=0x... npm run daemon:litvm-provider
import {
  ESCROW_ADDRESS, LOCK_STATE, NOSTR_RELAYS, asBytes32, log,
  nostrKeyFromEvm, readLock, sendDm, subscribeDms, walletFor,
} from './common.js';
import { createDefaultJobRegistry } from '../../litsettle-sdk/src/jobs.js';
import { sha256, canonicalJson } from '../../litsettle-sdk/src/utils.js';

const TAG = 'provider';

/** Rail prices in zkLTC base units — must match the dApp's JOBS table. */
const PRICES: Record<string, string> = {
  'csv-normalize': '1000000000000000', // 0.001
  'merkle-root': '1000000000000000',   // 0.001
  'hash-preimage': '2000000000000000', // 0.002
};

const registry = createDefaultJobRegistry();
const { account } = walletFor('LITVM_PROVIDER_KEY');
const nostr = nostrKeyFromEvm(process.env.LITVM_PROVIDER_KEY!);
const seen = new Set<string>();

/** The rail evaluator's EVM address must be announced so locks can be checked. */
const EVALUATOR_ADDRESS = (process.env.LITVM_EVALUATOR_ADDRESS ?? '').toLowerCase();
/** The rail evaluator's Nostr pubkey — where receipts go for re-execution. */
const EVALUATOR_NOSTR = process.env.LITVM_EVALUATOR_NOSTR ?? '';

async function handleRequest(dm: { payload: any; from: string; wrapId: string }) {
  const { payload } = dm;
  if (payload?.kind !== 'ussp/service_request') return;
  const req = payload.data;
  const requestId = req?.requestId as string | undefined;
  if (!requestId || seen.has(requestId)) return;
  seen.add(requestId);

  log(TAG, `service_request ${requestId.slice(0, 12)}… from nostr:${dm.from.slice(0, 8)}…`);

  try {
    // ── validate the order ────────────────────────────────────────────
    if (req.chainId !== 4441) throw new Error(`wrong chainId ${req.chainId}`);
    if ((req.escrow ?? '').toLowerCase() !== ESCROW_ADDRESS.toLowerCase()) throw new Error('wrong escrow contract');
    if ((req.providerAddress ?? '').toLowerCase() !== account.address.toLowerCase())
      throw new Error(`not addressed to me (${req.providerAddress})`);
    const price = PRICES[req.spec?.jobType ?? ''];
    if (!price) throw new Error(`unknown jobType ${req.spec?.jobType}`);
    if (req.payment?.amount !== price) throw new Error(`price mismatch: got ${req.payment?.amount}, want ${price}`);
    const expectedSpec = sha256(canonicalJson({ jobType: req.spec.jobType, v: 1 }));
    if (req.spec.specHash !== expectedSpec) throw new Error('spec hash mismatch');

    // ── the contract is the anti-griefing check ───────────────────────
    const lock = await readLock(asBytes32(requestId));
    if (lock.state !== LOCK_STATE.Locked) throw new Error(`lock not active on-chain (state ${lock.state})`);
    if (lock.amount < BigInt(price)) throw new Error(`underfunded lock: ${lock.amount}`);
    if (lock.provider.toLowerCase() !== account.address.toLowerCase()) throw new Error('lock provider is not me');
    if (EVALUATOR_ADDRESS && lock.evaluator.toLowerCase() !== EVALUATOR_ADDRESS)
      throw new Error('lock evaluator is not the rail evaluator');
    if (lock.specHash !== asBytes32(req.spec.specHash)) throw new Error('lock specHash mismatch');

    log(TAG, `lock verified on-chain (${lock.amount} base units) — executing ${req.spec.jobType}`);

    // ── execute ───────────────────────────────────────────────────────
    const { receipt, output } = await registry.runWithOutput(req.spec, req.input);
    log(TAG, `executed — output hash ${receipt.outputHash.slice(0, 12)}…`);

    // ── receipt → evaluator (re-execution), output → client ──────────
    if (EVALUATOR_NOSTR) {
      await sendDm(nostr.privkey, EVALUATOR_NOSTR, {
        kind: 'ussp/service_submission',
        data: { request: req, input: req.input, receipt },
      });
      log(TAG, 'submission sent to evaluator');
    } else {
      log(TAG, 'WARN: LITVM_EVALUATOR_NOSTR unset — receipt goes nowhere');
    }
    if (req.clientNostrPubkey) {
      await sendDm(nostr.privkey, req.clientNostrPubkey, {
        kind: 'ussp/job_output',
        data: { requestId, output },
      });
      log(TAG, 'output sent to client');
    }
  } catch (e: any) {
    log(TAG, `rejected ${requestId.slice(0, 12)}…: ${e?.message ?? e}`);
  }
}

log(TAG, `address ${account.address}`);
log(TAG, `nostr    ${nostr.pubkey}`);
log(TAG, `relays   ${NOSTR_RELAYS.join(' ')}`);
log(TAG, 'listening for work orders…');
subscribeDms(nostr.pubkey, nostr.privkey, (dm) => void handleRequest(dm));
