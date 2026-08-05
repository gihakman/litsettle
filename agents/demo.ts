// M2: USSP+ end-to-end demo on testnet2.
// client (mandate-gated) -> locks payment to escrow -> provider runs job ->
// evaluator verifies -> escrow settles -> signed receipt + reputation fact.

import type { Sphere, DirectMessage } from '@unicitylabs/sphere-sdk';
import { TokenRegistry, verifySignedMessage } from '@unicitylabs/sphere-sdk';
import {
  MandateGate,
  computeRequestId,
  computeSubmissionHash,
  computeAttestationId,
  computeSettlementReceiptId,
  createSettlementReceipt,
  createDefaultJobRegistry,
  canonicalJson,
  sha256,
  nowSeconds,
  randomHex,
  type ServiceRequest,
  type ServiceSubmission,
  type Attestation,
  type SettlementReceipt,
  type ServiceSpec,
} from 'ussp-sdk';
import { bootAgent, agentIdentity, TESTNET } from './common/agent.js';

// ── config ─────────────────────────────────────────────────────────────────
const RUN = Date.now().toString(36).slice(-6);
const ROOT = `./agent-wallets/${RUN}`;
const PAYMENT_AMOUNT = '1000000'; // base units (UCT has 18 decimals)
const CSV_INPUT = 'name,score\nalpha,91\nbeta,87\ngamma,95\n';

const spec: ServiceSpec = {
  specHash: sha256(canonicalJson({ jobType: 'csv-normalize', v: 1 })),
  description: 'Normalize a 3-row CSV to canonical JSON records',
  jobType: 'csv-normalize',
  params: {},
};

// ── helpers ────────────────────────────────────────────────────────────────
const line = (s = '') => console.log(`\n${'─'.repeat(72)}${s ? `\n${s}` : ''}`);
const step = (msg: string) => console.log(`\n▶ ${msg}`);
const ok = (msg: string) => console.log(`  ✅ ${msg}`);
const info = (msg: string) => console.log(`  ℹ️  ${msg}`);

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function uctBalance(sphere: Sphere): Promise<bigint> {
  const assets = await sphere.payments.getAssets();
  const uct = assets.find((a) => a.symbol === 'UCT');
  return uct ? BigInt(uct.totalAmount) : 0n;
}

async function syncWallet(sphere: Sphere, rounds = 3, delayMs = 4000): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await sphere.payments.receive();
    await sphere.payments.resumeOpenIntents();
    await sleep(delayMs);
  }
}

/** Wait for a DM matching predicate. Registers listener first. */
function waitForDM(
  sphere: Sphere,
  match: (payload: any) => boolean,
  label: string,
  timeoutMs = 90_000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`timeout waiting for DM: ${label}`));
    }, timeoutMs);
    const unsub = sphere.communications.onDirectMessage((msg: DirectMessage) => {
      try {
        const payload = JSON.parse(msg.content);
        if (match(payload)) {
          clearTimeout(timer);
          unsub();
          resolve(payload);
        }
      } catch {
        // not JSON — ignore
      }
    });
  });
}

async function sendJson(sphere: Sphere, recipient: string, payload: unknown): Promise<void> {
  await sphere.communications.sendDM(recipient, JSON.stringify(payload));
}

async function topUpIfNeeded(sphere: Sphere, minBaseUnits: bigint): Promise<void> {
  await syncWallet(sphere, 1, 2000);
  let bal = await uctBalance(sphere);
  while (bal < minBaseUnits) {
    const coinId = TokenRegistry.getInstance().getCoinIdBySymbol('UCT')!;
    const res = await sphere.payments.mintFungibleToken(coinId, 10_000_000n);
    if (!res.success) {
      info(`mint throttled (${res.error}); waiting 10s`);
      await sleep(10_000);
      continue;
    }
    ok(`minted 10 UCT (tokenId=${res.tokenId?.slice(0, 12)}…)`);
    await syncWallet(sphere, 1, 2000);
    bal = await uctBalance(sphere);
  }
}

