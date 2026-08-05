import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';

/**
 * SETTLEMENT RAIL — the signature visual.
 * A payment packet travels the settlement path: client → mandate gate →
 * escrow lock → evaluator → settlement. Drawn as an instrument diagram,
 * animated once per loop, quiet everywhere else. Honors reduced motion.
 */

interface Station {
  key: string;
  label: string;
  readout: string;
}

const STATIONS: Station[] = [
  { key: 'CLIENT', label: 'work order', readout: 'work order composed → encrypted NIP-17 DM to provider' },
  { key: 'GATE', label: 'mandate', readout: 'mandate check · spend ≤ policy · evaluator whitelisted → ALLOWED' },
  { key: 'ESCROW', label: 'lock', readout: 'payment locked → zkLTC held by the escrow contract on LitVM' },
  { key: 'EVAL', label: 're-execute', readout: 'evaluator re-runs job · spec/steps/output hashes match → attested' },
  { key: 'SETTLE', label: 'settle', readout: 'zkLTC released to provider · settlement receipt signed + broadcast' },
];

const X0 = 110;
const XSTEP = 245;
const RAIL_Y = 128;
const BOX_W = 150;
const BOX_H = 62;

const stationX = (i: number) => X0 + i * XSTEP;

export default function Rail() {
  const packetRef = useRef<SVGGElement>(null);
  const glowRef = useRef<SVGRectElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [cycle, setCycle] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setActive(STATIONS.length - 1);
      return;
    }
    const ctx = gsap.context(() => {
      const packet = packetRef.current!;
      const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.4 });

      tl.call(() => setActive(0));
      tl.set(packet, { x: 0, opacity: 1 });

      for (let i = 1; i < STATIONS.length; i++) {
        tl.to({}, { duration: 1.0 }); // dwell at station
        tl.to(packet, { x: i * XSTEP, duration: 1.05, ease: 'power2.inOut' });
        tl.call(() => setActive(i));
      }

      // settlement flash, then reset
      tl.to(glowRef.current, { opacity: 0.85, duration: 0.18 });
      tl.to(glowRef.current, { opacity: 0, duration: 0.6 });
      tl.to({}, { duration: 0.9 });
      tl.to(packet, { opacity: 0, duration: 0.35 });
      tl.call(() => setCycle((c) => c + 1));
    }, rootRef);
    return () => ctx.revert();
  }, []);

  return (
    <div ref={rootRef} className="panel panel-ticks" style={{ background: 'var(--color-ink)' }}>
      <svg viewBox="0 0 1200 300" width="100%" role="img"
        aria-label="Animated diagram of a LitSettle settlement traveling from client through mandate gate, escrow and evaluator to settlement">
        <defs>
          <filter id="rail-glow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="6" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
          <pattern id="rail-dots" width="28" height="28" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="#1d2530" />
          </pattern>
        </defs>

        <rect x="0" y="0" width="1200" height="300" fill="url(#rail-dots)" opacity="0.5" />

        <text x="48" y="42" className="rail-svg-micro" fill="#55606d"
          fontFamily="IBM Plex Mono, monospace" fontSize="11" letterSpacing="2">
          RAIL/01 — LIVE SETTLEMENT PATH · LITVM LITEFORGE
        </text>
        <text x="1152" y="42" textAnchor="end" fill="#1A616E"
          fontFamily="IBM Plex Mono, monospace" fontSize="11" letterSpacing="2">
          CYCLE {String(cycle + 1).padStart(3, '0')}
        </text>

        {/* the rail */}
        <line x1="60" y1={RAIL_Y} x2="1140" y2={RAIL_Y} stroke="#1d2530" strokeWidth="1" />
        <line x1="60" y1={RAIL_Y} x2={stationX(active)} y2={RAIL_Y} stroke="#1A616E" strokeWidth="1"
          style={{ transition: 'all 0.9s cubic-bezier(0.65, 0, 0.35, 1)' }} />

        {/* stations */}
        {STATIONS.map((s, i) => {
          const cx = stationX(i);
          const on = i <= active;
          return (
            <g key={s.key}>
              <rect x={cx - BOX_W / 2} y={RAIL_Y - BOX_H / 2} width={BOX_W} height={BOX_H}
                fill={on ? '#0e1218' : '#0a0c10'}
                stroke={i === active ? '#64BFD3' : on ? '#2b3644' : '#1d2530'}
                strokeWidth={i === active ? 1.5 : 1}
                style={{ transition: 'stroke 0.4s ease, fill 0.4s ease' }} />
              {/* corner ticks */}
              <path d={`M ${cx - BOX_W / 2} ${RAIL_Y - BOX_H / 2 + 8} v -8 h 8`}
                stroke={on ? '#64BFD3' : '#2b3644'} fill="none" strokeWidth="1" />
              <path d={`M ${cx + BOX_W / 2} ${RAIL_Y + BOX_H / 2 - 8} v 8 h -8`}
                stroke={on ? '#64BFD3' : '#2b3644'} fill="none" strokeWidth="1" />
              <text x={cx} y={RAIL_Y - 6} textAnchor="middle"
                fill={on ? '#e8edf2' : '#55606d'}
                fontFamily="IBM Plex Mono, monospace" fontSize="13" fontWeight="600" letterSpacing="2">
                {s.key}
              </text>
              <text x={cx} y={RAIL_Y + 16} textAnchor="middle"
                fill={i === active ? '#64BFD3' : '#55606d'}
                fontFamily="IBM Plex Mono, monospace" fontSize="10" letterSpacing="1.5">
                {s.label.toUpperCase()}
              </text>
              {i < STATIONS.length - 1 && (
                <text x={cx + XSTEP / 2} y={RAIL_Y - 22} textAnchor="middle"
                  fill={i < active ? '#1A616E' : '#2b3644'}
                  fontFamily="IBM Plex Mono, monospace" fontSize="12">
                  →
                </text>
              )}
              {/* status node under the box */}
              <circle cx={cx} cy={RAIL_Y + BOX_H / 2 + 22} r="3"
                fill={on ? '#64BFD3' : '#1d2530'} style={{ transition: 'fill 0.4s ease' }} />
            </g>
          );
        })}

        {/* settlement flash */}
        <rect ref={glowRef} x={stationX(4) - BOX_W / 2} y={RAIL_Y - BOX_H / 2}
          width={BOX_W} height={BOX_H} fill="#64BFD3" opacity="0" />

        {/* the packet */}
        <g ref={packetRef} filter="url(#rail-glow)">
          <rect x={stationX(0) - 7} y={RAIL_Y - 7} width="14" height="14"
            transform={`rotate(45 ${stationX(0)} ${RAIL_Y})`}
            fill="#64BFD3" />
        </g>

        {/* readout */}
        <g>
          <line x1="48" y1="228" x2="1152" y2="228" stroke="#1d2530" strokeWidth="1" />
          <text x="48" y="256" fill="#1A616E"
            fontFamily="IBM Plex Mono, monospace" fontSize="11" letterSpacing="2">
            {String(active + 1).padStart(2, '0')}/{String(STATIONS.length).padStart(2, '0')} · {STATIONS[active].key}
          </text>
          <text x="48" y="278" fill="#8a97a5"
            fontFamily="IBM Plex Mono, monospace" fontSize="12.5" letterSpacing="0.5">
            {STATIONS[active].readout}
          </text>
          <rect x={48 + STATIONS[active].readout.length * 7.6 + 8} y="267" width="8" height="14"
            fill="#64BFD3" className="cursor-blink" />
        </g>
      </svg>
    </div>
  );
}
