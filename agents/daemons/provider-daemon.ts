// USSP+ provider daemon — always-on.
// Listens for work orders from real users (Hire console), and executes ONLY
// after the escrow daemon confirms the client's lock (B1 anti-griefing: a
// signed ussp/lock_confirmed relay — without it anyone could burn provider
// CPU for free). Unconfirmed orders wait in a persisted queue, re-pull lock
// state from the escrow periodically, and age out on the same clock as the
// escrow's no-lock TTL.

import fs from 'node:fs';
import path from 'node:path';
import { verifySignedMessage } from '@unicitylabs/sphere-sdk';
import {
  canonicalJson,
  computeSubmissionHash,
  createDefaultJobRegistry,
  nowSeconds,
  type ServiceRequest,
  type ServiceSubmission,
} from 'ussp-sdk';
import { bootAgent, agentIdentity } from '../common/agent.js';
import { sendJson } from '../common/runtime.js';
import { PROD, type DaemonWorkOrderExtras, type LockConfirmationMsg } from './config.js';

type WorkOrder = ServiceRequest & DaemonWorkOrderExtras;

const STATE_PATH = path.join(PROD.rootDir, 'provider', 'processed.json');
const AWAITING_PATH = path.join(PROD.rootDir, 'provider', 'awaiting.json');

interface AwaitingEntry {
  order: WorkOrder;
  receivedAt: number;
}

function loadProcessed(): Set<string> {
  try {
    return new Set(JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')));
  } catch {
    return new Set();
  }
}

function saveProcessed(set: Set<string>) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify([...set].slice(-500)));
}

function loadAwaiting(): Map<string, AwaitingEntry> {
  try {
    return new Map(JSON.parse(fs.readFileSync(AWAITING_PATH, 'utf8')));
  } catch {
    return new Map();
  }
}

function saveAwaiting(map: Map<string, AwaitingEntry>) {
  fs.mkdirSync(path.dirname(AWAITING_PATH), { recursive: true });
  fs.writeFileSync(AWAITING_PATH, JSON.stringify([...map]));
}

