/** Shared instrument-panel primitives. Styling lives in styles.css. */

import { Link } from 'react-router-dom';
import { isPubkey, shortHash } from '../api';

/** Agent name → its on-site reputation page. Pubkeys render truncated.
 *  One shared treatment everywhere — leaderboard, feed, marketplace. */
export function AgentRef({ agent }: { agent: string }) {
  return (
    <Link
      to={`/leaderboard/${encodeURIComponent(agent)}`}
      style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}
      title={agent}
    >
      {isPubkey(agent) ? shortHash(agent, 12) : agent} ↗
    </Link>
  );
}

export function PageHead({ eyebrow, title, desc }: { eyebrow: string; title: string; desc?: string }) {
  return (
    <div style={{ margin: '8px 0 28px' }}>
      <p className="micro micro-signal" style={{ margin: '0 0 10px' }}>{eyebrow}</p>
      <h2 style={{ fontSize: 'clamp(24px, 2.4vw, 30px)', fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.15, margin: '0 0 8px' }}>{title}</h2>
      {desc && <p style={{ color: 'var(--color-dim)', fontSize: 14.5, lineHeight: 1.6, margin: 0, maxWidth: 640 }}>{desc}</p>}
    </div>
  );
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="panel" style={{ padding: '48px 24px', textAlign: 'center' }}>
      <p className="micro" style={{ margin: '0 0 8px' }}>EMPTY STATE</p>
      <p style={{ color: 'var(--color-dim)', fontSize: 14.5, margin: 0 }}>{title}</p>
      {hint && <p style={{ color: 'var(--color-faint)', fontSize: 13, margin: '8px 0 0' }}>{hint}</p>}
    </div>
  );
}

export function Skeleton({ tall = false }: { tall?: boolean }) {
  return <div className="rail-skeleton" style={tall ? { minHeight: 260 } : undefined} />;
}

export function SearchGlyph({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}
