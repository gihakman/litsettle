// USSP+ escrow daemon — always-on.
// Holds locked user payments; settles to the provider against a verified
// evaluator attestation, refunds on mismatch. Delivery latency never strands
// funds: requests only expire after long no-lock TTL, partial locks are
// refunded after a grace period, and locks arriving after expiry auto-refund.
// Every finalization produces a signed settlement receipt broadcast to the indexer.

import fs from 'node:fs';
import path from 'node:path';
import { verifySignedMessage } from '@unicitylabs/sphere-sdk';
import {
  canonicalJson,
  computeSettlementReceiptId,
  createSettlementReceipt,
  nowSeconds,
  type Attestation,
  type ServiceRequest,
  type ServiceSubmission,
  type SettlementReceipt,
} from 'ussp-sdk';
import { bootAgent, agentIdentity } from '../common/agent.js';
import { sendJson } from '../common/runtime.js';
import { PROD, type LockConfirmation, type LockConfirmationMsg } from './config.js';

type AttestationMsg = Attestation & {
  signature: string;
  request: ServiceRequest;
  submission: ServiceSubmission;
};

interface PendingEntry {
  attestation: AttestationMsg;
  status: 'pending' | 'settled' | 'refunded' | 'expired';
  firstSeenAt: number;
}

const STATE_PATH = path.join(PROD.rootDir, 'escrow', 'pending.json');
const LOCKS_PATH = path.join(PROD.rootDir, 'escrow', 'locks.json');

function loadPending(): Map<string, PendingEntry> {
  try {
    return new Map(JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')));
  } catch {
    return new Map();
  }
}

function savePending(map: Map<string, PendingEntry>) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify([...map]));
}

/** Persistent record of lock transfers the daemon has seen: memo → base units,
 *  plus the set of already-counted transfer ids (wallet-api can re-deliver the
 *  same transfer; without dedup a lock would be double-counted). */
function loadLocks(): { locks: Map<string, string>; seen: Set<string> } {
  try {
    const raw = JSON.parse(fs.readFileSync(LOCKS_PATH, 'utf8'));
    if (Array.isArray(raw)) return { locks: new Map(raw), seen: new Set() }; // legacy shape
    return { locks: new Map(raw.locks ?? []), seen: new Set(raw.seen ?? []) };
  } catch {
    return { locks: new Map(), seen: new Set() };
  }
}

function saveLocks(locks: Map<string, string>, seen: Set<string>) {
  fs.mkdirSync(path.dirname(LOCKS_PATH), { recursive: true });
  fs.writeFileSync(
    LOCKS_PATH,
    JSON.stringify({ locks: [...locks].slice(-1000), seen: [...seen].slice(-2000) }),
  );
}

const lockMemo = (requestId: string) => `ussp-lock:${requestId.slice(0, 8)}`;
const settleMemo = (requestId: string) => `ussp-settle:${requestId.slice(0, 8)}`;
const refundMemo = (requestId: string) => `ussp-refund:${requestId.slice(0, 8)}`;

