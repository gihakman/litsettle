// M5: USSP+ open-bounty demo on testnet2.
// Client posts a locked bounty; two providers race; the first valid,
// verified submission wins the settlement. Loser gets NO negative fact —
// losing a race is not a dishonor (deliberate design choice).

import type { Sphere } from '@unicitylabs/sphere-sdk';
import { verifySignedMessage } from '@unicitylabs/sphere-sdk';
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
import { bootAgent, agentIdentity } from './common/agent.js';
import { sleep, uctBalance, syncWallet, waitForDM, sendJson, topUpIfNeeded } from './common/runtime.js';

const RUN = Date.now().toString(36).slice(-6);
const ROOT = `./agent-wallets/bounty-${RUN}`;
const REWARD = '1000000';
const DATASET = ['merkle', 'bounty', 'unicity', 'agents'];

const spec: ServiceSpec = {
  specHash: sha256(canonicalJson({ jobType: 'merkle-root', v: 1 })),
  description: 'Compute the Merkle root of a 4-item dataset',
  jobType: 'merkle-root',
  params: {},
};

const line = () => console.log(`\n${'─'.repeat(72)}`);
const step = (m: string) => console.log(`\n▶ ${m}`);
const ok = (m: string) => console.log(`  ✅ ${m}`);

async function runProviderRace(
  provider: Sphere,
  providerName: string,
  request: ServiceRequest,
  evaluatorNametag: string,
): Promise<void> {
  // Wait for the bounty DM
  const bounty = await waitForDM(provider, (p) => p.kind === 'ussp/bounty' && p.data.requestId === request.requestId, `bounty:${providerName}`, 120_000);
  const id = agentIdentity(provider);
  ok(`${providerName} received bounty, racing…`);

  // Run the job
  const registry = createDefaultJobRegistry();
  const execReceipt = await registry.run(bounty.data.spec, bounty.data.input);
  const subBase: Omit<ServiceSubmission, 'submissionHash'> = {
    requestId: request.requestId,
    providerPubkey: id.chainPubkey!,
    providerNametag: id.nametag,
    workArtifactRef: `inline:${sha256(JSON.stringify(bounty.data.input)).slice(0, 16)}`,
    executionReceipt: execReceipt,
    submittedAt: nowSeconds(),
  };
  const submission: ServiceSubmission = { ...subBase, submissionHash: computeSubmissionHash(subBase) };
  await sendJson(provider, evaluatorNametag, { kind: 'ussp/submission', data: { ...submission, input: bounty.data.input } });
  ok(`${providerName} submitted (hash ${submission.submissionHash.slice(0, 12)}…)`);
}

