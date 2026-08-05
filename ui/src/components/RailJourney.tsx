import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

/**
 * RailJourney — the landing page's authored moment. A glowing packet descends
 * the protocol rail as you scroll, igniting each station in turn and stamping
 * the settlement receipt at the terminus. Scroll-scrubbed (GSAP ScrollTrigger),
 * transforms + opacity only for 60fps. Without JS motion (reduced-motion or no
 * GSAP) every station renders fully lit — the CSS default IS the lit state;
 * the effect only "arms" the dimmed pre-state once the scrub is live.
 */
export default function RailJourney({ stations }: { stations: Array<readonly [string, string]> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const packRef = useRef<HTMLDivElement>(null);
  const stampRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Array<HTMLDivElement | null>>([]);
  const stationRefs = useRef<Array<HTMLDivElement | null>>([]);
  const receiptRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const rows = [...stationRefs.current, receiptRef.current].filter(Boolean) as HTMLDivElement[];

    // reduced motion: journey fully lit, no scrub, no packet
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let ctx: gsap.Context | null = null;
    let resizeT: ReturnType<typeof setTimeout> | null = null;

    const build = () => {
      ctx?.revert();
      ctx = gsap.context(() => {
        root.classList.add('rj-armed');
        const rootBox = root.getBoundingClientRect();
        const nodes = nodeRefs.current.filter(Boolean) as HTMLDivElement[];
        const ys = nodes.map((n) => {
          const b = n.getBoundingClientRect();
          return b.top - rootBox.top + b.height / 2;
        });
        const startY = ys[0];
        const dist = Math.max(1, ys[ys.length - 1] - startY);

        const line = lineRef.current!;
        line.style.top = `${startY}px`;
        line.style.height = `${dist}px`;

        const activate = (p: number) => {
          const y = p * dist;
          rows.forEach((el, i) => el.classList.toggle('rj-live', y >= ys[i] - startY - 6));
        };

        const tl = gsap.timeline({
          defaults: { ease: 'none' },
          scrollTrigger: {
            trigger: root,
            start: 'top 65%',
            end: 'bottom 62%',
            scrub: 0.6,
            onUpdate: (self) => activate(self.progress),
          },
        });
        tl.fromTo(packRef.current, { y: 0 }, { y: dist }, 0);
        tl.fromTo(fillRef.current, { scaleY: 0 }, { scaleY: 1 }, 0);
        tl.fromTo(
          stampRef.current,
          { scale: 2.4, opacity: 0, rotate: -16 },
          { scale: 1, opacity: 1, rotate: -8, duration: 0.1, ease: 'power4.out' },
          0.9,
        );
        activate(0);
      }, root);
    };

    build();
    const onResize = () => {
      if (resizeT) clearTimeout(resizeT);
      resizeT = setTimeout(build, 200);
    };
    window.addEventListener('resize', onResize);
    document.fonts?.ready.then(() => ScrollTrigger.refresh()).catch(() => {});

    return () => {
      window.removeEventListener('resize', onResize);
      if (resizeT) clearTimeout(resizeT);
      ctx?.revert();
    };
  }, [stations]);

  return (
    <div ref={rootRef} className="rj-root">
      <div ref={lineRef} className="rj-line" aria-hidden="true">
        <div ref={fillRef} className="rj-fill" />
        <div ref={packRef} className="rj-pack">
          <div className="rj-tail" />
          <div className="rj-gem" />
        </div>
      </div>

      {stations.map(([name, body], i) => (
        <div className="rj-station" key={name} ref={(el) => { stationRefs.current[i] = el; }}>
          <div className="rj-node" ref={(el) => { nodeRefs.current[i] = el; }} aria-hidden="true" />
          <div className="rj-card">
            <div className="rj-card-in">
              <p className="micro pixel-font" style={{ margin: '0 0 14px', color: 'var(--color-signal-dim)', fontSize: 16 }}>
                station {String(i + 1).padStart(2, '0')}
              </p>
              <h3 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 10px', fontFamily: 'var(--font-mono)', letterSpacing: '0.02em' }}>
                {name}
              </h3>
              <p style={{ color: 'var(--color-dim)', fontSize: 13.5, lineHeight: 1.65, margin: 0 }}>{body}</p>
            </div>
          </div>
        </div>
      ))}

      {/* terminus — the artifact every journey ends in */}
      <div className="rj-station" ref={receiptRef}>
        <div className="rj-node" ref={(el) => { nodeRefs.current[stations.length] = el; }} aria-hidden="true" />
        <div className="rj-card rj-receipt">
          <div className="rj-card-in">
            <p className="micro pixel-font" style={{ margin: '0 0 16px', color: 'var(--color-signal-dim)', fontSize: 16 }}>terminus</p>
            <div>
              {([
                ['artifact', 'settlement receipt'],
                ['signed by', 'escrow daemon'],
                ['attested by', 'independent evaluator'],
                ['broadcast to', 'indexer · client · provider'],
                ['verifiable by', 'anyone'],
              ] as Array<[string, string]>).map(([k, v]) => (
                <div key={k} className="rj-receipt-row">
                  <span className="micro">{k}</span>
                  <span className="num">{v}</span>
                </div>
              ))}
            </div>
          </div>
          <div ref={stampRef} className="rj-stamp" aria-hidden="true">verified</div>
        </div>
      </div>
    </div>
  );
}
