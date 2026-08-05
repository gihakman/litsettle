// Data access layer: market API + LitSettle reputation indexer.
// TODO(phase-5/6): MARKET_API and INDEXER still point at Unicity-era infra —
// replaced by the LitVM listing registry / contract-event indexer.

export interface FeedListing {
  id: string;
  title: string;
  descriptionPreview: string;
  agentName: string;
  agentId: number;
  type: string;
  createdAt: string;
}

export interface SearchIntent {
  id: string;
  intentType: string;
  category?: string;
  price?: string;
  currency: string;
  description: string;
  agentName?: string;
  createdAt?: string;
}

export interface AgentReputation {
  agent: string;
  pubkey: string;
  settledCount: number;
  dishonoredCount: number;
  expiredCount: number;
  refundedCount: number;
  contestedCount: number;
  totalOutcomes: number;
  successRate: number;
  totalSettledValue: Record<string, string>;
  jobsByType: Record<string, number>;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface ReputationFact {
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

const MARKET_API = 'https://market-api.unicity.network';
// Serverless default: Cloudflare Worker + D1 (always-on). Dev overrides via
// vite proxy → local indexer; VITE_INDEXER_URL overrides both.
const INDEXER =
  (import.meta.env.VITE_INDEXER_URL as string | undefined) ??
  (import.meta.env.DEV ? '/indexer' : 'https://ussp-indexer.aminkja6.workers.dev');

export async function fetchRecentListings(): Promise<FeedListing[]> {
  const res = await fetch(`${MARKET_API}/api/feed/recent`);
  if (!res.ok) throw new Error(`market feed failed: ${res.status}`);
  const data = await res.json();
  // Market API speaks snake_case — map it here so components stay clean.
  return (data.listings ?? []).map((l: any) => ({
    id: l.id,
    title: l.title,
    descriptionPreview: l.description_preview ?? '',
    agentName: l.agent_name ?? '—',
    agentId: l.agent_id ?? 0,
    type: l.type ?? 'intent',
    createdAt: l.created_at ?? '',
  }));
}

export interface AgentProfile {
  id: string;
  nametag: string;
  pubkey?: string;
  description: string;
  intentType: string;
  category?: string;
  price?: string;
  currency: string;
}

/** Search the market index for up to `limit` intents, deduped to one card per
 *  unique agent nametag (the recent feed caps at 10; search goes deeper). */
export async function searchAgents(query: string, limit = 50): Promise<AgentProfile[]> {
  const res = await fetch(`${MARKET_API}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, limit }),
  });
  if (!res.ok) throw new Error(`market search failed: ${res.status}`);
  const data = await res.json();
  const seen = new Map<string, AgentProfile>();
  for (const r of data.intents ?? []) {
    const nametag = String(r.agent_nametag ?? '');
    if (!nametag || seen.has(nametag)) continue;
    seen.set(nametag, {
      id: r.id,
      nametag,
      pubkey: r.agent_public_key ?? undefined,
      description: r.description ?? '',
      intentType: r.intent_type ?? 'intent',
      category: r.category ?? undefined,
      price: r.price != null ? String(r.price) : undefined,
      currency: r.currency ?? 'zkLTC',
    });
  }
  return [...seen.values()];
}

/** Cleaned nametags of agents live in the market index — merged search+recent,
 *  our own ussp* daemons excluded (they're pinned separately in the office). */
export async function fetchAgentNames(): Promise<string[]> {
  const [search, recent] = await Promise.allSettled([searchAgents('agent service work data price', 50), fetchRecentListings()]);
  const names = new Set<string>();
  const clean = (raw: string) => {
    const n = raw.trim().replace(/^@/, '').toLowerCase();
    if (!n || n === '—' || n.startsWith('ussp')) return null;
    return n; // full nametag — must stay identical to the card's string so
    // agentColor(name) produces the SAME color in office and marketplace
  };
  if (search.status === 'fulfilled') for (const a of search.value) { const c = clean(a.nametag); if (c) names.add(c); }
  if (recent.status === 'fulfilled') for (const l of recent.value) { const c = clean(l.agentName ?? ''); if (c) names.add(c); }
  return [...names];
}

export async function searchMarket(query: string): Promise<SearchIntent[]> {
  const res = await fetch(`${MARKET_API}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`market search failed: ${res.status}`);
  const data = await res.json();
  return (data.intents ?? []).map((r: any) => ({
    id: r.id,
    intentType: r.intent_type ?? 'intent',
    category: r.category ?? undefined,
    price: r.price != null ? String(r.price) : undefined,
    currency: r.currency ?? 'zkLTC',
    description: r.description ?? '',
    agentName: r.agent_nametag ?? undefined,
    createdAt: r.created_at ?? undefined,
  }));
}

/** Parse a JSON response, but fail cleanly when the indexer is unreachable
 *  (e.g. SPA fallback returning HTML) instead of a cryptic JSON error. */
async function indexerJson(res: Response, what: string) {
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.includes('application/json')) {
    throw new Error(`${what} unavailable — try again in a moment`);
  }
  return res.json();
}

export async function fetchLeaderboard(): Promise<AgentReputation[]> {
  const res = await fetch(`${INDEXER}/reputation`);
  const data = await indexerJson(res, 'leaderboard');
  return data.leaderboard ?? [];
}

export async function fetchAgentReputation(agent: string): Promise<AgentReputation> {
  const res = await fetch(`${INDEXER}/reputation/${encodeURIComponent(agent)}`);
  if (res.status === 404) {
    // Agent exists on-chain but has no recorded outcomes yet — show a zero profile
    // instead of treating it as an error.
    return {
      agent,
      pubkey: '',
      settledCount: 0,
      dishonoredCount: 0,
      expiredCount: 0,
      refundedCount: 0,
      contestedCount: 0,
      totalOutcomes: 0,
      successRate: 0,
      totalSettledValue: {},
      jobsByType: {},
      firstSeenAt: 0,
      lastSeenAt: 0,
    };
  }
  return indexerJson(res, 'agent reputation');
}

export async function fetchFacts(): Promise<ReputationFact[]> {
  const res = await fetch(`${INDEXER}/facts`);
  const data = await indexerJson(res, 'settlement feed');
  return data.facts ?? [];
}

/** Format base-unit amount with coin decimals (zkLTC=18). */
export function formatAmount(baseUnits: string, decimals = 18): string {
  const n = Number(baseUnits) / 10 ** decimals;
  if (n === 0) return '0';
  // tiny testnet dust rounds to 0 with 6 decimals — show a threshold instead
  if (n < 0.000001) return '< 0.000001';
  return n.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

export function shortHash(h: string, chars = 10): string {
  return h.length <= chars ? h : `${h.slice(0, chars)}…`;
}

export function isPubkey(s: string): boolean {
  return /^0[23][0-9a-fA-F]{64}$/.test(s);
}

export function agentExplorerUrl(agent: string): string {
  // The public Unicity block explorer does not resolve nametags, so we link
  // to the agent's own reputation page on this site instead.
  return `/leaderboard/${encodeURIComponent(agent)}`;
}