async function main() {
  line();
  console.log('USSP+ M5 OPEN-BOUNTY DEMO — first valid claim wins (testnet2)');
  console.log(`run=${RUN}`);

  step('Booting agents (client, 2 providers, evaluator, escrow)');
  const [client, providerA, providerB, evaluator, escrow] = await Promise.all([
    bootAgent({ name: 'client', nametag: `ussp_bclient_${RUN}`, rootDir: ROOT, deviceId: `bclient-${RUN}` }),
    bootAgent({ name: 'providerA', nametag: `ussp_racer_a_${RUN}`, rootDir: ROOT, deviceId: `racer-a-${RUN}` }),
    bootAgent({ name: 'providerB', nametag: `ussp_racer_b_${RUN}`, rootDir: ROOT, deviceId: `racer-b-${RUN}` }),
    bootAgent({ name: 'evaluator', nametag: `ussp_beval_${RUN}`, rootDir: ROOT, deviceId: `beval-${RUN}` }),
    bootAgent({ name: 'escrow', nametag: `ussp_bescrow_${RUN}`, rootDir: ROOT, deviceId: `bescrow-${RUN}` }),
  ]);
  const idClient = agentIdentity(client);
  const idA = agentIdentity(providerA);
  const idB = agentIdentity(providerB);
  const idEval = agentIdentity(evaluator);
  const idEscrow = agentIdentity(escrow);

  step('Funding client');
  await topUpIfNeeded(client, 3_000_000n);

  step('Client posts open bounty + locks reward');
  const reqBase: Omit<ServiceRequest, 'requestId'> = {
    mode: 'bounty',
    clientPubkey: idClient.chainPubkey!,
    clientNametag: idClient.nametag,
    spec,
    payment: { coinId: 'UCT', amount: REWARD },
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

  const gate = new MandateGate({ maxPerJob: '2000000', dailyBudget: '5000000', allowedEvaluators: [idEval.chainPubkey!] });
  const decision = gate.canLock(request, REWARD);
  if (!decision.allowed) throw new Error(`mandate blocked bounty: ${JSON.stringify(decision.violation)}`);
  gate.recordSpend(REWARD);
  ok(`bounty ${request.requestId.slice(0, 16)}… mandate-gated and allowed`);

  // Evaluator listens for submissions (first valid wins)
  const firstSubmission = waitForDM(evaluator, (p) => p.kind === 'ussp/submission' && p.data.requestId === request.requestId, 'first-submission', 240_000);

  // Lock reward to escrow
  await sendJson(client, idEscrow.nametag!, { kind: 'ussp/lock_notice', data: { requestId: request.requestId, amount: REWARD, bounty: true } });
  await sleep(3000);
  const lockRes = await client.payments.send({ recipient: idEscrow.nametag!, amount: REWARD, coinId: 'UCT', memo: `ussp-bounty:${request.requestId.slice(0, 8)}` });
  ok(`reward locked → escrow (status=${lockRes.status})`);

  // Start provider listeners BEFORE broadcasting (onDirectMessage is live-only)
  const raceA = runProviderRace(providerA, idA.nametag!, request, idEval.nametag!);
  const raceB = runProviderRace(providerB, idB.nametag!, request, idEval.nametag!);
  await sleep(3000); // let Nostr subscriptions settle

  // Broadcast the bounty to the field
  const bountyPayload = { kind: 'ussp/bounty', data: { ...request, input: DATASET } };
  await Promise.all([idA.nametag!, idB.nametag!].map((tag) => sendJson(client, tag, bountyPayload)));
  ok('bounty broadcast to both providers');

  step('Evaluator: first valid submission wins');
  const winnerSubmission = await firstSubmission;
  const winnerTag = winnerSubmission.data.providerNametag ?? winnerSubmission.data.providerPubkey.slice(0, 12);
  ok(`first submission from ${winnerTag}`);

  const registry = createDefaultJobRegistry();
  const verified = await registry.verify(spec, winnerSubmission.data.executionReceipt, winnerSubmission.data.input);
  if (!verified) throw new Error('first submission failed verification — bounty would stay open');
  ok('winner verified by re-execution: MATCH');

  const attBase: Omit<Attestation, 'attestationId'> = {
    requestId: request.requestId,
    submissionHash: winnerSubmission.data.submissionHash,
    verdict: 'ok',
    evaluatorPubkey: idEval.chainPubkey!,
    evaluatorNametag: idEval.nametag,
    attestedAt: nowSeconds(),
  };
  const attestation: Attestation = { ...attBase, attestationId: computeAttestationId(attBase) };
  const attSig = await evaluator.signMessage(canonicalJson(attestation));

  const escrowAttestation = waitForDM(escrow, (p) => p.kind === 'ussp/attestation' && p.data.requestId === request.requestId, 'attestation', 120_000);
  await sendJson(evaluator, idEscrow.nametag!, { kind: 'ussp/attestation', data: { ...attestation, signature: attSig } });

  step('Escrow settles to the winner');
  await escrowAttestation;
  const attValid = await verifySignedMessage(canonicalJson(attestation), attSig, idEval.chainPubkey!);
  if (!attValid) throw new Error('attestation signature invalid');
  await syncWallet(escrow, 2, 4000);
  const escrowBal = await uctBalance(escrow);
  if (escrowBal < BigInt(REWARD)) throw new Error(`escrow missing locked reward (has ${escrowBal})`);

  await escrow.payments.send({ recipient: winnerTag, amount: REWARD, coinId: 'UCT', memo: `ussp-bounty-settle:${request.requestId.slice(0, 8)}` });
  ok(`settled ${REWARD} → ${winnerTag}`);

  step('Receipt + broadcast');
  const receiptDraft = createSettlementReceipt(request, winnerSubmission.data as ServiceSubmission, attestation, 'settled');
  const receipt: SettlementReceipt = {
    ...receiptDraft,
    signatures: { [idEscrow.chainPubkey!]: await escrow.signMessage(canonicalJson(receiptDraft)) },
    receiptId: computeSettlementReceiptId({ ...receiptDraft, signatures: {} }),
  };
  const indexerNametag = process.env.INDEXER_NAMETAG;
  const targets = [idClient.nametag!, winnerTag, idEval.nametag!, ...(indexerNametag ? [indexerNametag] : [])];
  await Promise.all(targets.map((t) => sendJson(escrow, t, { kind: 'ussp/receipt', data: receipt }).catch(() => {})));
  ok(`receipt ${receipt.receiptId.slice(0, 16)}… broadcast${indexerNametag ? ' (incl. indexer)' : ''}`);

  // Let both races settle (loser finishes running but gets nothing)
  await Promise.allSettled([raceA, raceB]);
  const loserTag = winnerTag === idA.nametag ? idB.nametag : idA.nametag;
  ok(`race over: winner=${winnerTag}  loser=${loserTag} (no negative fact — losing a race is not a dishonor)`);

  step('Verifying winner balance');
  const winnerSphere = winnerTag === idA.nametag ? providerA : providerB;
  await syncWallet(winnerSphere, 3, 5000);
  const winnerBal = await uctBalance(winnerSphere);
  ok(`winner balance: ${winnerBal} (expected ≥ ${REWARD})`);

  line();
  if (winnerBal >= BigInt(REWARD)) {
    console.log('🎉 M5 BOUNTY DEMO PASSED — first valid claim won the locked reward.\n');
    process.exit(0);
  }
  console.log('⚠️  Settlement delivering asynchronously; re-check in a minute.\n');
  process.exit(2);
}

main().catch((err) => {
  console.error('\n❌ M5 BOUNTY DEMO FAILED');
  console.error(err);
  process.exit(1);
});
