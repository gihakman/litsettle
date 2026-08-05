// M3: reputation indexer daemon.
// Listens for USSP+ settlement receipts (broadcast over DM), verifies escrow
// signature, records facts, serves a REST API for the UI.

import http from 'node:http';
import path from 'node:path';
import { verifySignedMessage } from '@unicitylabs/sphere-sdk';
import { canonicalJson, type SettlementReceipt } from 'ussp-sdk';
import { bootAgent, agentIdentity } from '../common/agent.js';
import { ReputationStore, type ReputationFact } from './store.js';

const RUN = process.env.RUN_ID ?? 'shared';
const PORT = Number(process.env.INDEXER_PORT ?? 8787);
const ROOT = process.env.AGENT_ROOT ?? `./agent-wallets/indexer`;
const STORE_PATH = path.join(ROOT, 'reputation-facts.json');
// Serverless mirror: every verified fact is also pushed to the Cloudflare
// Worker + D1 (ussp-indexer.aminkja6.workers.dev) so the read API stays up
// 24/7 even when this VPS is down. Best-effort — local JSON stays canonical.
const PUSH_URL = process.env.INDEXER_PUSH_URL;
const PUSH_SECRET = process.env.INDEXER_INGEST_SECRET;

async function pushFact(fact: ReputationFact) {
  if (!PUSH_URL || !PUSH_SECRET) return;
  try {
    const res = await fetch(`${PUSH_URL}/facts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${PUSH_SECRET}` },
      body: JSON.stringify(fact),
    });
    if (!res.ok) console.warn(`[indexer] push to worker failed: ${res.status}`);
  } catch (e: any) {
    console.warn('[indexer] push to worker error:', e?.message ?? e);
  }
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body));
}

async function main() {
  console.log('[indexer] booting reputation indexer…');
  const sphere = await bootAgent({
    name: 'indexer',
    nametag: `ussp_indexer_${RUN}`,
    rootDir: ROOT,
    deviceId: `indexer-${RUN}`,
  });
  const id = agentIdentity(sphere);
  const store = new ReputationStore(STORE_PATH);
  console.log(`[indexer] listening for receipts as ${id.nametag}; store=${STORE_PATH}`);

  sphere.communications.onDirectMessage(async (msg) => {
    try {
      const payload = JSON.parse(msg.content);
      if (payload.kind !== 'ussp/receipt') return;
      const receipt = payload.data as SettlementReceipt;

      // Verify the escrow's signature over the unsigned receipt body
      const { signatures, receiptId, ...unsigned } = receipt;
      const escrowPubkey = Object.keys(signatures ?? {})[0];
      if (!escrowPubkey) return;
      const valid = await verifySignedMessage(canonicalJson(unsigned), signatures[escrowPubkey], escrowPubkey);
      if (!valid) {
        console.warn(`[indexer] rejected receipt with invalid escrow signature: ${receiptId}`);
        return;
      }

      const fact: ReputationFact = {
        receiptId,
        requestId: receipt.requestId,
        provider: receipt.providerNametag ?? receipt.providerPubkey,
        providerPubkey: receipt.providerPubkey,
        client: receipt.clientNametag ?? receipt.clientPubkey,
        evaluator: receipt.evaluatorNametag ?? receipt.evaluatorPubkey,
        outcome: receipt.outcome,
        amount: receipt.payment.amount,
        coinId: receipt.payment.coinId,
        settledAt: receipt.settledAt,
      };
      if (store.addFact(fact)) {
        console.log(`[indexer] fact recorded: ${fact.outcome} ${fact.amount} ${fact.coinId} → ${fact.provider.slice(0, 12)}…`);
        void pushFact(fact);
      }
    } catch {
      // not JSON / not ours — ignore
    }
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-allow-headers': '*' });
      return res.end();
    }
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    if (url.pathname === '/reputation') {
      return json(res, 200, { leaderboard: store.getLeaderboard() });
    }
    if (url.pathname.startsWith('/reputation/')) {
      const agent = decodeURIComponent(url.pathname.slice('/reputation/'.length));
      const rep = store.getReputation(agent);
      return rep ? json(res, 200, rep) : json(res, 404, { error: 'unknown agent' });
    }
    if (url.pathname === '/facts') {
      return json(res, 200, { facts: store.getFacts() });
    }
    json(res, 404, { error: 'not found' });
  });

  server.listen(PORT, () => {
    console.log(`[indexer] REST API on http://localhost:${PORT}  (GET /reputation, /reputation/:agent, /facts)`);
  });
}

main().catch((err) => {
  console.error('[indexer] fatal', err);
  process.exit(1);
});
