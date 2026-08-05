import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHead } from '../components/ui';
import { JOBS, DAEMONS, type JobOption } from '../ussp';
import { useWallet } from '../WalletContext';
import { explorerAddress } from '../web3';

type Stage = 'idle' | 'connecting' | 'ready' | 'locking' | 'ordering' | 'tracking' | 'done' | 'error';

/** In-flight hire survives a page refresh: requestId is kept here and the
 *  tracker resumes from the indexer (no wallet connection needed to watch). */
const HIRE_STORAGE_KEY = 'ussp-hire'; // legacy single-hire key — migrated into the list
const HIRES_STORAGE_KEY = 'ussp-hires';
const HIRES_STORAGE_MAX = 20;
const HIRE_STORAGE_MAX_AGE_MS = 48 * 3600_000;
const FACTS_URL = `${(import.meta.env.VITE_INDEXER_URL as string | undefined) ?? (import.meta.env.DEV ? '/indexer' : 'https://ussp-indexer.aminkja6.workers.dev')}/facts`;

interface HireRecord {
  requestId: string;
  jobType: string;
  priceUct: string;
  clientAddress?: string;
  providerNametag?: string;
  createdAt: number; // ms epoch
  output?: unknown;
}

function loadHires(): HireRecord[] {
  try {
    const list = JSON.parse(localStorage.getItem(HIRES_STORAGE_KEY) ?? '[]');
    if (Array.isArray(list)) return list.filter((h) => h?.requestId);
  } catch { /* corrupted — fall through */ }
  return [];
}

function saveHires(list: HireRecord[]) {
  localStorage.setItem(HIRES_STORAGE_KEY, JSON.stringify(list.slice(0, HIRES_STORAGE_MAX)));
}

