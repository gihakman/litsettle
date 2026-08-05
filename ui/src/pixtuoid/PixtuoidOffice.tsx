/**
 * PixtuoidOffice — embeds pixtuoid's WASM pixel-office engine as a living
 * background (their exact warm art: scripted cast, day/night cycle, weather).
 *
 * Engine: https://github.com/IvanWng97/pixtuoid — MIT License.
 * The wasm binary + glue in ui/public/wasm/ are copied verbatim from his repo
 * (site/public/wasm/). All art © the pixtuoid author; used under MIT with credit.
 *
 * How it works (from his .d.ts): new Office(seed) → step(epochMs, w, h) renders
 * into an RGBA staging buffer → frame_ptr/frame_len zero-copy view → putImageData
 * into a small canvas → CSS upscales with image-rendering: pixelated.
 *
 * Rendered through a PORTAL to document.body: our <main class="page-in"> keeps
 * a transform after its enter animation, which would trap position:fixed inside
 * the 1180px content column (the "side margins" bug).
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { nameFor, refreshNamePool } from './namePool';
import { agentColor } from './agentColor';

declare global {
  interface Window {
    __pixtuoidGlue?: Promise<{ glue: any; io: any }>;
  }
}

type Theme = 'normal' | 'cyberpunk' | 'dracula' | 'tokyo-night' | 'catppuccin' | 'gruvbox';

const WEATHERS = ['clear', 'rain', 'storm', 'snow', 'fog', 'overcast', 'windy', 'smog'] as const;
const THEMES: Theme[] = ['normal', 'cyberpunk', 'dracula', 'tokyo-night', 'catppuccin', 'gruvbox'];

/** Runtime import of a public/ asset — invisible to TS and Vite static analysis. */
const importPublic = (url: string): Promise<any> => new Function('u', 'return import(u)')(url);

async function loadGlue(): Promise<{ glue: any; io: any }> {
  // memoize the wasm init across every PixtuoidOffice instance on the page
  if (!window.__pixtuoidGlue) {
    window.__pixtuoidGlue = importPublic('/wasm/pixtuoid_web.js').then(async (m) => {
      const io = await m.default({ module_or_path: '/wasm/pixtuoid_web_bg.wasm' });
      return { glue: m, io };
    });
  }
  return window.__pixtuoidGlue;
}

/** The Office engine is expensive and stateful (agent positions, weather,
 *  time-of-day). We keep ONE instance alive at the module level so navigating
 *  away from /hire or the landing page and back resumes the simulation where it
 *  left off, instead of creating a fresh Office and watching every agent enter
 *  the map from scratch. */
interface OfficeEngine {
  seed: number;
  office: any;
  glue: any;
  io: any;
}
let sharedEngine: OfficeEngine | null = null;

async function getOffice(seed: number): Promise<OfficeEngine> {
  if (sharedEngine && sharedEngine.seed === seed) return sharedEngine;
  const { glue, io } = await loadGlue();
  const office = new glue.Office(seed);
  sharedEngine = { seed, office, glue, io };
  return sharedEngine;
}

interface OverlayLabel {
  text: string;
  color: string;
  badge?: string;
  x: number;
  y: number;
}