async function main() {
  console.log('[escrow] booting escrow daemon…');
  const sphere = await bootAgent({
    name: 'escrow',
    nametag: PROD.escrowNametag,
    rootDir: PROD.rootDir,
    deviceId: 'escrow-main',
  });
  const id = agentIdentity(sphere);
  const pending = loadPending();
  const { locks, seen } = loadLocks();
  const evalPubkeyHint = process.env.EVALUATOR_PUBKEY; // optional extra pin
  console.log(`[escrow] online as ${id.nametag} — ${pending.size} pending request(s), ${locks.size} lock(s) restored`);

  /** Refund a lock that arrived after its request already expired. The 'expired'
   *  receipt stands as the reputation fact; this only moves the money back. */
  async function refundLateLock(requestId: string, entry: PendingEntry, locked: bigint) {
    const { request } = entry.attestation;
    const tag = `[escrow] ${requestId.slice(0, 12)}…`;
    if (!request.clientNametag) {
      console.warn(`${tag} late lock ${locked} but no clientNametag on record — manual refund needed`);
      return;
    }
    const required = BigInt(request.payment.amount);
    const amount = locked < required ? locked : required;
    if (locked > required) {
      console.warn(`${tag} late lock ${locked} exceeds required ${required} — refunding ${amount}, excess parked for manual review`);
    }
    const res = await sphere.payments.send({
      recipient: request.clientNametag,
      amount: amount.toString(),
      coinId: 'UCT',
      memo: refundMemo(requestId),
    });
    entry.status = 'refunded';
    savePending(pending);
    console.log(`${tag} late lock auto-refunded ${amount} → ${request.clientNametag} (status=${res.status})`);
  }

  /** B1 anti-griefing relay: sign a confirmation of the cumulative lock total
   *  for `req8` and send it to the provider. The provider only executes work
   *  whose lock the escrow has actually seen (verifies the signature against
   *  the pinned escrow pubkey). */
  async function sendLockConfirmation(req8: string): Promise<void> {
    const body: LockConfirmation = {
      req8,
      totalLocked: locks.get(lockMemo(req8)) ?? '0',
      confirmedAt: nowSeconds(),
    };
    const msg: LockConfirmationMsg = {
      ...body,
      escrowPubkey: id.chainPubkey!,
      signature: await sphere.signMessage(canonicalJson(body)),
    };
    await sendJson(sphere, PROD.providerNametag, { kind: 'ussp/lock_confirmed', data: msg });
  }

  /** Sync deliveries once per sweep and record every lock transfer by memo. */
  async function syncLocks() {
    const { transfers } = await sphere.payments.receive();
    let changed = false;
    for (const t of transfers) {
      if (!t.memo?.startsWith('ussp-lock:')) continue;
      const tid = ((t as any).id ?? (t as any).transferId ?? null) as string | null;
      if (tid && seen.has(tid)) {
        console.warn(`[escrow] duplicate delivery ignored: ${tid}`);
        continue;
      }
      const amount = (t.tokens ?? []).reduce((sum: bigint, tok: any) => sum + BigInt(tok?.amount ?? 0), 0n);
      locks.set(t.memo, (BigInt(locks.get(t.memo) ?? '0') + amount).toString());
      if (tid) seen.add(tid);
      changed = true;
      console.log(`[escrow] lock recorded: ${t.memo} → ${amount} base units`);

      // B1: tell the provider this lock is real so it may start the work — even
      // when no attestation is on record yet (the provider may be holding the
      // order). DM failure must never break lock accounting; the provider's
      // periodic lock_query re-pulls the state anyway.
      await sendLockConfirmation(t.memo.slice('ussp-lock:'.length)).catch((err: any) => {
        console.warn(`[escrow] lock_confirmed DM failed: ${err?.message ?? err}`);
      });

      // a lock landing after its request expired must refund, not park
      const req8 = t.memo.slice('ussp-lock:'.length);
      const fullId = [...pending.keys()].find((k) => k.startsWith(req8));
      if (!fullId) {
        console.warn(`[escrow] orphan lock ${t.memo} — no request on record, funds parked; manual review needed`);
        continue;
      }
      const entry = pending.get(fullId)!;
      if (entry.status === 'expired') {
        await refundLateLock(fullId, entry, BigInt(locks.get(t.memo)!));
      }
    }
    if (changed) saveLocks(locks, seen);
  }

  async function broadcastReceipt(receipt: SettlementReceipt, extraTargets: string[]) {
    const targets = [PROD.indexerNametag, ...extraTargets].filter(Boolean) as string[];
    await Promise.all(targets.map((t) => sendJson(sphere, t, { kind: 'ussp/receipt', data: receipt }).catch(() => {})));
  }

  async function finalize(entry: PendingEntry, outcome: 'settled' | 'dishonored' | 'expired') {
    const { attestation } = entry;
    const { request, submission } = attestation;
    const draft = createSettlementReceipt(request, submission, attestation, outcome);
    const receipt: SettlementReceipt = {
      ...draft,
      signatures: { [id.chainPubkey!]: await sphere.signMessage(canonicalJson(draft)) },
      receiptId: computeSettlementReceiptId({ ...draft, signatures: {} }),
    };
    await broadcastReceipt(receipt, [request.clientNametag, request.providerNametag].filter(Boolean) as string[]);
    console.log(`[escrow] receipt ${receipt.receiptId.slice(0, 12)}… (${outcome}) broadcast`);
  }

  async function trySettle(requestId: string, entry: PendingEntry) {
    if (entry.status !== 'pending') return;
    const { attestation } = entry;
    const { request } = attestation;
    const tag = `[escrow] ${requestId.slice(0, 12)}…`;

    // verify evaluator signature over the attestation body
    const { signature, request: _r, submission: _s, ...attBody } = attestation;
    const sigValid = await verifySignedMessage(canonicalJson(attBody), signature, attestation.evaluatorPubkey);
    if (!sigValid) {
      console.warn(`${tag} invalid evaluator signature — entry dropped`);
      pending.delete(requestId);
      savePending(pending);
      return;
    }
    if (evalPubkeyHint && attestation.evaluatorPubkey !== evalPubkeyHint) {
      console.warn(`${tag} evaluator pubkey not pinned — skipped`);
      return;
    }

    // match the lock from the daemon's OWN persistent record (restart-proof:
    // receive() only surfaces NEW transfers, so memo evidence from before a
    // restart is lost unless we record it ourselves).
    const memo = lockMemo(requestId);
    const locked = locks.has(memo) ? BigInt(locks.get(memo)!) : null;
    const required = BigInt(request.payment.amount);
    const age = nowSeconds() - entry.firstSeenAt;

    // No lock seen yet: wallet-api delivery can take HOURS. Do not expire an
    // honest, attested request on a 2h clock — wait up to noLockTtlSeconds.
    // Expiry here carries no funds; a lock arriving afterwards auto-refunds
    // (see syncLocks → refundLateLock).
    if (locked === null) {
      if (age > PROD.noLockTtlSeconds) {
        entry.status = 'expired';
        await finalize(entry, 'expired');
        savePending(pending);
        console.log(`${tag} expired: no lock within ${Math.round(PROD.noLockTtlSeconds / 3600)}h (late arrival will auto-refund)`);
      }
      return;
    }

    // Partially funded: give the rest time to arrive, then refund the partial
    // amount back to the client and expire. Funds never park silently.
    if (locked < required) {
      if (age <= PROD.lockGraceSeconds) {
        console.warn(`${tag} lock underfunded: ${locked} < ${required} — waiting (grace)`);
        return;
      }
      if (request.clientNametag) {
        const res = await sphere.payments.send({
          recipient: request.clientNametag,
          amount: locked.toString(),
          coinId: 'UCT',
          memo: refundMemo(requestId),
        });
        console.log(`${tag} underfunded past grace — refunded partial ${locked} → ${request.clientNametag} (status=${res.status})`);
        entry.status = 'refunded';
      } else {
        entry.status = 'expired';
      }
      await finalize(entry, 'expired');
      savePending(pending);
      return;
    }

    // Fully funded: act on the verdict immediately.
    if (attestation.verdict === 'ok') {
      const res = await sphere.payments.send({
        recipient: request.providerNametag!,
        amount: request.payment.amount,
        coinId: 'UCT',
        memo: settleMemo(requestId),
      });
      console.log(`${tag} settled ${request.payment.amount} → ${request.providerNametag} (status=${res.status})`);
      entry.status = 'settled';
      await finalize(entry, 'settled');
    } else if (request.clientNametag) {
      const res = await sphere.payments.send({
        recipient: request.clientNametag,
        amount: request.payment.amount,
        coinId: 'UCT',
        memo: refundMemo(requestId),
      });
      console.log(`${tag} verdict=${attestation.verdict} — refunded ${request.payment.amount} → ${request.clientNametag} (status=${res.status})`);
      entry.status = 'refunded';
      await finalize(entry, 'dishonored');
    }
    savePending(pending);
  }

  // ── attestation intake + lock queries ────────────────────────────────────
  sphere.communications.onDirectMessage(async (msg) => {
    let payload: any;
    try {
      payload = JSON.parse(msg.content);
    } catch {
      return;
    }

    // B1: provider re-pulls lock state (boot recovery / missed-DM healing).
    // Replies are signed; answering strangers leaks nothing secret.
    if (payload?.kind === 'ussp/lock_query') {
      const req8s = (payload.data as any)?.req8s;
      if (!Array.isArray(req8s)) return;
      for (const req8 of req8s.slice(0, 50)) {
        if (typeof req8 !== 'string' || req8.length === 0 || req8.length > 16) continue;
        await sendLockConfirmation(req8).catch(() => {});
      }
      return;
    }

    if (payload?.kind !== 'ussp/attestation') return;
    const data = payload.data as AttestationMsg;
    if (!data?.requestId || !data?.request || !data?.submission || !data?.signature) return;
    if (pending.has(data.requestId)) return;
    pending.set(data.requestId, { attestation: data, status: 'pending', firstSeenAt: nowSeconds() });
    savePending(pending);
    console.log(`[escrow] attestation queued: ${data.requestId.slice(0, 12)}… (verdict=${data.verdict})`);
  });

  // ── sweep loop ───────────────────────────────────────────────────────────
  for (;;) {
    try {
      await syncLocks();
    } catch (err: any) {
      console.error(`[escrow] sync error: ${err?.message ?? err}`);
    }
    for (const [requestId, entry] of pending) {
      try {
        await trySettle(requestId, entry);
      } catch (err: any) {
        console.error(`[escrow] sweep error on ${requestId.slice(0, 12)}…: ${err?.message ?? err}`);
      }
    }
    // drop finalized entries older than a day
    for (const [requestId, entry] of pending) {
      if (entry.status !== 'pending' && nowSeconds() - entry.firstSeenAt > 86_400) {
        pending.delete(requestId);
        savePending(pending);
      }
    }
    await new Promise((r) => setTimeout(r, PROD.sweepIntervalMs));
  }
}

main().catch((err) => {
  console.error('[escrow] fatal', err);
  process.exit(1);
});
