/**
 * PixelOffice — the LitSettle settlement rail as a living pixel-art office.
 *
 * The four production daemons appear as named characters at their desks:
 * provider + evaluator + indexer work (typing), escrow waits for locks.
 * Ambient life (walking, wandering, resting) comes free from the engine.
 *
 * Renderer, engine, sprites and layouts ported from pixel-agents
 * (https://github.com/pixel-agents-hq/pixel-agents) — MIT, (c) 2026 Pablo De Lucca.
 * The VS Code/Fastify transport was replaced with our asset loader + this host.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadPixelOfficeAssets } from './assetLoader.js';
import { OfficeState } from './office/engine/officeState.js';
import { startGameLoop } from './office/engine/gameLoop.js';
import { renderFrame } from './office/engine/renderer.js';
import { TILE_SIZE, type OfficeLayout } from './office/types.js';

interface DaemonSpec {
  id: number;
  nametag: string;
  palette: number;
  /** working = typing at desk; otherwise idle with a waiting bubble */
  work: boolean;
}

const DAEMONS: DaemonSpec[] = [
  { id: 1, nametag: 'ussp_provider_main', palette: 0, work: true },
  { id: 2, nametag: 'ussp_eval_main', palette: 1, work: true },
  { id: 3, nametag: 'ussp_escrow_main', palette: 2, work: false },
  { id: 4, nametag: 'ussp_indexer', palette: 3, work: true },
];

export function PixelOffice({
  height = 460,
  fixed = false,
  dim = 'linear-gradient(180deg, rgba(10,12,16,0.32) 0%, rgba(10,12,16,0.45) 45%, rgba(10,12,16,0.62) 78%, rgba(10,12,16,0.85) 100%)',
}: {
  height?: number | string;
  /** fixed: portal to document.body as a full-viewport backdrop (z-index:-1),
   *  escaping the page-in transform trap. height is ignored in fixed mode. */
  fixed?: boolean;
  /** CSS background over the office so text above stays readable (fixed mode) */
  dim?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    let observer: ResizeObserver | undefined;
    const timers: number[] = [];

    async function boot() {
      try {
        const layout = (await loadPixelOfficeAssets()) as OfficeLayout | null;
        if (cancelled) return;
        const canvas = canvasRef.current;
        const container = containerRef.current;
        if (!canvas || !container) return;

        const state = new OfficeState(layout ?? undefined);

        // spawn the four rail daemons — staggered matrix-materialize entrances
        DAEMONS.forEach((d, i) => {
          timers.push(
            window.setTimeout(
              () => {
                if (cancelled) return;
                state.addAgent(d.id, d.palette, 0, undefined, false, d.nametag);
                if (d.work) state.setAgentActive(d.id, true);
                else state.showWaitingBubble(d.id);
              },
              400 + i * 700,
            ),
          );
        });

        const mapW = state.getLayout().cols * TILE_SIZE;
        const mapH = state.getLayout().rows * TILE_SIZE;
        let zoom = 2;
        let panY = 0;

        const resize = () => {
          const rect = container.getBoundingClientRect();
          const dpr = window.devicePixelRatio || 1;
          canvas.width = Math.round(rect.width * dpr);
          canvas.height = Math.round(rect.height * dpr);
          canvas.style.width = `${rect.width}px`;
          canvas.style.height = `${rect.height}px`;
          // full-bleed: office spans edge to edge, anchored to the top of the
          // band (starts right at the hero's closing line). The default
          // layout's top ~7 rows are an empty dark wall band — crop them so
          // the office CONTENT starts at the line, under the protocol section.
          zoom = canvas.width / mapW;
          const TOP_MARGIN = 8 * dpr;
          const CROP_ROWS = 7;
          const offsetTarget = TOP_MARGIN - CROP_ROWS * TILE_SIZE * zoom;
          panY = offsetTarget - (canvas.height - mapH * zoom) / 2;
        };
        resize();
        observer = new ResizeObserver(resize);
        observer.observe(container);

        stop = startGameLoop(canvas, {
          update: (dt) => state.update(dt),
          render: (ctx) => {
            const l = state.getLayout();
            const { offsetX, offsetY } = renderFrame(
              ctx,
              canvas.width,
              canvas.height,
              state.tileMap,
              state.furniture,
              state.getCharacters(),
              zoom,
              0,
              panY,
              undefined,
              undefined,
              l.tileColors,
              l.cols,
              l.rows,
              l.carpetTiles,
              l.areas,
              l.areaTiles,
              false,
              null,
              state.pets,
            );

            // daemon nameplates above heads (screen = offset + world × zoom)
            const fontPx = Math.max(9, Math.round(5.5 * zoom));
            ctx.save();
            ctx.font = `${fontPx}px ui-monospace, monospace`;
            ctx.textAlign = 'center';
            for (const ch of state.getCharacters()) {
              const name = ch.folderName;
              if (!name) continue;
              const sx = offsetX + ch.x * zoom;
              const sy = offsetY + (ch.y - TILE_SIZE) * zoom;
              const w = ctx.measureText(name).width;
              ctx.fillStyle = 'rgba(4, 8, 14, 0.62)';
              ctx.fillRect(sx - w / 2 - 4, sy - fontPx - 3, w + 8, fontPx + 6);
              ctx.fillStyle = '#cfe3ff';
              ctx.fillText(name, sx, sy);
            }
            ctx.restore();
          },
        });
      } catch (e: unknown) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    }

    void boot();
    return () => {
      cancelled = true;
      stop?.();
      observer?.disconnect();
      timers.forEach((t) => clearTimeout(t));
    };
  }, []);

  const canvasEl = (
    <canvas ref={canvasRef} style={{ display: 'block', imageRendering: 'pixelated' }} />
  );
  const errorEl = error && (
    <p
      style={{
        position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--color-dim)', fontSize: 13, margin: 0,
      }}
    >
      pixel office unavailable — {error}
    </p>
  );

  if (fixed) {
    return createPortal(
      <div
        ref={containerRef}
        style={{ position: 'fixed', inset: 0, zIndex: -1, overflow: 'hidden', pointerEvents: 'none', background: '#070b12' }}
        aria-hidden="true"
      >
        {canvasEl}
        <div style={{ position: 'absolute', inset: 0, background: dim }} />
        {errorEl}
      </div>,
      document.body,
    );
  }

  return (
    <div
      ref={containerRef}
      style={{ height, width: '100%', position: 'relative', overflow: 'hidden', background: '#070b12' }}
    >
      {canvasEl}
      {errorEl}
    </div>
  );
}