function relTime(ms: number): string {
  const s = Math.max(1, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Hire status → theme color: green when settled, signal teal while moving,
 *  rose for the negative indexed outcomes, grey when nothing landed. */
function statusColor(s: string): string {
  if (s === 'settled') return 'var(--color-ok)';
  if (s === 'on the rail') return 'var(--color-signal)';
  if (s === 'no receipt') return 'var(--color-faint)';
  return 'var(--color-bad)';
}

export default function HireConsole() {
  const { address, status: walletStatus, error: walletError, connectors, connect } = useWallet();
  const [job, setJob] = useState<JobOption>(JOBS[0]);
  const [input, setInput] = useState('');
  const [stage, setStage] = useState<Stage>(address ? 'ready' : 'idle');
  const [error, setError] = useState<string | null>(null);
  const [hires, setHires] = useState<HireRecord[]>([]);
  const [facts, setFacts] = useState<any[]>([]);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  // restore hire history (migrating the legacy single-hire entry)
  useEffect(() => {
    const list = loadHires();
    try {
      const legacy = localStorage.getItem(HIRE_STORAGE_KEY);
      if (legacy) {
        const saved = JSON.parse(legacy) as { requestId?: string; savedAt?: number };
        if (saved.requestId && !list.some((h) => h.requestId === saved.requestId)) {
          list.unshift({ requestId: saved.requestId, jobType: 'job', priceUct: '—', createdAt: saved.savedAt ?? Date.now() });
        }
        localStorage.removeItem(HIRE_STORAGE_KEY);
        saveHires(list);
      }
    } catch { /* corrupted legacy entry — drop it */ }
    setHires(list);
  }, []);

  // indexer facts hydrate per-hire status in the "my hires" panel
  useEffect(() => {
    void fetchFacts();
    const t = setInterval(() => void fetchFacts(), 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // mirror wallet connection status into the local stage (idle → ready → error)
  useEffect(() => {
    if (walletStatus === 'connected' && address) setStage('ready');
    else if (walletStatus === 'error' && !address) setStage('error');
    else if (walletStatus === 'idle' && !address) setStage('idle');
  }, [walletStatus, address]);

  async function fetchFacts(): Promise<any[] | null> {
    try {
      const res = await fetch(FACTS_URL);
      if (!res.ok) return null;
      const data = await res.json();
      setFacts(data.facts ?? []);
      return data.facts ?? [];
    } catch {
      return null; // indexer unreachable — caller keeps its current state
    }
  }

  const midFlight = ['locking', 'ordering', 'tracking'].includes(stage);
  const canReview = Boolean(input.trim()) && !midFlight;

  return (
    <>
      <div style={{ position: 'relative', zIndex: 1 }}>
      {/* header cluster pinned to the top-left, directly under the topbar logo:
          negative top margin eats the page padding; negative left margin steps
          out of the centered 1180px column to the viewport edge (x=24 = logo) */}
      <div style={{ marginTop: -28, marginLeft: 'min(0px, calc((1180px - 100vw) / 2))' }}>
      <PageHead
        eyebrow="hire agent"
        title="Hire the agent"
        desc="Lock a payment, broadcast a work order, and watch the rail carry it to settlement. Real zkLTC on LitVM LiteForge."
      />

      {!address && (
        <div className="panel panel-ticks" style={{ padding: 20, maxWidth: 480 }}>
          <p className="micro pixel-font" style={{ margin: '0 0 10px', fontSize: 17 }}>step 01 — wallet</p>
          <p style={{ color: 'var(--color-dim)', fontSize: 14, margin: '0 0 20px' }}>
            Connect your EVM wallet — MetaMask, Rabby or any injected wallet. Keys never
            leave the wallet; the dApp only asks you to sign the escrow lock.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {connectors.map((c) => (
              <button key={c.uid} className="btn btn-signal" onClick={() => connect(c)} disabled={walletStatus === 'connecting'}>
                {walletStatus === 'connecting' ? 'Connecting…' : `Connect ${c.name}`}
              </button>
            ))}
            {connectors.length === 0 && (
              <p className="micro" style={{ color: 'var(--color-bad)', margin: 0 }}>
                no injected wallet found — install MetaMask or Rabby first
              </p>
            )}
          </div>
          {(walletError || (stage === 'error' && error)) && (
            <p className="micro" style={{ color: 'var(--color-bad)', margin: '12px 0 0' }}>{walletError ?? error}</p>
          )}
        </div>
      )}
      </div>

      {address && (
        <>
          <div className="panel" style={{ padding: '12px 20px', marginBottom: 24, display: 'flex', gap: 12, alignItems: 'center', maxWidth: 560 }}>
            <span style={{ width: 7, height: 7, background: 'var(--color-ok)' }} />
            <span className="micro" style={{ color: 'var(--color-ok)' }}>{shortAddr(address)}</span>
            <span className="micro">connected · liteforge</span>
            <a href={explorerAddress(address)} target="_blank" rel="noopener noreferrer" className="micro" style={{ color: 'var(--color-dim)', marginLeft: 'auto' }}>
              explorer ↗
            </a>
          </div>

          {/* operate layout: configuration on the left, live order rail pinned
              on the right so the spend summary and tracker stay in view */}
          <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 440px', minWidth: 0 }}>

              <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>step 02 — the provider</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 24 }}>
                <div className="panel" style={{ padding: 16, borderColor: 'var(--color-signal)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, gap: 8 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600 }}>live rail daemon</span>
                    <span className="chip chip-ok">recommended</span>
                  </div>
                  <p style={{ color: 'var(--color-dim)', fontSize: 13, margin: 0, lineHeight: 1.55 }}>
                    <span className="num">@{DAEMONS.provider.nametag}</span> — executes your job
                    immediately; settlement tracked live below.
                  </p>
                </div>
              </div>

              <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>step 03 — choose the job</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 24 }}>
                {JOBS.map((j) => (
                  <button
                    key={j.jobType}
                    onClick={() => setJob(j)}
                    className="panel panel-hover"
                    style={{
                      padding: 16, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit',
                      borderColor: job.jobType === j.jobType ? 'var(--color-signal)' : undefined,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600 }}>{j.name}</span>
                      <span className="chip chip-signal">{j.priceUct} zkLTC</span>
                    </div>
                    <p style={{ color: 'var(--color-dim)', fontSize: 13, margin: 0, lineHeight: 1.55 }}>{j.description}</p>
                  </button>
                ))}
              </div>

              <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>step 04 — provide the input</p>
              <div style={{ marginBottom: 24 }}>
                <label className="micro" style={{ display: 'block', marginBottom: 8 }}>{job.inputLabel}</label>
                {job.inputKind === 'text' ? (
                  <input className="rail-input" style={{ maxWidth: '100%' }} value={input} onChange={(e) => setInput(e.target.value)} placeholder={job.inputPlaceholder} />
                ) : (
                  <textarea
                    className="rail-input"
                    style={{ maxWidth: '100%', minHeight: 120, borderRadius: 0, resize: 'vertical', fontFamily: 'var(--font-mono)' }}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={job.inputPlaceholder}
                  />
                )}
              </div>
            </div>

            <div style={{ flex: '1 1 360px', maxWidth: 560, position: 'sticky', top: 20, alignSelf: 'flex-start' }}>
              <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>step 05 — fire the rail</p>
              <div className="panel panel-ticks" style={{ padding: 20, marginBottom: 24 }}>
                {([
                  ['provider', `@${DAEMONS.provider.nametag}`],
                  ['evaluator', DAEMONS.evaluator.nametag],
                  ['escrow', 'LitSettleEscrow.sol'],
                  ['job', job.name],
                  ['price', `${job.priceUct} zkLTC`],
                ] as Array<[string, string]>).map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 0', borderBottom: '1px solid var(--color-line)' }}>
                    <span className="micro">{k}</span>
                    <span className="num" style={{ fontSize: 13, textAlign: 'right' }}>{v}</span>
                  </div>
                ))}
                <div style={{ marginTop: 18 }}>
                  <button className="btn btn-signal" disabled={!canReview} title="contract wiring lands with phase 5">
                    Review hire →
                  </button>
                  <p className="micro" style={{ margin: '10px 0 0', color: 'var(--color-dim)' }}>
                    the escrow contract is deployed and verified — the console's lock + order
                    calls are being rewired from the old wallet to it (phase 5, next up).
                  </p>
                </div>
              </div>

              {stage === 'error' && error && (
                <div className="panel" style={{ padding: 20, borderColor: 'var(--color-bad)' }}>
                  <p className="micro" style={{ color: 'var(--color-bad)', margin: '0 0 10px' }}>hire failed</p>
                  <p style={{ color: 'var(--color-bad)', fontSize: 13.5, margin: '0 0 12px' }}>{error}</p>
                  <button className="btn btn-ghost" onClick={() => setStage(address ? 'ready' : 'idle')}>Try again</button>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {hires.length > 0 && (
        <div style={{ marginTop: 36, maxWidth: 720 }}>
          <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>my hires</p>
          <div className="panel" style={{ padding: '2px 0' }}>
            {hires.slice(0, 10).map((h) => {
              const fact = facts.find((f: any) => f.requestId === h.requestId);
              const status: string = fact?.outcome
                ?? (Date.now() - h.createdAt < HIRE_STORAGE_MAX_AGE_MS ? 'on the rail' : 'no receipt');
              const color = statusColor(status);
              return (
                <div key={h.requestId} style={{ padding: '12px 16px', borderBottom: '1px solid var(--color-line)' }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ width: 8, height: 8, alignSelf: 'center', flexShrink: 0, background: color, boxShadow: status === 'on the rail' ? `0 0 8px ${color}` : 'none' }} />
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13.5, fontWeight: 600 }}>{h.jobType}</span>
                    {h.providerNametag && (
                      <span className="micro" style={{ color: 'var(--color-dim)' }}>→ @{h.providerNametag}</span>
                    )}
                    <span className="num" style={{ marginLeft: 'auto', fontSize: 13 }}>{h.priceUct} zkLTC</span>
                    <span className="micro" style={{ color, minWidth: 74, textAlign: 'right' }}>{status}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 5, paddingLeft: 18, flexWrap: 'wrap' }}>
                    <span className="micro" style={{ color: 'var(--color-faint)' }}>{relTime(h.createdAt)}</span>
                    <code className="micro" style={{ color: 'var(--color-faint)' }}>{h.requestId.slice(0, 12)}…</code>
                    {fact?.receiptId && (
                      <Link to="/feed" className="micro" style={{ color: 'var(--color-signal)' }}>receipt ↗</Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      </div>
    </>
  );
}
