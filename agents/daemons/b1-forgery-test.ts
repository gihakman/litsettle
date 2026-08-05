// B1 anti-griefing test: proves the provider does NOT execute unpaid work.
// Sends, from a throwaway client wallet:
//   1. a valid-shaped work order with NO lock behind it → must be queued, never executed
//   2. a FORGED lock_confirmed (attacker-signed, wrong key) for that request → must be ignored
//   3. a forged lock_confirmed with the PINNED pubkey but a garbage signature → must be ignored
// Watch `journalctl --user -u ussp-provider` — none of these may produce "executed".

import {
  computeRequestId,
  canonicalJson,
  sha256,
  nowSeconds,
  randomHex,
  type ServiceRequest,
  type ServiceSpec,
} from 'ussp-sdk';
import { bootAgent, agentIdentity } from '../common/agent.js';
import { sendJson, sleep } from '../common/runtime.js';
import { PROD } from './config.js';

const RUN = Date.now().toString(36).slice(-6);
const PROVIDER_PUBKEY = '031c237dda410a59686bd76b149e414fc212aaa5656319c9176ec5b15096e959aa';
const EVALUATOR_PUBKEY = '0292d324844dffdb193ba42b9d27f75c8ad716f44c4c414e65c9886ebd194d064a';

async function main() {
  const attacker = await bootAgent({
    name: `griefer-${RUN}`,
    nametag: `ussp_grief_${RUN}`,
    rootDir: PROD.rootDir,
    deviceId: `grief-${RUN}`,
  });
  const id = agentIdentity(attacker);
  console.log(`[b1-test] attacker wallet: ${id.nametag}`);

  const spec: ServiceSpec = {
    specHash: sha256(canonicalJson({ jobType: 'csv-normalize', v: 1 })),
    description: PROD.specDescriptions['csv-normalize'],
    jobType: 'csv-normalize',
    params: {},
  };
  const reqBase: Omit<ServiceRequest, 'requestId'> = {
    mode: 'directed',
    clientPubkey: id.chainPubkey!,
    clientNametag: id.nametag,
    providerPubkey: PROVIDER_PUBKEY,
    providerNametag: PROD.providerNametag,
    spec,
    payment: { coinId: 'UCT', amount: PROD.prices['csv-normalize'] },
    evaluatorPubkey: EVALUATOR_PUBKEY,
    evaluatorNametag: PROD.evaluatorNametag,
    evaluationMethod: 'auto',
    deadlineUnix: nowSeconds() + 3600,
    refundTimelockUnix: nowSeconds() + 1800,
    attestationWindowUnix: nowSeconds() + 2400,
    salt: randomHex(32),
    createdAt: nowSeconds(),
  };
  const request: ServiceRequest = { ...reqBase, requestId: computeRequestId(reqBase) };
  console.log(`[b1-test] unpaid work order requestId=${request.requestId.slice(0, 16)}…`);

  // 1. work order with NO lock (the grief: free CPU before B1)
  await sendJson(attacker, PROD.providerNametag, {
    kind: 'ussp/service_request',
    data: { ...request, input: 'a,b\n1,2\n' },
  });
  console.log('[b1-test] 1/3 unpaid work order sent — provider may queue but must NOT execute');

  // 2. forged lock_confirmed signed by the ATTACKER's key (claims full price locked)
  const body = {
    req8: request.requestId.slice(0, 8),
    totalLocked: PROD.prices['csv-normalize'],
    confirmedAt: nowSeconds(),
  };
  await sendJson(attacker, PROD.providerNametag, {
    kind: 'ussp/lock_confirmed',
    data: { ...body, escrowPubkey: id.chainPubkey, signature: await attacker.signMessage(canonicalJson(body)) },
  });
  console.log('[b1-test] 2/3 forged lock_confirmed (attacker key) sent — must be ignored (unpinned pubkey)');

  // 3. forged lock_confirmed carrying the PINNED escrow pubkey but a garbage signature
  await sendJson(attacker, PROD.providerNametag, {
    kind: 'ussp/lock_confirmed',
    data: { ...body, escrowPubkey: PROD.escrowPubkey, signature: `deadbeef${'00'.repeat(40)}` },
  });
  console.log('[b1-test] 3/3 forged lock_confirmed (pinned pubkey, bad sig) sent — must be ignored');

  console.log('[b1-test] done sending. PASS = provider log shows "queued" + two ignore warnings, NO "executed" for this requestId.');
  await sleep(5000);
  process.exit(0);
}

main().catch((err) => {
  console.error('[b1-test] fatal', err);
  process.exit(1);
});