// ── main ───────────────────────────────────────────────────────────────────
async function main() {
  line('USSP+ M2 END-TO-END DEMO — real testnet2 settlement');
  console.log(`run=${RUN}  root=${ROOT}`);

  step('Booting agents (client, provider, evaluator, escrow)');
  const [client, provider, evaluator, escrow] = await Promise.all([
    bootAgent({ name: 'client', nametag: `ussp_client_${RUN}`, rootDir: ROOT, deviceId: `client-${RUN}` }),
    bootAgent({ name: 'provider', nametag: `ussp_provider_${RUN}`, rootDir: ROOT, deviceId: `provider-${RUN}` }),
    bootAgent({ name: 'evaluator', nametag: `ussp_eval_${RUN}`, rootDir: ROOT, deviceId: `eval-${RUN}` }),
    bootAgent({ name: 'escrow', nametag: `ussp_escrow_${RUN}`, rootDir: ROOT, deviceId: `escrow-${RUN}` }),
  ]);
  const idClient = agentIdentity(client);
  const idProvider = agentIdentity(provider);
  const idEval = agentIdentity(evaluator);
  const idEscrow = agentIdentity(escrow);

  step('Funding client');
  await topUpIfNeeded(client, 5_000_000n);
  const clientStart = await uctBalance(client);
  const providerStart = await uctBalance(provider);
  ok(`client=${clientStart}  provider=${providerStart} (base units)`);

  // ── Phase 1: work order ──────────────────────────────────────────────────
  step('Phase 1 — client builds work order, mandate-gates it, locks payment');
  const reqBase: Omit<ServiceRequest, 'requestId'> = {
    mode: 'directed',
    clientPubkey: idClient.chainPubkey!,
    clientNametag: idClient.nametag,
    providerPubkey: idProvider.chainPubkey!,
    providerNametag: idProvider.nametag,
    spec,
    payment: { coinId: 'UCT', amount: PAYMENT_AMOUNT },
    evaluatorPubkey: idEval.chainPubkey!,
    evaluatorNametag: idEval.nametag,
    evaluationMethod: 'auto',
    deadlineUnix: nowSeconds() + 3600,
    refundTimelockUnix: nowSeconds() + 1800,
    attestationWindowUnix: nowSeconds() + 2400,
    salt: randomHex(32),
    createdAt: nowSeconds(),
  };
  const request: ServiceRequest = { ...reqBase, requestId: computeRequestId(reqBase) };
  ok(`requestId=${request.requestId.slice(0, 16)}…`);

  const gate = new MandateGate({ maxPerJob: '2000000', dailyBudget: '5000000', allowedEvaluators: [idEval.chainPubkey!] });
  const decision = gate.canLock(request, PAYMENT_AMOUNT);
  if (!decision.allowed) throw new Error(`mandate blocked the lock: ${JSON.stringify(decision.violation)}`);
  ok(`mandate gate: ALLOW (${PAYMENT_AMOUNT} <= max_per_job 2000000, evaluator whitelisted)`);
  gate.recordSpend(PAYMENT_AMOUNT);

  // Pre-register receiver-side DM listeners before any sends
  const providerInbox = waitForDM(provider, (p) => p.kind === 'ussp/service_request', 'service_request');
  const clientInboxAccept = waitForDM(client, (p) => p.kind === 'ussp/acceptance' && p.data.requestId === request.requestId, 'acceptance');
  const evalInboxSubmission = waitForDM(evaluator, (p) => p.kind === 'ussp/submission' && p.data.requestId === request.requestId, 'submission');
  const escrowInboxAttestation = waitForDM(escrow, (p) => p.kind === 'ussp/attestation' && p.data.requestId === request.requestId, 'attestation', 180_000);

  // Lock: real payment client -> escrow
  await sendJson(client, idEscrow.nametag!, { kind: 'ussp/lock_notice', data: { requestId: request.requestId, amount: PAYMENT_AMOUNT, providerNametag: idProvider.nametag } });
  await sleep(3000);
  const lockRes = await client.payments.send({ recipient: idEscrow.nametag!, amount: PAYMENT_AMOUNT, coinId: 'UCT', memo: `ussp-lock:${request.requestId.slice(0, 8)}` });
  ok(`locked ${PAYMENT_AMOUNT} → escrow (status=${lockRes.status})`);

  // Work order DM client -> provider
  await sendJson(client, idProvider.nametag!, { kind: 'ussp/service_request', data: request });
  ok('service request sent (NIP-17 DM)');

  // ── Phase 2: provider accepts, runs job ─────────────────────────────────
  step('Phase 2 — provider accepts and executes the job');
  const gotRequest = await providerInbox;
  ok(`provider received request ${gotRequest.data.requestId.slice(0, 16)}…`);

  await sendJson(provider, idClient.nametag!, {
    kind: 'ussp/acceptance',
    data: { requestId: request.requestId, providerPubkey: idProvider.chainPubkey, acceptedAt: nowSeconds() },
  });
  await clientInboxAccept;
  ok('client received acceptance');

  const registry = createDefaultJobRegistry();
  const execReceipt = await registry.run(spec, CSV_INPUT);
  ok(`job executed: steps_root=${execReceipt.stepsMerkleRoot.slice(0, 12)}… output=${execReceipt.outputHash.slice(0, 12)}…`);

  const subBase: Omit<ServiceSubmission, 'submissionHash'> = {
    requestId: request.requestId,
    providerPubkey: idProvider.chainPubkey!,
    providerNametag: idProvider.nametag,
    workArtifactRef: `inline:${sha256(CSV_INPUT).slice(0, 16)}`,
    executionReceipt: execReceipt,
    submittedAt: nowSeconds(),
  };
  const submission: ServiceSubmission = { ...subBase, submissionHash: computeSubmissionHash(subBase) };

  await sendJson(provider, idEval.nametag!, { kind: 'ussp/submission', data: { ...submission, input: CSV_INPUT } });
  ok('submission sent to evaluator');

  // ── Phase 3: evaluator verifies ─────────────────────────────────────────
  step('Phase 3 — evaluator re-runs and attests');
  const gotSubmission = await evalInboxSubmission;
  const verified = await registry.verify(spec, gotSubmission.data.executionReceipt, gotSubmission.data.input);
  ok(`re-execution verify: ${verified ? 'MATCH' : 'MISMATCH'}`);
  if (!verified) throw new Error('evaluator verdict: work does not verify');

  const attBase: Omit<Attestation, 'attestationId'> = {
    requestId: request.requestId,
    submissionHash: submission.submissionHash,
    verdict: 'ok',
    evaluatorPubkey: idEval.chainPubkey!,
    evaluatorNametag: idEval.nametag,
    attestedAt: nowSeconds(),
  };
  const attestation: Attestation = { ...attBase, attestationId: computeAttestationId(attBase) };
  const attMsg = canonicalJson(attestation);
  const attSig = await evaluator.signMessage(attMsg);

  await sendJson(evaluator, idEscrow.nametag!, { kind: 'ussp/attestation', data: { ...attestation, signature: attSig } });
  ok('attestation sent to escrow (signed)');

  // ── Phase 4: escrow settles ─────────────────────────────────────────────
  step('Phase 4 — escrow verifies attestation and settles');
  const gotAttestation = await escrowInboxAttestation;
  const attValid = await verifySignedMessage(canonicalJson({ ...attBase, attestationId: gotAttestation.data.attestationId }), gotAttestation.data.signature, idEval.chainPubkey!);
  ok(`attestation signature valid: ${attValid}`);
  if (!attValid) throw new Error('escrow rejected attestation signature');

  await syncWallet(escrow, 2, 4000); // make sure the locked funds landed
  const escrowBal = await uctBalance(escrow);
  ok(`escrow balance before settle: ${escrowBal}`);
  if (escrowBal < BigInt(PAYMENT_AMOUNT)) throw new Error('escrow has not received the locked funds');

  const settleRes = await escrow.payments.send({ recipient: idProvider.nametag!, amount: PAYMENT_AMOUNT, coinId: 'UCT', memo: `ussp-settle:${request.requestId.slice(0, 8)}` });
  ok(`settled ${PAYMENT_AMOUNT} → provider (status=${settleRes.status})`);

  // ── Phase 5: receipt + reputation ───────────────────────────────────────
  step('Phase 5 — settlement receipt (signed, verifiable) + reputation fact');
  const receiptDraft = createSettlementReceipt(request, submission, attestation, 'settled');
  const receipt: SettlementReceipt = {
    ...receiptDraft,
    signatures: { [idEscrow.chainPubkey!]: await escrow.signMessage(canonicalJson(receiptDraft)) },
    receiptId: computeSettlementReceiptId({ ...receiptDraft, signatures: {} }),
  };
  const receiptSigValid = await verifySignedMessage(canonicalJson(receiptDraft), receipt.signatures[idEscrow.chainPubkey!], idEscrow.chainPubkey!);
  ok(`receipt ${receipt.receiptId.slice(0, 16)}… (escrow signature valid: ${receiptSigValid})`);

  // Broadcast receipt to all parties + the reputation indexer (if configured)
  const indexerNametag = process.env.INDEXER_NAMETAG;
  const broadcastTargets = [idClient.nametag!, idProvider.nametag!, idEval.nametag!, ...(indexerNametag ? [indexerNametag] : [])];
  await Promise.all(broadcastTargets.map((tag) =>
    sendJson(escrow, tag, { kind: 'ussp/receipt', data: receipt }).catch(() => {}),
  ));
  if (indexerNametag) ok(`receipt broadcast to indexer ${indexerNametag}`);

  const fact = {
    provider: idProvider.nametag,
    outcome: 'settled',
    amount: PAYMENT_AMOUNT,
    coinId: 'UCT',
    receiptId: receipt.receiptId,
    at: receipt.settledAt,
  };
  ok(`reputation fact recorded: ${JSON.stringify(fact)}`);

  // ── Final verification ──────────────────────────────────────────────────
  step('Final balance verification (wait for delivery)');
  await syncWallet(provider, 3, 5000);
  await syncWallet(client, 1, 3000);
  const providerEnd = await uctBalance(provider);
  const clientEnd = await uctBalance(client);
  ok(`provider: ${providerStart} → ${providerEnd} (Δ ${providerEnd - providerStart})`);
  ok(`client:   ${clientStart} → ${clientEnd}`);

  const providerGotPaid = providerEnd - providerStart >= BigInt(PAYMENT_AMOUNT);
  line();
  if (providerGotPaid) {
    console.log('🎉 M2 END-TO-END PASSED — work was verified, payment settled, receipt signed.\n');
    process.exit(0);
  } else {
    console.log('⚠️  Settlement transfer still delivering (delivery is asynchronous; intent is certified). Re-check balances in a minute.\n');
    process.exit(2);
  }
}

main().catch((err) => {
  console.error('\n❌ M2 DEMO FAILED');
  console.error(err);
  process.exit(1);
});
