// LitSettle evaluator daemon (LitVM).
//
// Listens for ussp/service_submission DMs from providers, re-executes the
// job independently, and — this is the whole point of the port — SIGNS the
// EIP-191 attestation the escrow contract demands and submits settle() (or
// dishonor()) on-chain itself. On Unicity a trusted escrow daemon did this;
// here the contract enforces the rule and the evaluator is just a signer.
//
// Run:  LITVM_EVALUATOR_KEY=0x... npm run daemon:litvm-evaluator
import {
  ESCROW_ABI, ESCROW_ADDRESS, LOCK_STATE, NOSTR_RELAYS, OUTCOME_DISHONOR, OUTCOME_OK,
  ZERO32, asBytes32, log, nostrKeyFromEvm, readLock,
  sendDm, signAttestation, subscribeDms, walletFor,
} from './common.js';
import { createDefaultJobRegistry } from '../../litsettle-sdk/src/jobs.js';
import { sha256, canonicalJson } from '../../litsettle-sdk/src/utils.js';
import type { Hex } from 'viem';

const TAG = 'evaluator';

const registry = createDefaultJobRegistry();
const { account, wallet } = walletFor('LITVM_EVALUATOR_KEY');
const nostr = nostrKeyFromEvm(process.env.LITVM_EVALUATOR_KEY!);
const seen = new Set<string>();

async function handleSubmission(dm: { payload: any; from: string; wrapId: string }) {
  const { payload } = dm;
  if (payload?.kind !== 'ussp/service_submission') return;
  const { request: req, input, receipt } = payload.data ?? {};
  const requestId = req?.requestId as string | undefined;
  if (!requestId || seen.has(requestId)) return;
  seen.add(requestId);

  log(TAG, `submission for ${requestId.slice(0, 12)}… — re-executing`);

  try {
    // ── lock must still be open and must name ME as evaluator ─────────
    const lock = await readLock(asBytes32(requestId));
    if (lock.state !== LOCK_STATE.Locked) throw new Error(`lock not active (state ${lock.state})`);
    if (lock.evaluator.toLowerCase() !== account.address.toLowerCase())
      throw new Error('lock designates a different evaluator');

    const provider = lock.provider;
    const specHash = asBytes32(req.spec.specHash);
    if (lock.specHash !== specHash) throw new Error('lock specHash mismatch');

    // ── re-execution, not trust ───────────────────────────────────────
    const expectedSpec = sha256(canonicalJson({ jobType: req.spec.jobType, v: 1 }));
    let ok = req.spec.specHash === expectedSpec;
    if (ok) {
      try {
        ok = await registry.verify(req.spec, receipt, input);
      } catch {
        ok = false;
      }
    }

    if (ok) {
      const stepsRoot = asBytes32(receipt.stepsMerkleRoot);
      const outputHash = asBytes32(receipt.outputHash);
      const sig = await signAttestation({
        account,
        requestId: asBytes32(requestId), provider, outcome: OUTCOME_OK,
        specHash, h1: stepsRoot, h2: outputHash,
      });
      const hash = await wallet.writeContract({
        address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: 'settle',
        args: [asBytes32(requestId), provider, stepsRoot, outputHash, sig],
      });
      log(TAG, `settled on-chain: ${hash}`);
      await notify(req, 'settled', hash);
    } else {
      const reasonHash = asBytes32(sha256(canonicalJson({ reason: 're-execution mismatch', requestId })));
      const sig = await signAttestation({
        account,
        requestId: asBytes32(requestId), provider, outcome: OUTCOME_DISHONOR,
        specHash, h1: reasonHash, h2: ZERO32,
      });
      const hash = await wallet.writeContract({
        address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: 'dishonor',
        args: [asBytes32(requestId), provider, reasonHash, sig],
      });
      log(TAG, `dishonored on-chain: ${hash}`);
      await notify(req, 'dishonored', hash);
    }
  } catch (e: any) {
    log(TAG, `submission ${requestId.slice(0, 12)}… failed: ${e?.shortMessage ?? e?.message ?? e}`);
  }
}

/** Tell the client (and provider, via its submission path) what happened. */
async function notify(req: any, outcome: string, txHash: Hex) {
  if (req?.clientNostrPubkey) {
    try {
      await sendDm(nostr.privkey, req.clientNostrPubkey, {
        kind: 'ussp/attestation',
        data: { requestId: req.requestId, outcome, txHash },
      });
    } catch (e) {
      log(TAG, 'client notify failed:', (e as Error).message);
    }
  }
}

log(TAG, `address ${account.address}`);
log(TAG, `nostr    ${nostr.pubkey}`);
log(TAG, `relays   ${NOSTR_RELAYS.join(' ')}`);
log(TAG, 'listening for submissions…');
subscribeDms(nostr.pubkey, nostr.privkey, (dm) => void handleSubmission(dm));
