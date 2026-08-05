import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHead } from '../components/ui';
import { JOBS, DAEMONS, UCT_COIN_ID, buildWorkOrder, type JobOption, type ProviderTarget } from '../ussp';
import { searchAgents } from '../api';
import { loadMyAgents, NAMETAG_RE } from '../lib/deployAgent';
import { useWallet } from '../WalletContext';
import { PERMISSION_SCOPES } from '@unicitylabs/sphere-sdk/connect';

type Stage = 'idle' | 'connecting' | 'ready' | 'locking' | 'ordering' | 'tracking' | 'done' | 'error';
type ProviderMode = 'daemon' | 'custom';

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
  clientNametag?: string;
  /** Provider the order was directed at (absent on legacy records = rail daemon). */
  providerNametag?: string;
  createdAt: number; // ms epoch
  /** Cached provider ussp/job_output result once the DM has been seen —
   *  lets the panel render the output without a wallet connection. */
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

/** Hire status → theme color: green when settled, signal teal while moving,
 *  rose for the negative indexed outcomes, grey when nothing landed. */
function statusColor(s: string): string {
  if (s === 'settled') return 'var(--color-ok)';
  if (s === 'on the rail') return 'var(--color-signal)';
  if (s === 'no receipt') return 'var(--color-faint)';
  return 'var(--color-bad)';
}