async function main() {
  console.log('[provider] booting provider daemon…');
  const sphere = await bootAgent({
    name: 'provider',
    nametag: PROD.providerNametag,
    rootDir: PROD.rootDir,
    deviceId: 'provider-main',
  });
  const id = agentIdentity(sphere);
  const registry = createDefaultJobRegistry();
  const processed = loadProcessed();
  const awaiting = loadAwaiting();
  console.log(
    `[provider] online as ${id.nametag} — listening for work orders ` +
      `(executes only on escrow lock confirmation; ${awaiting.size} awaiting restored)`,
  );

  async function executeOrder(order: WorkOrder, tag: string) {
    try {
      const { receipt: execReceipt, output } = await registry.runWithOutput(order.spec, order.input);
      console.log(`${tag} executed: output=${execReceipt.outputHash.slice(0, 12)}…`);

      // deliver the actual job output to the client (hashes alone are useless
      // to a human — the console's "my hires" view renders this DM)
      if (order.clientNametag) {
        await sendJson(sphere, order.clientNametag, {
          kind: 'ussp/job_output',
          data: {
            requestId: order.requestId,
            jobType: order.spec.jobType,
            output,
            outputHash: execReceipt.outputHash,
            completedAt: execReceipt.completedAt,
          },
        }).catch((err: any) => console.warn(`${tag} job_output DM failed: ${err?.message ?? err}`));
      }

      const subBase: Omit<ServiceSubmission, 'submissionHash'> = {
        requestId: order.requestId,
        providerPubkey: id.chainPubkey!,
        providerNametag: id.nametag,
        workArtifactRef: `daemon:${order.spec.jobType}`,
        executionReceipt: execReceipt,
        submittedAt: nowSeconds(),
      };
      const submission: ServiceSubmission = { ...subBase, submissionHash: computeSubmissionHash(subBase) };

      // ── submit to evaluator (carry request + input for verification) ────
      const { input, ...request } = order;
      await sendJson(sphere, PROD.evaluatorNametag, {
        kind: 'ussp/submission',
        data: { ...submission, input, request },
      });
      console.log(`${tag} submission sent to ${PROD.evaluatorNametag}`);
    } catch (err: any) {
      console.error(`${tag} execution failed: ${err?.message ?? err}`);
    }
  }

  /** Ask the escrow for the cumulative lock totals of all awaiting orders.
   *  Heals missed lock_confirmed DMs, restarts, and orders that arrive after
   *  the lock was already recorded. */
  async function queryLocks() {
    const req8s = [...new Set([...awaiting.keys()].map((k) => k.slice(0, 8)))];
    if (!req8s.length) return;
    await sendJson(sphere, PROD.escrowNametag, { kind: 'ussp/lock_query', data: { req8s } }).catch(
      (err: any) => console.warn(`[provider] lock_query failed: ${err?.message ?? err}`),
    );
  }

  sphere.communications.onDirectMessage(async (msg) => {
    let payload: any;
    try {
      payload = JSON.parse(msg.content);
    } catch {
      return;
    }

    // ── B1: escrow lock confirmation (signed — verify against pinned key) ──
    if (payload?.kind === 'ussp/lock_confirmed') {
      const data = payload.data as LockConfirmationMsg;
      if (!data?.req8 || typeof data?.totalLocked !== 'string' || !data?.signature || !data?.escrowPubkey) return;
      if (data.escrowPubkey !== PROD.escrowPubkey) {
        console.warn(`[provider] lock_confirmed from unpinned pubkey ${data.escrowPubkey?.slice(0, 12)}… — ignored`);
        return;
      }
      const { escrowPubkey: _pk, signature, ...body } = data;
      const sigValid = await verifySignedMessage(canonicalJson(body), signature, PROD.escrowPubkey);
      if (!sigValid) {
        console.warn('[provider] lock_confirmed with invalid escrow signature — ignored');
        return;
      }
      const total = BigInt(data.totalLocked);
      for (const [requestId, entry] of awaiting) {
        if (!requestId.startsWith(data.req8)) continue;
        const tag = `[provider] ${requestId.slice(0, 12)}…`;
        const price = PROD.prices[entry.order.spec?.jobType];
        if (!price || total < BigInt(price)) {
          console.log(`${tag} lock confirmed at ${total} — still below price ${price ?? '?'}, waiting`);
          continue;
        }
        awaiting.delete(requestId);
        saveAwaiting(awaiting);
        console.log(`${tag} lock confirmed by escrow (${total} ≥ ${price}) — executing`);
        await executeOrder(entry.order, tag);
      }
      return;
    }

    if (payload?.kind !== 'ussp/service_request') return;
    const order = payload.data as WorkOrder;
    const tag = `[provider] ${order.requestId?.slice(0, 12)}…`;

    // ── validation ────────────────────────────────────────────────────────
    if (processed.has(order.requestId)) return;
    if (order.providerNametag && order.providerNametag !== id.nametag) {
      console.log(`${tag} not for us (${order.providerNametag}) — ignored`);
      return;
    }
    if (order.evaluatorNametag !== PROD.evaluatorNametag) {
      console.warn(`${tag} rejected: evaluator must be ${PROD.evaluatorNametag}`);
      return;
    }
    const job = registry.get(order.spec?.jobType);
    const price = PROD.prices[order.spec?.jobType];
    if (!job || !price) {
      console.warn(`${tag} rejected: unknown job type ${order.spec?.jobType}`);
      return;
    }
    if (order.payment?.coinId !== 'UCT' || order.payment?.amount !== price) {
      console.warn(`${tag} rejected: payment ${order.payment?.amount} != price ${price}`);
      return;
    }

    processed.add(order.requestId);
    saveProcessed(processed);
    awaiting.set(order.requestId, { order, receivedAt: nowSeconds() });
    saveAwaiting(awaiting);
    console.log(`${tag} queued (${order.spec.jobType}, ${price} base units) — awaiting escrow lock confirmation`);

    // ── acceptance (order queued; execution waits for the lock) ───────────
    if (order.clientNametag) {
      await sendJson(sphere, order.clientNametag, {
        kind: 'ussp/acceptance',
        data: {
          requestId: order.requestId,
          providerPubkey: id.chainPubkey,
          providerNametag: id.nametag,
          acceptedAt: nowSeconds(),
          awaiting: 'lock_confirmation',
        },
      }).catch(() => {});
    }

    // the lock may have landed at the escrow BEFORE the order reached us —
    // pull state immediately instead of waiting for the next interval
    await queryLocks();
  });

  // boot recovery: re-pull lock state for orders restored from disk
  await queryLocks();

  // periodic re-query + age out orders whose lock never arrives (same clock
  // as the escrow's no-lock TTL — a late lock is auto-refunded there)
  setInterval(() => {
    void (async () => {
      const cutoff = nowSeconds() - PROD.noLockTtlSeconds;
      let changed = false;
      for (const [requestId, entry] of awaiting) {
        if (entry.receivedAt < cutoff) {
          awaiting.delete(requestId);
          changed = true;
          console.log(`[provider] ${requestId.slice(0, 12)}… aged out: no lock confirmation within ${Math.round(PROD.noLockTtlSeconds / 3600)}h`);
        }
      }
      if (changed) saveAwaiting(awaiting);
      await queryLocks();
    })();
  }, PROD.lockQueryIntervalMs);
}

main().catch((err) => {
  console.error('[provider] fatal', err);
  process.exit(1);
});
