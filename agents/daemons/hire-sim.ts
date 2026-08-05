// Hire simulation — mirrors EXACTLY what the Hire console does from a user's
// wallet via Sphere Connect: lock payment to the escrow daemon, then DM the
// work order to the provider daemon. Used to validate the daemon loop e2e.

import {
  computeRequestId,
  canonicalJson,
  sha256,
  nowSeconds,
  randomHex,
  type ServiceRequest,
  type ServiceSpec,
} from 'ussp-sdk';
import { TokenRegistry } from '@unicitylabs/sphere-sdk';
import { bootAgent, agentIdentity } from '../common/agent.js';
import { sendJson, syncWallet, sleep, uctBalance } from '../common/runtime.js';
import { PROD } from './config.js';

const RUN = Date.now().toString(36).slice(-6);
const JOB = (process.argv[2] ?? 'csv-normalize') as keyof typeof PROD.prices;
const INPUT =
  JOB === 'csv-normalize'
    ? 'name,score\nalice,91\nbob,87\ncarol,95\n'
    : JOB === 'merkle-root'
      ? ['alpha', 'beta', 'gamma', 'delta']
      : 'ussp-user-hire';

// Real daemon pubkeys (from daemons/print-pubkeys.ts) — same constants the dApp ships.
const PROVIDER_PUBKEY = '031c237dda410a59686bd76b149e414fc212aaa5656319c9176ec5b15096e959aa';
const EVALUATOR_PUBKEY = '0292d324844dffdb193ba42b9d27f75c8ad716f44c4c414e65c9886ebd194d064a';

async function main() {
  console.log(`[hire-sim] job=${JOB}`);
  const client = await bootAgent({
    name: `hireclient-${RUN}`,
    nametag: `ussp_hire_${RUN}`,
    rootDir: PROD.rootDir,
    deviceId: `hire-${RUN}`,
  });
  const id = agentIdentity(client);

  // Fund the client with REAL UCT (mint amounts are base units, 18 decimals).
  const coinId = TokenRegistry.getInstance().getCoinIdBySymbol('UCT')!;
  let bal = await uctBalance(client);
  while (bal < 2_000_000_000_000_000_000n) {
    const res = await client.payments.mintFungibleToken(coinId, 3_000_000_000_000_000_000n);
    if (!res.success) {
      console.log(`[hire-sim] mint throttled (${res.error}); waiting 10s`);
      await sleep(10_000);
      continue;
    }
    console.log('[hire-sim] minted 3 UCT');
    await syncWallet(client, 2, 3000);
    bal = await uctBalance(client);
  }
  console.log(`[hire-sim] client funded: ${bal} base units`);

  const spec: ServiceSpec = {
    specHash: sha256(canonicalJson({ jobType: JOB, v: 1 })),
    description: PROD.specDescriptions[JOB],
    jobType: JOB,
    params: JOB === 'hash-preimage' ? { difficulty: 3 } : {},
  };

  const amount = PROD.prices[JOB];
  const reqBase: Omit<ServiceRequest, 'requestId'> = {
    mode: 'directed',
    clientPubkey: id.chainPubkey!,
    clientNametag: id.nametag,
    providerPubkey: PROVIDER_PUBKEY,
    providerNametag: PROD.providerNametag,
    spec,
    payment: { coinId: 'UCT', amount },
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
  console.log(`[hire-sim] requestId=${request.requestId.slice(0, 16)}… amount=${amount}`);

  // 1. lock payment to escrow (what the Connect 'send' intent does)
  const lock = await client.payments.send({
    recipient: PROD.escrowNametag,
    amount,
    coinId: 'UCT',
    memo: `ussp-lock:${request.requestId.slice(0, 8)}`,
  });
  console.log(`[hire-sim] locked → ${PROD.escrowNametag} (status=${lock.status})`);

  // 2. DM work order to provider (what the Connect 'dm' intent does)
  await sendJson(client, PROD.providerNametag, {
    kind: 'ussp/service_request',
    data: { ...request, input: INPUT },
  });
  console.log(`[hire-sim] work order DM sent → ${PROD.providerNametag}`);

  // 3. watch for the settlement receipt (what the console's tracker does).
  // Keep the sender's delivery pipeline alive while waiting — an open intent
  // must never outlive its sender.
  console.log('[hire-sim] waiting for settlement receipt (up to 10 min)…');
  const deadline = Date.now() + 600_000;
  let receipt: any = null;
  const unsub = client.communications.onDirectMessage((msg) => {
    try {
      const p = JSON.parse(msg.content);
      if (p.kind === 'ussp/receipt' && p.data?.requestId === request.requestId) {
        receipt = p.data;
      }
      if (p.kind === 'ussp/acceptance' && p.data?.requestId === request.requestId) {
        console.log('[hire-sim] provider accepted the work order');
      }
    } catch { /* ignore */ }
  });
  while (!receipt && Date.now() < deadline) {
    await client.payments.resumeOpenIntents();
    await sleep(5000);
  }
  unsub();

  if (!receipt) {
    console.error('[hire-sim] ❌ no receipt within timeout');
    process.exit(1);
  }
  console.log(`[hire-sim] ✅ receipt ${receipt.receiptId?.slice(0, 16)}… outcome=${receipt.outcome}`);
  console.log('[hire-sim] 🎉 HIRE LOOP PASSED — daemons settled a user-initiated hire.');
  process.exit(0);
}

main().catch((err) => {
  console.error('[hire-sim] fatal', err);
  process.exit(1);
});
