/**
 * OfficeHud — pixtuoid-style floating status panel (his top-left
 * "pixtuoid v0.16.0 · ●2 work ○6 idle" box), pinned to the viewport corner
 * over the office canvas. Portal-mounted so the page-in transform can't trap
 * it; pointer-events none so it never blocks clicks.
 */
import { createPortal } from 'react-dom';

const DAEMONS = ['provider', 'evaluator', 'escrow', 'indexer'];

export function OfficeHud() {
  return createPortal(
    <div style={{ position: 'fixed', top: 66, right: 14, zIndex: 2, pointerEvents: 'none', textAlign: 'left' }}>
      <div
        className="glass pixel-font"
        style={{ padding: '8px 14px 9px', border: '1px solid var(--color-line)', fontSize: 17, lineHeight: 1.25 }}
      >
        <div style={{ color: 'var(--color-text)' }}>
          <span style={{ color: 'var(--color-signal)' }}>litsettle</span> settlement rail
        </div>
        <div style={{ color: 'var(--color-dim)', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {DAEMONS.map((d) => (
            <span key={d}>
              <span style={{ color: 'var(--color-ok)' }}>●</span> {d}
            </span>
          ))}
        </div>
        <div style={{ color: 'var(--color-dim)' }}>litvm liteforge</div>
      </div>
    </div>,
    document.body,
  );
}