export function PixtuoidOffice({
  theme = 'gruvbox',
  seed = 7,
  bufferScale = 0.3,
  dim = 'linear-gradient(180deg, rgba(10,12,16,0.35) 0%, rgba(10,12,16,0.55) 60%, rgba(10,12,16,0.85) 100%)',
  vibeWeather = false,
  vibeTheme = false,
  blur = 0,
}: {
  theme?: Theme;
  seed?: number;
  /** render buffer size relative to CSS size (small buffer → crisp upscale) */
  bufferScale?: number;
  /** CSS background applied over the office so text stays readable (gradient or color) */
  dim?: string;
  /** auto-cycle weather effects at RANDOM 15–60s intervals */
  vibeWeather?: boolean;
  /** auto-cycle color themes at RANDOM 15–60s intervals */
  vibeTheme?: boolean;
  /** subtle Gaussian blur on the office canvas (in px); labels stay crisp */
  blur?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let office: any = null;
    let weatherT: ReturnType<typeof setTimeout> | undefined;
    let themeT: ReturnType<typeof setTimeout> | undefined;
    const labelPool: HTMLSpanElement[] = [];
    // reduced motion: render one still frame of the office, no loop, no vibe shifts
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    async function boot() {
      try {
        const { office, io } = await getOffice(seed);
        if (cancelled) return;
        const canvas = canvasRef.current;
        const container = containerRef.current;
        if (!canvas || !container) return;

        // ensure the shared engine matches the current page's theme (each
        // remount may carry a different prop, e.g. landing dim vs hire normal)
        office.set_theme(theme);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no 2d context');

        // vibe mode: each effect lingers a RANDOM 15–60s — long enough to
        // register, irregular enough to feel organic
        const randDelay = () => 15_000 + Math.random() * 45_000;
        if (vibeWeather && !reducedMotion) {
          let wi = Math.floor(Math.random() * WEATHERS.length);
          const tick = () => {
            office?.set_weather(WEATHERS[wi++ % WEATHERS.length]);
            if (!cancelled) weatherT = setTimeout(tick, randDelay());
          };
          weatherT = setTimeout(tick, randDelay());
        }
        if (vibeTheme && !reducedMotion) {
          let ti = Math.floor(Math.random() * THEMES.length);
          const tick = () => {
            office?.set_theme(THEMES[ti++ % THEMES.length]);
            if (!cancelled) themeT = setTimeout(tick, randDelay());
          };
          themeT = setTimeout(tick, randDelay());
        }

        const frame = () => {
          if (cancelled) return;
          try {
            const rect = container.getBoundingClientRect();
            const w = Math.max(160, Math.round(rect.width * bufferScale));
            const h = Math.max(120, Math.round(rect.height * bufferScale));
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            office.step(Date.now(), w, h);
            // contract: re-read ptr/len EVERY step (memory.grow invalidates views)
            const view = new Uint8ClampedArray(io.memory.buffer, office.frame_ptr(), office.frame_len());
            ctx.putImageData(new ImageData(view, w, h), 0, 0);

            // name badges — updated EVERY frame so they track walking agents
            // smoothly (pixtuoid's own technique; text/color writes are
            // guarded by the change-check below, so only transforms rewrite
            // per frame — cheap GPU-composited style updates)
            void refreshNamePool(); // internally throttled to 60s
            updateOverlay();
          } catch (e: unknown) {
            console.error('[pixtuoid] frame error', e);
            if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            return; // stop the loop on engine errors
          }
          if (!reducedMotion) raf = requestAnimationFrame(frame);
        };

        function updateOverlay() {
          const overlayEl = overlayRef.current;
          const canvasEl = canvasRef.current;
          if (!overlayEl || !canvasEl || !office) return;
          let data: { labels?: OverlayLabel[] };
          try {
            data = JSON.parse(office.overlay_json());
          } catch {
            return; // malformed frame degrades to no overlay, never a throw
          }
          // object-fit:cover mapping: office-buffer point → container px
          const r = canvasEl.getBoundingClientRect();
          const bufW = canvasEl.width;
          const bufH = canvasEl.height;
          if (bufW < 1 || bufH < 1 || r.width < 1) return;
          const s = Math.max(r.width / bufW, r.height / bufH);
          const ox = (r.width - bufW * s) / 2;
          const oy = (r.height - bufH * s) / 2;
          const fontPx = Math.max(10, Math.min(22, s * 3));
          const lift = Math.max(2, s);

          const labels = data.labels ?? [];
          let i = 0;
          for (; i < labels.length; i++) {
            const L = labels[i];
            const dot = L.text.slice(0, 1); // engine's status dot (●/○ = real engine state)
            const name = nameFor(L.text.slice(1)); // our names: pinned daemons + live market pool
            let el = labelPool[i];
            if (!el) {
              el = document.createElement('span');
              el.className = 'pixel-font';
              el.style.position = 'absolute';
              el.style.whiteSpace = 'nowrap';
              el.style.textShadow = '0 1px 3px rgba(0,0,0,0.9)';
              for (let k = 0; k < 2; k++) el.appendChild(document.createElement('span'));
              overlayEl.appendChild(el);
              labelPool[i] = el;
            }
            const key = `${dot}${name}${L.color}${L.badge ?? ''}`;
            if ((el as any)._k !== key) {
              (el as any)._k = key;
              const parts = el.children;
              parts[0].textContent = dot; // textContent, never innerHTML (market names are untrusted)
              parts[1].textContent = name;
              (parts[0] as HTMLElement).style.color = L.color; // status dot = engine truth
              // name color = OUR shared agentColor — identical to the agent's
              // marketplace card color (red in the office = red on the card)
              (parts[1] as HTMLElement).style.color = agentColor(name);
            }
            el.style.fontSize = `${fontPx}px`; // outside the key-check: tracks viewport resizes
            const x = ox + L.x * s;
            const y = oy + L.y * s - lift;
            el.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%)`;
            el.style.display = '';
          }
          for (; i < labelPool.length; i++) {
            labelPool[i].style.display = 'none';
          }
        }
        raf = requestAnimationFrame(frame);
      } catch (e: unknown) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    }

    void boot();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (weatherT) clearTimeout(weatherT);
      if (themeT) clearTimeout(themeT);
      // DO NOT free the office — we keep the singleton alive so a later page
      // remount continues the simulation from the same agent positions.
      // The singleton's WASM memory is released only when the browser tab closes.
    };
  }, [theme, seed, bufferScale, vibeWeather, vibeTheme]);

  return createPortal(
    <div
      ref={containerRef}
      style={{ position: 'fixed', inset: 0, zIndex: -1, overflow: 'hidden', pointerEvents: 'none' }}
      aria-hidden="true"
    >
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block', objectFit: 'cover', imageRendering: 'pixelated', filter: blur ? `blur(${blur}px)` : undefined }}
      />
      <div style={{ position: 'absolute', inset: 0, background: dim }} />
      <div ref={overlayRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }} />
      {error && (
        <span style={{ position: 'absolute', top: 8, left: 10, color: '#f88', fontSize: 11, fontFamily: 'monospace' }}>
          office engine failed: {error}
        </span>
      )}
    </div>,
    document.body,
  );
}
