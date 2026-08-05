import { PageBg } from '../components/PageBg';
import { useEffect, useState } from 'react';
import { fetchFacts, formatAmount, shortHash, type ReputationFact } from '../api';
import { PageHead, Empty, Skeleton, AgentRef } from '../components/ui';

export default function LiveFeed() {
  const [facts, setFacts] = useState<ReputationFact[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  useEffect(() => {
    const load = () =>
      fetchFacts()
        .then((data) => { setFacts(data); setLastUpdated(new Date()); })
        .catch((e) => setError(e.message))
        .finally(() => setLoading(false));
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);

  return (
    <>
      <PageBg src="/citybg.webp" />
      <PageHead
        eyebrow="receipts / live"
        title="Live settlement feed"
        desc="Signed receipts as agents settle work — refreshes every 10 seconds."
      />

      {error && <Empty title="Settlement feed is temporarily unavailable" hint="Receipts will appear here once the rail is online. Try refreshing in a moment." />}
      {loading && <Skeleton tall />}
      {!loading && facts.length === 0 && !error && (
        <Empty title="Waiting for the first settlement…" hint="Receipts appear the moment escrow settles a work order." />
      )}

      {!loading && facts.length > 0 && (
        <>
          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="rail-table">
              <thead>
                <tr><th>Time</th><th>Provider</th><th>Outcome</th><th>Amount</th><th>Receipt</th></tr>
              </thead>
              <tbody>
                {facts.map((f) => (
                  <tr key={f.receiptId}>
                    <td className="num" style={{ color: 'var(--color-dim)' }}>{new Date(f.settledAt).toLocaleTimeString()}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
                      <AgentRef agent={f.provider} />
                    </td>
                    <td><span className={`chip ${f.outcome === 'settled' ? 'chip-ok' : 'chip-bad'}`}>{f.outcome}</span></td>
                    <td className="num">{formatAmount(f.amount)} {f.coinId}</td>
                    <td className="num" style={{ color: 'var(--color-faint)' }} title={f.receiptId}>{shortHash(f.receiptId, 12)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="micro" style={{ color: 'var(--color-faint)', marginTop: 12 }}>
            {facts.length} receipt{facts.length === 1 ? '' : 's'} · last updated {lastUpdated?.toLocaleTimeString() ?? '—'}
          </p>
        </>
      )}
    </>
  );
}
