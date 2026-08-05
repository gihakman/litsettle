// USSP+ reputation indexer — Cloudflare Worker + D1 edition.
// Read API is a drop-in replacement for the VPS daemon's REST surface
// (GET /health, /reputation, /reputation/:agent, /facts). Ingestion stays
// on the rail: the VPS indexer verifies escrow signatures, then POSTs new
// facts here (Bearer INDEXER_INGEST_SECRET). When the VPS is down no new
// facts can exist (settlements need the escrow), so reads stay correct 24/7.

export interface Env {
  DB: D1Database;
  INDEXER_INGEST_SECRET: string;
}

interface ReputationFact {
  receiptId: string;
  requestId: string;
  provider: string;
  providerPubkey: string;
  client: string;
  evaluator: string;
  outcome: string;
  amount: string;
  coinId: string;
  jobType?: string;
  settledAt: number;
}

const FACT_COLS = 'receiptId, requestId, provider, providerPubkey, client, evaluator, outcome, amount, coinId, jobType, settledAt';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
  });
}

async function allFacts(db: D1Database, limit: number): Promise<ReputationFact[]> {
  const { results } = await db
    .prepare(`SELECT ${FACT_COLS} FROM facts ORDER BY settledAt DESC LIMIT ?`)
    .bind(limit)
    .all<ReputationFact>();
  return results ?? [];
}

function computeReputation(agent: string, facts: ReputationFact[]) {
  const settled = facts.filter((f) => f.outcome === 'settled');
  const totalSettledValue: Record<string, string> = {};
  for (const f of settled) {
    totalSettledValue[f.coinId] = ((BigInt(totalSettledValue[f.coinId] ?? '0') + BigInt(f.amount))).toString();
  }
  const jobsByType: Record<string, number> = {};
  for (const f of settled) {
    if (f.jobType) jobsByType[f.jobType] = (jobsByType[f.jobType] ?? 0) + 1;
  }
  const count = (o: string) => facts.filter((f) => f.outcome === o).length;
  return {
    agent,
    pubkey: facts[0]?.providerPubkey ?? '',
    settledCount: settled.length,
    dishonoredCount: count('dishonored'),
    expiredCount: count('expired'),
    refundedCount: count('refunded'),
    contestedCount: count('contested'),
    totalOutcomes: facts.length,
    successRate: facts.length === 0 ? 0 : settled.length / facts.length,
    totalSettledValue,
    jobsByType,
    firstSeenAt: Math.min(...facts.map((f) => f.settledAt)),
    lastSeenAt: Math.max(...facts.map((f) => f.settledAt)),
  };
}

async function insertFacts(db: D1Database, facts: ReputationFact[]): Promise<number> {
  let added = 0;
  for (const f of facts) {
    if (!f?.receiptId || !f.provider || !f.outcome || f.settledAt == null) continue;
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO facts (${FACT_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(f.receiptId, f.requestId ?? '', f.provider, f.providerPubkey ?? '', f.client ?? '',
        f.evaluator ?? '', f.outcome, f.amount ?? '0', f.coinId ?? '', f.jobType ?? null, f.settledAt)
      .run();
    if (res.meta.changes > 0) added++;
  }
  return added;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST',
          'access-control-allow-headers': 'content-type, authorization',
        },
      });
    }

    if (url.pathname === '/health') return json({ ok: true });

    // Ingest: rail-side writer only
    if (url.pathname === '/facts' && req.method === 'POST') {
      if (req.headers.get('authorization') !== `Bearer ${env.INDEXER_INGEST_SECRET}`) {
        return json({ error: 'unauthorized' }, 401);
      }
      const body = await req.json().catch(() => null) as { facts?: ReputationFact[] } | ReputationFact | null;
      const facts = Array.isArray(body) ? body : Array.isArray(body?.facts) ? body.facts : body ? [body as ReputationFact] : [];
      const added = await insertFacts(env.DB, facts);
      return json({ ok: true, received: facts.length, added });
    }

    if (url.pathname === '/facts') {
      return json({ facts: await allFacts(env.DB, 100) });
    }

    if (url.pathname === '/reputation') {
      // leaderboard over up to 1000 most recent facts (matches daemon semantics at current scale)
      const facts = await allFacts(env.DB, 1000);
      const byAgent = new Map<string, ReputationFact[]>();
      for (const f of facts) {
        const list = byAgent.get(f.provider) ?? [];
        list.push(f);
        byAgent.set(f.provider, list);
      }
      const leaderboard = [...byAgent.entries()]
        .map(([agent, fs]) => computeReputation(agent, fs))
        .sort((a, b) => b.settledCount - a.settledCount || b.successRate - a.successRate)
        .slice(0, 50);
      return json({ leaderboard });
    }

    if (url.pathname.startsWith('/reputation/')) {
      const agent = decodeURIComponent(url.pathname.slice('/reputation/'.length));
      const { results } = await env.DB
        .prepare(`SELECT ${FACT_COLS} FROM facts WHERE provider = ? OR providerPubkey = ? ORDER BY settledAt DESC`)
        .bind(agent, agent)
        .all<ReputationFact>();
      if (!results || results.length === 0) return json({ error: 'unknown agent' }, 404);
      return json(computeReputation(agent, results));
    }

    return json({ error: 'not found' }, 404);
  },
};
