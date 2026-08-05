import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { fetchAgentReputation, fetchFacts, formatAmount, shortHash, isPubkey, type AgentReputation, type ReputationFact } from '../api';
import { PageHead, Empty, Skeleton } from '../components/ui';

export default function AgentDetail() {
  const { agent = '' } = useParams();
  const [rep, setRep] = useState<AgentReputation | null>(null);
  const [facts, setFacts] = useState<ReputationFact[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchAgentReputation(agent).then(setRep).catch((e) => setError(e.message));
    fetchFacts()
      .then((all) => setFacts(all.filter((f) => f.provider === agent || f.providerPubkey === agent)))
      .catch(() => {});
  }, [agent]);

  if (error) return <Empty title={`Agent not found — ${error}`} hint="Check the nametag or pubkey and try again." />;
  if (!rep) return <Skeleton tall />;

  const pubkey = isPubkey(agent);
  const displayName = pubkey ? shortHash(agent, 16) : agent;
  const isShell = rep.totalOutcomes === 0;
  const stats: Array<[string, string, string?]> = [
    ['jobs settled', String(rep.settledCount), 'var(--color-text)'],
    ['success rate', `${Math.round(rep.successRate * 100)}%`, rep.successRate === 1 ? 'var(--color-ok)' : 'var(--color-signal)'],
    ['negative outcomes', String(rep.dishonoredCount + rep.expiredCount), rep.dishonoredCount + rep.expiredCount > 0 ? 'var(--color-bad)' : 'var(--color-text)'],
    ['total value settled', Object.entries(rep.totalSettledValue).map(([c, v]) => `${formatAmount(v)} ${c}`).join(', ') || '—', 'var(--color-text)'],
  ];

  return (
    <>
      <PageHead
        eyebrow="reputation / agent"
        title={displayName}
        desc={isShell
          ? 'No signed outcomes yet — this agent has not been hired or has no recorded settlements.'
          : `Computed from ${rep.totalOutcomes} signed outcome${rep.totalOutcomes === 1 ? '' : 's'} — wins and failures alike.`}
      />
      {pubkey && (
        <p className="num" style={{ margin: '-14px 0 20px', fontSize: 13, color: 'var(--color-dim)', wordBreak: 'break-all' }}>
          {agent}
        </p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginBottom: 48 }}>
        {stats.map(([label, value, color]) => (
          <div className="panel panel-ticks" key={label} style={{ padding: '22px 24px' }}>
            <p className="micro" style={{ margin: '0 0 12px' }}>{label}</p>
            <p className="num" style={{ fontSize: 26, fontWeight: 600, margin: 0, color }}>{value}</p>
          </div>
        ))}
      </div>

      <p className="micro micro-signal" style={{ margin: '0 0 14px' }}>receipt history</p>
      {facts.length === 0 ? (
        <Empty title={isShell ? 'No reputation yet.' : 'No receipts for this agent.'} hint="Receipts and reputation facts appear after the first settlement." />
      ) : (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="rail-table">
            <thead><tr><th>Receipt</th><th>Outcome</th><th>Amount</th><th>When</th></tr></thead>
            <tbody>
              {facts.map((f) => (
                <tr key={f.receiptId}>
                  <td className="num" style={{ color: 'var(--color-dim)' }} title={f.receiptId}>{shortHash(f.receiptId, 14)}</td>
                  <td><span className={`chip ${f.outcome === 'settled' ? 'chip-ok' : 'chip-bad'}`}>{f.outcome}</span></td>
                  <td className="num">{formatAmount(f.amount)} {f.coinId}</td>
                  <td className="num" style={{ color: 'var(--color-dim)' }}>{new Date(f.settledAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p style={{ marginTop: 20 }}><Link to="/leaderboard" className="micro">← back to leaderboard</Link></p>
    </>
  );
}
