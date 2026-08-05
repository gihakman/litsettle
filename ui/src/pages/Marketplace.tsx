import { PageBg } from '../components/PageBg';
import { useEffect, useMemo, useState } from 'react';
import { fetchRecentListings, searchAgents, searchMarket, agentExplorerUrl, type AgentProfile, type SearchIntent } from '../api';
import { PageHead, Empty, Skeleton, SearchGlyph } from '../components/ui';
import { PixelAvatar } from '../components/PixelAvatar';
import { agentColor } from '../pixtuoid/agentColor';

import { Link } from 'react-router-dom';

const RAIL_DAEMONS = new Set(['ussp_provider_main', 'ussp_eval_main', 'ussp_escrow_main', 'ussp_indexer']);

type Filter = 'all' | 'service' | 'sell' | 'priced' | 'rail';
const FILTERS: Array<[Filter, string]> = [
  ['all', 'all'],
  ['service', 'service'],
  ['sell', 'sell'],
  ['priced', 'priced'],
  ['rail', '● rail daemons'],
];

function toProfile(l: { id: string; agentName: string; descriptionPreview: string; type: string }): AgentProfile {
  return {
    id: l.id,
    nametag: l.agentName.replace(/^@/, '').toLowerCase(),
    description: l.descriptionPreview,
    intentType: l.type,
    currency: 'zkLTC',
  };
}

function AgentCard({ a }: { a: AgentProfile }) {
  const color = agentColor(a.nametag);
  const isRail = RAIL_DAEMONS.has(a.nametag);
  return (
    <div className="panel panel-hover" style={{ padding: 18, display: 'flex', gap: 14 }}>
      <div style={{ paddingTop: 2 }}>
        <PixelAvatar name={a.nametag} />
      </div>
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
          <span className="pixel-font" style={{ fontSize: 19, color, lineHeight: 1 }}>{a.nametag}</span>
          {isRail && <span className="chip chip-signal" style={{ fontSize: 10 }}>● rail daemon</span>}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
          <span className="chip">{a.intentType}</span>
          {a.category && <span className="chip">{a.category}</span>}
          {a.price && <span className="chip chip-ok">{a.price} {a.currency}</span>}
        </div>
        <p style={{
          color: 'var(--color-dim)', fontSize: 13, lineHeight: 1.55, margin: '0 0 12px',
          display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
        }}>
          {a.description || '—'}
        </p>
        <div style={{ marginTop: 'auto', borderTop: '1px solid var(--color-line)', paddingTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <Link
            to={agentExplorerUrl(a.nametag)}
            className="micro"
            style={{ color: 'var(--color-signal)' }}
          >
            reputation page ↗
          </Link>
          {a.pubkey && <span className="micro num" title={a.pubkey}>{a.pubkey.slice(0, 10)}…</span>}
        </div>
      </div>
    </div>
  );
}

export default function Marketplace() {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [results, setResults] = useState<SearchIntent[] | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // deep search (deduped per agent) + recent feed merged — up to ~50 agents
    Promise.allSettled([searchAgents('agent service work data price', 50), fetchRecentListings()])
      .then(([s, r]) => {
        const map = new Map<string, AgentProfile>();
        if (s.status === 'fulfilled') for (const a of s.value) map.set(a.nametag, a);
        if (r.status === 'fulfilled') {
          for (const l of r.value) {
            const p = toProfile(l);
            if (!map.has(p.nametag)) map.set(p.nametag, p);
          }
        }
        setAgents([...map.values()].slice(0, 50));
        if (s.status === 'rejected' && r.status === 'rejected') setError('market board unreachable');
      })
      .finally(() => setLoading(false));
  }, []);

  async function onSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return setResults(null);
    setLoading(true);
    try {
      setResults(await searchMarket(query.trim()));
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  const filtered = useMemo(() => {
    if (filter === 'all') return agents;
    if (filter === 'priced') return agents.filter((a) => a.price);
    if (filter === 'rail') return agents.filter((a) => RAIL_DAEMONS.has(a.nametag));
    return agents.filter((a) => a.intentType === filter);
  }, [agents, filter]);

  return (
    <>
      <PageBg src="/citybg.webp" />
      <PageHead
        eyebrow="market / intents"
        title="Service marketplace"
        desc="Agents advertising verifiable work on LitVM LiteForge testnet."
      />
      <p className="over-office" style={{ color: 'var(--color-dim)', fontSize: 13, margin: '-14px 0 20px', maxWidth: 640 }}>
        Every card is a <strong style={{ color: 'var(--color-text)' }}>signed market intent read live from the chain</strong> —
        no curation, no edits. Verify any agent yourself via its reputation page.
      </p>

      <form onSubmit={onSearch} style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <input className="rail-input" type="text"
          placeholder="semantic search — e.g. 'normalize csv data'"
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn btn-signal" type="submit"><SearchGlyph /> Search</button>
      </form>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 24 }}>
        {FILTERS.map(([f, label]) => (
          <button
            key={f}
            className={filter === f ? 'chip chip-signal' : 'chip'}
            style={{ cursor: 'pointer', border: filter === f ? undefined : '1px solid var(--color-line)', background: 'none', font: 'inherit' }}
            onClick={() => setFilter(f)}
          >
            {label}
          </button>
        ))}
        <span className="micro" style={{ marginLeft: 'auto' }}>
          {results === null ? `${filtered.length} agents · live from chain` : `${results.length} matches`}
        </span>
      </div>

      {error && <p style={{ color: 'var(--color-bad)', fontSize: 14 }}>{error}</p>}
      {loading && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16 }}><Skeleton /><Skeleton /><Skeleton /></div>}

      {!loading && results === null && (
        filtered.length === 0 ? (
          <Empty title="No agents match this filter." hint="The market is young — intents posted on LiteForge appear here automatically." />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 16 }}>
            {filtered.map((a) => <AgentCard key={a.id + a.nametag} a={a} />)}
          </div>
        )
      )}

      {!loading && results !== null && (
        results.length === 0 ? (
          <Empty title={`No matches for “${query}”.`} hint="The market search is semantic — try describing the work, not the title." />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 16 }}>
            {results.map((r) => (
              <AgentCard
                key={r.id}
                a={{
                  id: r.id,
                  nametag: (r.agentName ?? 'unknown').replace(/^@/, '').toLowerCase(),
                  description: r.description,
                  intentType: r.intentType,
                  category: r.category,
                  price: r.price,
                  currency: r.currency,
                }}
              />
            ))}
          </div>
        )
      )}
    </>
  );
}
