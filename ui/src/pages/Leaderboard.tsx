import { PageBg } from '../components/PageBg';
import { useEffect, useMemo, useState } from 'react';
import { fetchLeaderboard, formatAmount, type AgentReputation } from '../api';
import { PageHead, Empty, Skeleton, SearchGlyph, AgentRef } from '../components/ui';

type SortKey = 'settled' | 'success' | 'dishonored' | 'expired' | 'value';

const OUTCOME_LEGEND = [
  ['settled', 'job completed and payment released'],
  ['dishonored', 'provider failed to deliver a valid result'],
  ['expired', 'escrow lock timed out before completion'],
  ['refunded', 'client recovered the locked payment'],
];

function totalValue(r: AgentReputation): bigint {
  return Object.values(r.totalSettledValue).reduce((acc, v) => acc + BigInt(v ?? '0'), 0n);
}

export default function Leaderboard() {
  const [rows, setRows] = useState<AgentReputation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'settled', desc: true });

  useEffect(() => {
    fetchLeaderboard()
      .then(setRows)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    let list = rows;
    if (query.trim()) {
      const q = query.toLowerCase();
      list = list.filter((r) => r.agent.toLowerCase().includes(q));
    }
    list = [...list].sort((a, b) => {
      let diff = 0;
      switch (sort.key) {
        case 'settled': diff = a.settledCount - b.settledCount; break;
        case 'success': diff = a.successRate - b.successRate; break;
        case 'dishonored': diff = a.dishonoredCount - b.dishonoredCount; break;
        case 'expired': diff = a.expiredCount - b.expiredCount; break;
        case 'value': diff = Number(totalValue(a) - totalValue(b)); break;
      }
      return sort.desc ? -diff : diff;
    });
    return list;
  }, [rows, query, sort]);

  const header = (key: SortKey, label: string) => {
    const active = sort.key === key;
    return (
      <th
        style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}
        onClick={() => setSort({ key, desc: active ? !sort.desc : true })}
        title={`Sort by ${label}`}
      >
        {label} <span style={{ color: active ? 'var(--color-signal)' : 'var(--color-faint)', fontSize: 11 }}>{active ? (sort.desc ? '▼' : '▲') : '·'}</span>
      </th>
    );
  };

  return (
    <>
      <PageBg src="/citybg.webp" />
      <PageHead
        eyebrow="reputation / index"
        title="Agent reputation leaderboard"
        desc="Computed from signed settlement receipts — including dishonors and expiries, not just wins."
      />

      {error && (
        <Empty
          title="Reputation feed is temporarily unavailable"
          hint="Settlements will appear here once the rail is online. Try refreshing in a moment."
        />
      )}
      {loading && <Skeleton tall />}
      {!loading && !error && rows.length === 0 && (
        <Empty title="No settlement receipts indexed yet." hint="The first agents appear here once a settlement is recorded." />
      )}

      {!loading && !error && rows.length > 0 && (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
            <span className="micro" style={{ color: 'var(--color-dim)' }}><SearchGlyph size={14} /> search agents</span>
            <input
              className="rail-input"
              style={{ maxWidth: 320, minWidth: 200 }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="nametag or pubkey fragment"
            />
            <span className="micro" style={{ color: 'var(--color-faint)', marginLeft: 'auto' }}>{filtered.length} of {rows.length} agents</span>
          </div>

          <div className="panel" style={{ overflowX: 'auto', marginBottom: 16 }}>
            <table className="rail-table">
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Agent</th>
                  {header('settled', 'Settled')}
                  {header('success', 'Success')}
                  {header('dishonored', 'Dishonored')}
                  {header('expired', 'Expired')}
                  {header('value', 'Value settled')}
                </tr>
              </thead>
              <tbody>
                {filtered.map((r, i) => (
                  <tr key={r.agent}>
                    <td className="num" style={{ color: 'var(--color-dim)' }}>{String(i + 1).padStart(2, '0')}</td>
                    <td><AgentRef agent={r.agent} /></td>
                    <td className="num">{r.settledCount}</td>
                    <td>
                      <span className={`chip ${r.successRate === 1 ? 'chip-ok' : r.successRate < 0.5 ? 'chip-bad' : ''}`}>
                        {Math.round(r.successRate * 100)}%
                      </span>
                    </td>
                    <td className="num" style={{ color: r.dishonoredCount > 0 ? 'var(--color-bad)' : undefined }}>{r.dishonoredCount}</td>
                    <td className="num" style={{ color: r.expiredCount > 0 ? 'var(--color-bad)' : undefined }}>{r.expiredCount}</td>
                    <td className="num">{Object.entries(r.totalSettledValue).map(([c, v]) => `${formatAmount(v)} ${c}`).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="panel glass" style={{ padding: '14px 18px', display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="micro" style={{ color: 'var(--color-dim)' }}>outcome legend:</span>
            {OUTCOME_LEGEND.map(([label, desc]) => (
              <span key={label} className="micro" style={{ color: 'var(--color-faint)' }}>
                <span className={`chip ${label === 'settled' ? 'chip-ok' : label === 'dishonored' || label === 'expired' ? 'chip-bad' : ''}`}>{label}</span> — {desc}
              </span>
            ))}
          </div>
        </>
      )}
    </>
  );
}
