// End-to-end rail test: plays the browser client's role from Node.
//   lock zkLTC on the real contract → NIP-17 work order → wait for the
//   provider + evaluator daemons → assert the Settled event lands.
//
// Run (daemons must be up):  set -a; source ~/.litsettle.env; set +a
//   npm run sim:litvm-hire
import {
  ESCROW_ABI, ESCROW_ADDRESS, NOSTR_RELAYS, asBytes32, log,
  nostrKeyFromEvm, pool, publicClient, sendDm, walletFor,
} from './common.js';
import { sha256, canonicalJson, randomHex } from '../../litsettle-sdk/src/utils.js';
import { getLogs } from 'viem/actions';
import type { Hex } from 'viem';

const TAG = 'hire-sim';
const JOB_TYPE = 'csv-normalize';
const PRICE = 1000000000000000n; // 0.001 zkLTC
const INPUT = 'name,score\nalice,91\nbob,87';

const { account, wallet } = walletFor('PRIVATE_KEY'); // deployer doubles as the test client
const nostr = nostrKeyFromEvm(process.env.PRIVATE_KEY!);
const providerNostr = nostrKeyFromEvm(process.env.LITVM_PROVIDER_KEY!);
const evaluatorNostr = nostrKeyFromEvm(process.env.LITVM_EVALUATOR_KEY!);
const providerEvm = process.env.LITVM_PROVIDER_ADDRESS as Hex;
const evaluatorEvm = process.env.LITVM_EVALUATOR_ADDRESS as Hex;

const nowSeconds = () => Math.floor(Date.now() / 1000);

async function main() {
  // ── build the work order (same JCS discipline as the dApp) ──────────
  const spec = {
    specHash: sha256(canonicalJson({ jobType: JOB_TYPE, v: 1 })),
    description: 'Normalize CSV rows to canonical JSON records.',
    jobType: JOB_TYPE,
    params: {},
  };
  const reqBase = {
    mode: 'directed',
    chainId: 4441,
    escrow: ESCROW_ADDRESS,
    clientAddress: account.address,
    clientNostrPubkey: nostr.pubkey,
    providerAddress: providerEvm,
    providerNostrPubkey: providerNostr.pubkey,
    spec,
    payment: { symbol: 'zkLTC', amount: PRICE.toString(), decimals: 18 },
    evaluatorAddress: evaluatorEvm,
    evaluatorNostrPubkey: evaluatorNostr.pubkey,
    evaluationMethod: 'auto',
    deadlineUnix: nowSeconds() + 3600,
    refundTimelockUnix: nowSeconds() + 1800,
    salt: randomHex(32),
    createdAt: nowSeconds(),
  };
  const requestId = sha256(canonicalJson({
    mode: reqBase.mode, chainId: reqBase.chainId, escrow: reqBase.escrow,
    clientAddress: reqBase.clientAddress, providerAddress: reqBase.providerAddress,
    spec: reqBase.spec, payment: reqBase.payment, evaluatorAddress: reqBase.evaluatorAddress,
    evaluationMethod: reqBase.evaluationMethod, deadlineUnix: reqBase.deadlineUnix,
    refundTimelockUnix: reqBase.refundTimelockUnix, salt: reqBase.salt, createdAt: reqBase.createdAt,
  }));
  log(TAG, `requestId ${requestId}`);

  // ── ① lock on-chain ─────────────────────────────────────────────────
  const lockHash = await wallet.writeContract({
    address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: 'lock',
    args: [
      asBytes32(requestId), providerEvm, evaluatorEvm,
      '0x0000000000000000000000000000000000000000',
      asBytes32(spec.specHash), BigInt(reqBase.deadlineUnix), BigInt(reqBase.refundTimelockUnix),
    ],
    value: PRICE,
  });
  const lockRcpt = await publicClient.waitForTransactionReceipt({ hash: lockHash });
  const fromBlock = lockRcpt.blockNumber > 100n ? lockRcpt.blockNumber - 100n : 0n;
  log(TAG, `locked 0.001 zkLTC: ${lockHash}`);

  // ── ② gift-wrap the work order to the provider ─────────────────────
  await sendDm(nostr.privkey, providerNostr.pubkey, {
    kind: 'ussp/service_request',
    data: { ...reqBase, requestId, input: INPUT },
  });
  log(TAG, `work order sent via ${NOSTR_RELAYS.length} relays — daemons take over…`);

  // ── ③ wait for the Settled event ────────────────────────────────────
  const settledEvent = {
    type: 'event', name: 'Settled',
    inputs: [
      { name: 'requestId', type: 'bytes32', indexed: true },
      { name: 'provider', type: 'address', indexed: true },
      { name: 'client', type: 'address', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'specHash', type: 'bytes32', indexed: false },
      { name: 'stepsRoot', type: 'bytes32', indexed: false },
      { name: 'outputHash', type: 'bytes32', indexed: false },
      { name: 'receiptHash', type: 'bytes32', indexed: false },
    ],
  } as const;

  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const logs = await getLogs(publicClient, {
      address: ESCROW_ADDRESS, event: settledEvent,
      args: { requestId: asBytes32(requestId) }, fromBlock,
    });
    if (logs.length > 0) {
      const l = logs[0];
      log(TAG, '────────────────────────────────────────');
      log(TAG, `SETTLED ✓  tx ${l.transactionHash}`);
      log(TAG, `provider    ${l.args.provider}`);
      log(TAG, `amount      ${l.args.amount} base units`);
      log(TAG, `specHash    ${l.args.specHash}`);
      log(TAG, `stepsRoot   ${l.args.stepsRoot}`);
      log(TAG, `outputHash  ${l.args.outputHash}`);
      log(TAG, `receiptHash ${l.args.receiptHash}`);
      pool.close(NOSTR_RELAYS);
      process.exit(0);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  log(TAG, 'TIMEOUT — no settlement within 180s. Check the daemon logs.');
  pool.close(NOSTR_RELAYS);
  process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
