/**
 * RailTicker — thin pinned status bar at the viewport bottom, streaming REAL
 * settlements from the reputation indexer (pixtuoid's bottom ticker is
 * theater; ours is live rail data). Rotates the latest facts every 4s.
 * Portal-mounted, pointer-events none.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchFacts, formatAmount, shortHash } from '../api';

interface Fact {
  requestId?: string;
  outcome?: string;
  client?: string;
  provider?: string;
  amount?: string;
  coinId?: string;
  settledAt?: number;
}

export function RailTicker() {
  const [facts, setFacts] = useState<Fact[]>([]);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    let stop = false;
    async function poll() {
      try {
        const data = await fetchFacts();
        if (!stop) setFacts(data.slice(-6).reverse());
      } catch { /* indexer unreachable — keep old facts */ }
    }
    void poll();
    const t = setInterval(poll, 20_000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  useEffect(() => {
    if (facts.length < 2) return;
    // reduced motion: pin the latest receipt instead of rotating every 4s
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % facts.length), 4000);
    return () => clearInterval(t);
  }, [facts.length]);

  const f = facts[idx % Math.max(facts.length, 1)];
  const line = f
    ? `${f.outcome ?? '?'} · ${f.client ?? '?'} → ${f.provider ?? '?'} · ${f.amount ? formatAmount(f.amount) : '?'} ${f.coinId ?? ''} · req ${f.requestId ? shortHash(f.requestId, 8) : '?'}`
    : 'waiting for the next settlement…';

  return createPortal(
    <div
      className="pixel-font"
      style={{
        position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 2, pointerEvents: 'none',
        background: 'rgba(6, 8, 11, 0.82)', borderTop: '1px solid var(--color-line)',
        padding: '4px 14px 5px', fontSize: 16, color: 'var(--color-dim)',
        display: 'flex', gap: 10, alignItems: 'center', whiteSpace: 'nowrap', overflow: 'hidden',
      }}
    >
      <span className="cursor-blink" style={{ color: 'var(--color-ok)' }}>●</span>
      <span style={{ color: 'var(--color-signal)' }}>live</span>
      <span style={{ textOverflow: 'ellipsis', overflow: 'hidden' }}>{line}</span>
    </div>,
    document.body,
  );
}