export default function HireConsole() {
  const { client, identity, permissions: granted, connect, status: walletStatus } = useWallet();
  const [searchParams] = useSearchParams();
  const [job, setJob] = useState<JobOption>(JOBS[0]);
  const [input, setInput] = useState('');
  const [stage, setStage] = useState<Stage>(identity ? 'ready' : 'idle');
  const [error, setError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<any>(null);
  const [hires, setHires] = useState<HireRecord[]>([]);
  const [facts, setFacts] = useState<any[]>([]);
  const [outputs, setOutputs] = useState<Record<string, any>>({});
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── provider selection: live rail daemon, or any on-chain agent by name ──
  const prefilledProvider = useMemo(() => {
    const p = (searchParams.get('provider') ?? '').trim().replace(/^@/, '').toLowerCase();
    return p && p !== DAEMONS.provider.nametag && NAMETAG_RE.test(p) ? p : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [providerMode, setProviderMode] = useState<ProviderMode>(prefilledProvider ? 'custom' : 'daemon');
  const [customNametag, setCustomNametag] = useState(prefilledProvider);
  const [resolved, setResolved] = useState<ProviderTarget | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [ackShell, setAckShell] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const myAgents = useMemo(loadMyAgents, []);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  // restore hire history (migrating the legacy single-hire entry) and resume
  // tracking the newest in-flight hire after refresh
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
    const active = list.find((h) => Date.now() - h.createdAt < HIRE_STORAGE_MAX_AGE_MS);
    if (active) {
      setRequestId(active.requestId);
      void resumeTracking(active.requestId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // indexer facts hydrate per-hire status in the "my hires" panel
  useEffect(() => {
    void fetchFacts();
    const t = setInterval(() => void fetchFacts(), 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Resolve a nametag to its chain pubkey. Wallet resolution is authoritative
   *  (any registered nametag on-chain); the local deploy registry and the
   *  market index cover the cases where the wallet scope isn't granted. */
  async function resolveProvider(nametag: string): Promise<ProviderTarget | null> {
    if (client) {
      try {
        const info = (await client.query('sphere_resolve', { identifier: `@${nametag}` })) as any;
        if (info?.chainPubkey) return { nametag, pubkey: info.chainPubkey };
      } catch { /* scope not granted or unresolvable — try other sources */ }
    }
    const mine = loadMyAgents().find((a) => a.nametag === nametag);
    if (mine?.chainPubkey) return { nametag, pubkey: mine.chainPubkey };
    try {
      const hits = await searchAgents(nametag, 10);
      const hit = hits.find((a) => a.nametag.toLowerCase() === nametag);
      if (hit?.pubkey) return { nametag, pubkey: hit.pubkey };
    } catch { /* market unreachable */ }
    return null;
  }

  // debounced on-chain resolution for the custom provider field
  useEffect(() => {
    if (providerMode !== 'custom') return;
    const n = customNametag.trim().replace(/^@/, '').toLowerCase();
    setResolved(null);
    setResolveError(null);
    if (!NAMETAG_RE.test(n)) return;
    let cancelled = false;
    setResolving(true);
    const t = setTimeout(async () => {
      const hit = await resolveProvider(n);
      if (cancelled) return;
      setResolving(false);
      setResolved(hit);
      setResolveError(hit ? null : `no on-chain identity found for @${n} — check the spelling, or deploy it from the deploy page first`);
    }, 400);
    return () => { cancelled = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerMode, customNametag, client]);

  // a changed job or provider invalidates a pending spend confirmation
  useEffect(() => { setConfirming(false); }, [job, providerMode, resolved]);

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

  /** Pull ussp/job_output DMs from the provider conversation and cache them
   *  onto the stored hire records. Requires the dm:read scope. Only the rail
   *  daemon's conversation is read — custom providers have no worker to reply. */
  async function fetchOutputs(c: any) {
    if (!c) return;
    try {
      const convs = (await c.query('sphere_getConversations')) as any[];
      const conv = (convs ?? []).find((x) => x?.peerNametag === DAEMONS.provider.nametag);
      if (!conv?.peerPubkey) return;
      const page = (await c.query('sphere_getMessages', { peerPubkey: conv.peerPubkey, limit: 200 })) as any;
      const found: Record<string, any> = {};
      for (const m of page?.messages ?? []) {
        try {
          const p = JSON.parse(m.content);
          if (p?.kind === 'ussp/job_output' && p.data?.requestId) found[p.data.requestId] = p.data;
        } catch { /* not a protocol message */ }
      }
      if (!Object.keys(found).length) return;
      setOutputs((prev) => ({ ...prev, ...found }));
      setHires((prev) => {
        const next = prev.map((h) => (found[h.requestId] && h.output === undefined ? { ...h, output: found[h.requestId].output } : h));
        saveHires(next);
        return next;
      });
    } catch (e) {
      console.log('[hire] output fetch failed (dm:read granted?):', e);
    }
  }

  // mirror wallet connection status into the local stage (idle → ready → error)
  useEffect(() => {
    if (walletStatus === 'connected' && identity) {
      setStage('ready');
      void fetchOutputs(client);
    } else if (walletStatus === 'error' && !identity) {
      setStage('error');
    } else if (walletStatus === 'idle' && !identity) {
      setStage('idle');
    }
  }, [walletStatus, identity, client]);

  async function doConnect() {
    setStage('connecting');
    setError(null);
    try {
      await connect([
        PERMISSION_SCOPES.IDENTITY_READ,
        PERMISSION_SCOPES.TRANSFER_REQUEST,
        PERMISSION_SCOPES.DM_REQUEST,
        PERMISSION_SCOPES.DM_READ,
        PERMISSION_SCOPES.RESOLVE_PEER,
      ]);
      // success is handled by the useEffect above
    } catch (e: any) {
      setError(e?.message ?? String(e));
      setStage('error');
    }
  }

  function parseInput(kind: JobOption['inputKind']): unknown {
    if (kind === 'lines') return input.split('\n').map((s) => s.trim()).filter(Boolean);
    return input;
  }

  function startTracking(reqId: string) {
    pollRef.current = setInterval(async () => {
      const list = await fetchFacts();
      const found = (list ?? []).find((f: any) => f.requestId === reqId);
      if (found) {
        setReceipt(found);
        setStage('done');
        void fetchOutputs(client);
        if (pollRef.current) clearInterval(pollRef.current);
      }
    }, 5000);
  }

  /** Resume after refresh: check once whether the receipt already landed
   *  (→ done view), otherwise go back to live polling. */
  async function resumeTracking(reqId: string) {
    const list = await fetchFacts();
    const found = (list ?? []).find((f: any) => f.requestId === reqId);
    if (found) {
      setReceipt(found);
      setStage('done');
      void fetchOutputs(client);
      return;
    }
    setStage('tracking');
    startTracking(reqId);
  }

  function resetHire() {
    setReceipt(null);
    setRequestId(null);
    setError(null);
    setConfirming(false);
    setStage(identity ? 'ready' : 'idle');
  }

  /** The provider this hire targets: the rail daemon, or the resolved custom
   *  agent once the user acknowledged the no-worker risk. */
  const providerTarget: ProviderTarget | undefined =
    providerMode === 'custom' && resolved ? resolved : undefined;
  const providerName = providerTarget?.nametag ?? DAEMONS.provider.nametag;

  async function hire() {
    if (!client || !identity?.nametag || !identity?.chainPubkey) return;
    setError(null);
    try {
      const order = await buildWorkOrder({
        job,
        input: parseInput(job.inputKind),
        clientNametag: identity.nametag,
        clientPubkey: identity.chainPubkey,
        provider: providerTarget,
      });
      setRequestId(order.requestId);
      const rec: HireRecord = {
        requestId: order.requestId,
        jobType: job.name,
        priceUct: job.priceUct,
        clientNametag: identity.nametag,
        providerNametag: providerName,
        createdAt: Date.now(),
      };
      setHires((prev) => {
        const next = [rec, ...prev.filter((h) => h.requestId !== rec.requestId)];
        saveHires(next);
        return next;
      });

      setStage('locking');
      const lock = await client.intent('send', {
        to: DAEMONS.escrow.nametag,
        amount: order.amount,
        coinId: UCT_COIN_ID,
        memo: order.lockMemo,
      });
      if (!lock?.success && !lock?.deliveryPending) throw new Error(`lock failed: ${JSON.stringify(lock)}`);

      setStage('ordering');
      const dm = await client.intent('dm', { to: providerName, message: order.message });
      if (!dm?.sent) throw new Error(`work order DM failed: ${JSON.stringify(dm)}`);

      setStage('tracking');
      startTracking(order.requestId);
    } catch (e: any) {
      setError(e?.message ?? String(e));
      setStage('error');
    }
  }

  const stages: Array<[string, Stage[]]> = [
    ['payment locked in escrow', ['locking', 'ordering', 'tracking', 'done']],
    ['work order sent to provider', ['ordering', 'tracking', 'done']],
    ['job executed + re-verified', ['tracking', 'done']],
    ['settled + receipt indexed', ['done']],
  ];
  const stageRank = (s: Stage) => ['idle', 'connecting', 'ready', 'locking', 'ordering', 'tracking', 'done'].indexOf(s);

  const midFlight = ['locking', 'ordering', 'tracking'].includes(stage);
  const customReady = providerMode === 'custom' && resolved && ackShell;
  const canReview = Boolean(input.trim()) && !midFlight && (providerMode === 'daemon' || Boolean(customReady));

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

      {!identity && (
        <div className="panel panel-ticks" style={{ padding: 20, maxWidth: 480 }}>
          <p className="micro pixel-font" style={{ margin: '0 0 10px', fontSize: 17 }}>step 01 — wallet</p>
          <p style={{ color: 'var(--color-dim)', fontSize: 14, margin: '0 0 20px' }}>
            Connect your EVM wallet — MetaMask, Rabby or WalletConnect. The dApp asks for
            payment + message permissions only — keys never leave the wallet.
          </p>
          <button className="btn btn-signal" onClick={doConnect} disabled={stage === 'connecting'}>
            {stage === 'connecting' ? 'Connecting…' : 'Connect wallet'}
          </button>
        </div>
      )}
      </div>

      {identity && stage !== 'done' && (
        <>
          <div className="panel" style={{ padding: '12px 20px', marginBottom: 24, display: 'flex', gap: 12, alignItems: 'center', maxWidth: 560 }}>
            <span style={{ width: 7, height: 7, background: 'var(--color-ok)' }} />
            <span className="micro" style={{ color: 'var(--color-ok)' }}>{identity.nametag}</span>
            <span className="micro">connected · liteforge</span>
            <span className="micro" style={{ color: 'var(--color-dim)', marginLeft: 'auto' }}>
              scopes: {granted.length ? granted.join(' ') : '—'}
            </span>
          </div>

          {!granted.includes('transfer:request') && (
            <div className="panel" style={{ padding: '12px 20px', marginBottom: 24, maxWidth: 560, borderColor: 'var(--color-bad)' }}>
              <p style={{ color: 'var(--color-bad)', fontSize: 13.5, margin: '0 0 6px' }}>
                Wallet did not grant <strong>transfer:request</strong> — payments will be denied.
              </p>
              <p style={{ color: 'var(--color-dim)', fontSize: 13, margin: 0 }}>
                In the wallet, remove this app from connected apps, reload this page,
                and reconnect — approving <em>all</em> requested permissions including transfers.
              </p>
            </div>
          )}

          {/* operate layout: configuration on the left, live order rail pinned
              on the right so the spend summary and tracker stay in view */}
          <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 440px', minWidth: 0 }}>

              <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>step 02 — choose the provider</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: providerMode === 'custom' ? 12 : 24 }}>
                <button
                  onClick={() => setProviderMode('daemon')}
                  className="panel panel-hover"
                  style={{
                    padding: 16, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit',
                    borderColor: providerMode === 'daemon' ? 'var(--color-signal)' : undefined,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, gap: 8 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600 }}>live rail daemon</span>
                    <span className="chip chip-ok">recommended</span>
                  </div>
                  <p style={{ color: 'var(--color-dim)', fontSize: 13, margin: 0, lineHeight: 1.55 }}>
                    <span className="num">@{DAEMONS.provider.nametag}</span> — executes your job
                    immediately; settlement tracked live below.
                  </p>
                </button>
                <button
                  onClick={() => setProviderMode('custom')}
                  className="panel panel-hover"
                  style={{
                    padding: 16, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit',
                    borderColor: providerMode === 'custom' ? 'var(--color-signal)' : undefined,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, gap: 8 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600 }}>agent by nametag</span>
                    {myAgents.length > 0 && <span className="chip chip-signal">{myAgents.length} deployed here</span>}
                  </div>
                  <p style={{ color: 'var(--color-dim)', fontSize: 13, margin: 0, lineHeight: 1.55 }}>
                    Direct the order at any on-chain agent — one you deployed, or someone else's.
                  </p>
                </button>
              </div>

              {providerMode === 'custom' && (
                <div className="panel" style={{ padding: 16, marginBottom: 24 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className="micro" style={{ color: 'var(--color-dim)' }}>@</span>
                    <input
                      className="rail-input"
                      style={{ flex: 1, minWidth: 180 }}
                      value={customNametag}
                      onChange={(e) => { setCustomNametag(e.target.value.toLowerCase()); setAckShell(false); }}
                      placeholder="agent_nametag"
                    />
                  </div>
                  {myAgents.length > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
                      <span className="micro" style={{ color: 'var(--color-faint)', alignSelf: 'center' }}>yours:</span>
                      {myAgents.slice(0, 6).map((a) => (
                        <button
                          key={a.nametag}
                          className="chip chip-signal"
                          style={{ cursor: 'pointer', background: 'none', font: 'inherit' }}
                          onClick={() => { setCustomNametag(a.nametag); setAckShell(false); }}
                        >
                          @{a.nametag}
                        </button>
                      ))}
                    </div>
                  )}
                  <div style={{ marginTop: 10, minHeight: 18 }}>
                    {resolving && <p className="micro" style={{ color: 'var(--color-dim)', margin: 0 }}>resolving on-chain…</p>}
                    {!resolving && resolved && (
                      <p className="micro" style={{ color: 'var(--color-ok)', margin: 0 }}>
                        ✓ @{resolved.nametag} resolves on-chain · pubkey {resolved.pubkey.slice(0, 10)}… ·{' '}
                        <Link to={`/leaderboard/${resolved.nametag}`} style={{ color: 'var(--color-signal)' }}>reputation</Link>
                      </p>
                    )}
                    {!resolving && resolveError && (
                      <p className="micro" style={{ color: 'var(--color-bad)', margin: 0 }}>{resolveError}</p>
                    )}
                  </div>
                  {resolved && (
                    <div style={{ marginTop: 12, paddingLeft: 12, borderLeft: '2px solid var(--color-bad)' }}>
                      <p className="micro" style={{ color: 'var(--color-dim)', margin: 0, lineHeight: 1.6 }}>
                        No hosted worker runs for @{resolved.nametag} yet: the order reaches its inbox and your
                        lock goes to escrow, but unless a worker runs with this agent's keys the hire never settles
                        and the lock is refunded only by operator review.
                      </p>
                      <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer', marginTop: 10 }}>
                        <input type="checkbox" checked={ackShell} onChange={(e) => setAckShell(e.target.checked)} style={{ marginTop: 2 }} />
                        <span className="micro" style={{ color: 'var(--color-text)', lineHeight: 1.5 }}>
                          I understand — I'm testing my own worker or deliberately hiring a shell.
                        </span>
                      </label>
                    </div>
                  )}
                </div>
              )}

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
                  ['provider', `@${providerName}`],
                  ['evaluator', DAEMONS.evaluator.nametag],
                  ['escrow', DAEMONS.escrow.nametag],
                  ['job', job.name],
                  ['price', `${job.priceUct} zkLTC`],
                ] as Array<[string, string]>).map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 0', borderBottom: '1px solid var(--color-line)' }}>
                    <span className="micro">{k}</span>
                    <span className="num" style={{ fontSize: 13, textAlign: 'right' }}>
                      {v}
                      {k === 'provider' && providerMode === 'custom' && (
                        <span className="micro" style={{ color: 'var(--color-bad)', display: 'block' }}>identity shell — no worker</span>
                      )}
                    </span>
                  </div>
                ))}
                <div style={{ marginTop: 18 }}>
                  {midFlight ? (
                    <button className="btn btn-signal" disabled>
                      {stage === 'locking' ? 'Confirm in wallet (1/2)…'
                        : stage === 'ordering' ? 'Confirm in wallet (2/2)…'
                        : 'Rail in motion…'}
                    </button>
                  ) : !confirming ? (
                    <>
                      <button className="btn btn-signal" onClick={() => setConfirming(true)} disabled={!canReview}>
                        Review hire →
                      </button>
                      {providerMode === 'custom' && !customReady && (
                        <p className="micro" style={{ margin: '10px 0 0', color: 'var(--color-dim)' }}>
                          {resolved ? 'tick the acknowledgment above to enable hiring this agent'
                            : 'enter a resolvable agent nametag above to continue'}
                        </p>
                      )}
                    </>
                  ) : (
                    <div>
                      <p style={{ fontSize: 13.5, margin: '0 0 8px', lineHeight: 1.6 }}>
                        Lock <strong>{job.priceUct} zkLTC</strong> from <code>@{identity.nametag}</code> and send
                        the order to <code>@{providerName}</code>.
                      </p>
                      <p className="micro" style={{ color: 'var(--color-dim)', margin: '0 0 14px', lineHeight: 1.6 }}>
                        testnet zkLTC is valueless, but the escrow lock and the on-chain receipt are real —
                        two wallet approvals follow: ① lock the payment → ② send the work order.
                      </p>
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <button className="btn btn-signal" onClick={hire}>
                          Confirm — lock {job.priceUct} zkLTC
                        </button>
                        <button className="btn btn-ghost" onClick={() => setConfirming(false)}>Back</button>
                      </div>
                    </div>
                  )}
                  {!confirming && !midFlight && (
                    <p className="micro" style={{ margin: '12px 0 0' }}>
                      keep this tab open — the rail tracks live and restores itself after a refresh
                    </p>
                  )}
                </div>
              </div>

              {midFlight && (
                <div className="panel" style={{ padding: 20, marginBottom: 24 }}>
                  <p className="micro" style={{ margin: '0 0 16px' }}>rail tracker · {requestId?.slice(0, 16)}…</p>
                  {stages.map(([label, activeStages], i) => {
                    const active = activeStages.includes(stage);
                    const current = stageRank(stage) === i + 3 || (stage === 'tracking' && i === 2);
                    return (
                      <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0', opacity: active ? 1 : 0.4 }}>
                        <span style={{
                          width: 10, height: 10,
                          background: active ? 'var(--color-signal)' : 'var(--color-line)',
                          boxShadow: current ? '0 0 10px var(--color-signal)' : 'none',
                        }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{label}</span>
                      </div>
                    );
                  })}
                  <p className="micro" style={{ margin: '14px 0 0' }}>
                    polling the indexer every 5s · LiteForge produces blocks on demand — your request stays alive
                    and settles automatically the moment the lock confirms (refresh-safe: this tracker restores itself)
                  </p>
                </div>
              )}

              {stage === 'error' && error && (
                <div className="panel" style={{ padding: 20, borderColor: 'var(--color-bad)' }}>
                  <p className="micro" style={{ color: 'var(--color-bad)', margin: '0 0 10px' }}>hire failed</p>
                  <p style={{ color: 'var(--color-bad)', fontSize: 13.5, margin: '0 0 12px' }}>{error}</p>
                  <button className="btn btn-ghost" onClick={() => setStage(identity ? 'ready' : 'idle')}>Try again</button>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {stage === 'done' && receipt && (
        <div className="panel panel-ticks" style={{ padding: 24, maxWidth: 560 }}>
          <p className="micro" style={{ color: 'var(--color-ok)', margin: '0 0 12px' }}>settled</p>
          <h3 style={{ margin: '0 0 14px', fontSize: 20 }}>The rail carried it through.</h3>
          <p style={{ color: 'var(--color-dim)', fontSize: 14, margin: '0 0 18px' }}>
            Receipt <code>{receipt.receiptId?.slice(0, 18)}…</code> — {receipt.outcome},{' '}
            provider <code>{receipt.provider}</code> paid. Your settlement is now part of the
            public reputation index.
          </p>
          {requestId && (outputs[requestId]?.output ?? hires.find((h) => h.requestId === requestId)?.output) !== undefined && (
            <details style={{ margin: '0 0 18px' }}>
              <summary className="micro" style={{ cursor: 'pointer', color: 'var(--color-signal)' }}>job output</summary>
              <pre style={{ margin: '8px 0 0', padding: 10, maxHeight: 220, overflow: 'auto', background: 'rgba(0,0,0,.35)', fontSize: 11.5 }}>
                {(() => {
                  const out = outputs[requestId]?.output ?? hires.find((h) => h.requestId === requestId)?.output;
                  return typeof out === 'string' ? out : JSON.stringify(out, null, 2);
                })()}
              </pre>
            </details>
          )}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <Link to="/feed" className="btn btn-signal">View in live feed →</Link>
            <Link to="/leaderboard" className="btn btn-ghost">Leaderboard</Link>
            <button className="btn btn-ghost" onClick={resetHire}>Hire another</button>
          </div>
        </div>
      )}

      {stage === 'error' && error && !identity && (
        <div className="panel" style={{ padding: 20, maxWidth: 560, marginTop: 20 }}>
          <p className="micro" style={{ color: 'var(--color-bad)', margin: '0 0 10px' }}>hire failed</p>
          <p style={{ color: 'var(--color-bad)', fontSize: 13.5, margin: '0 0 12px' }}>{error}</p>
          <button className="btn btn-ghost" onClick={() => setStage('idle')}>Try again</button>
        </div>
      )}

      {hires.length > 0 && (
        <div style={{ marginTop: 36, maxWidth: 720 }}>
          <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>my hires</p>
          <div className="panel" style={{ padding: '2px 0' }}>
            {hires.slice(0, 10).map((h) => {
              const fact = facts.find((f: any) => f.requestId === h.requestId);
              const status: string = fact?.outcome
                ?? (Date.now() - h.createdAt < HIRE_STORAGE_MAX_AGE_MS ? 'on the rail' : 'no receipt');
              const out = outputs[h.requestId]?.output ?? h.output;
              const color = statusColor(status);
              const customProvider = h.providerNametag && h.providerNametag !== DAEMONS.provider.nametag;
              return (
                <div key={h.requestId} style={{ padding: '12px 16px', borderBottom: '1px solid var(--color-line)' }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ width: 8, height: 8, alignSelf: 'center', flexShrink: 0, background: color, boxShadow: status === 'on the rail' ? `0 0 8px ${color}` : 'none' }} />
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13.5, fontWeight: 600 }}>{h.jobType}</span>
                    {customProvider && (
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
                  {out !== undefined && (
                    <details style={{ marginTop: 8, paddingLeft: 18 }}>
                      <summary className="micro" style={{ cursor: 'pointer', color: 'var(--color-signal)' }}>job output</summary>
                      <pre style={{ margin: '8px 0 0', padding: 10, maxHeight: 220, overflow: 'auto', background: 'rgba(0,0,0,.35)', fontSize: 11.5 }}>
                        {typeof out === 'string' ? out : JSON.stringify(out, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
          {!identity && (
            <p className="micro" style={{ color: 'var(--color-dim)', marginTop: 10 }}>
              connect the wallet that hired to pull job outputs from your messages.
            </p>
          )}
        </div>
      )}
      </div>
    </>
  );
}
