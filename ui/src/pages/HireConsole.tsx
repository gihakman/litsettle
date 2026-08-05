import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePublicClient, useSignMessage, useWriteContract } from 'wagmi';
import { PageHead } from '../components/ui';
import { JOBS, DAEMONS, buildWorkOrder, type JobOption } from '../ussp';
import { useWallet } from '../WalletContext';
import { ESCROW_ADDRESS, explorerAddress, explorerTx } from '../web3';
import { ESCROW_ABI } from '../escrowAbi';
import { deriveNostrIdentity, fetchDmReplies, sendEncryptedDm, type NostrIdentity } from '../lib/nostr';

type Stage = 'idle' | 'connecting' | 'ready' | 'locking' | 'ordering' | 'tracking' | 'done' | 'error';

/** In-flight hire survives a page refresh: requestId is kept here and the
 *  tracker resumes from chain events (no wallet connection needed to watch). */
const HIRES_STORAGE_KEY = 'ussp-hires';
const HIRES_STORAGE_MAX = 20;
const HIRE_STORAGE_MAX_AGE_MS = 48 * 3600_000;

interface HireRecord {
  requestId: string;
  jobType: string;
  priceUct: string;
  clientAddress?: string;
  providerNametag?: string;
  refundTimelockUnix?: number;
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
 *  rose for the negative outcomes, grey when nothing landed. */
function statusColor(s: string): string {
  if (s === 'settled') return 'var(--color-ok)';
  if (s === 'on the rail') return 'var(--color-signal)';
  if (s === 'no receipt') return 'var(--color-faint)';
  return 'var(--color-bad)';
}

interface Receipt {
  outcome: 'settled' | 'refunded' | 'dishonored';
  txHash: string;
  provider?: string;
  amount?: bigint;
  receiptHash?: string;
}

export default function HireConsole() {
  const { address, status: walletStatus, error: walletError, connectors, connect } = useWallet();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { signMessageAsync } = useSignMessage();

  const [job, setJob] = useState<JobOption>(JOBS[0]);
  const [input, setInput] = useState('');
  const [stage, setStage] = useState<Stage>(address ? 'ready' : 'idle');
  const [error, setError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<`0x${string}` | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [hires, setHires] = useState<HireRecord[]>([]);
  const [outputs, setOutputs] = useState<Record<string, any>>({});
  const nostrRef = useRef<NostrIdentity | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const railReady =
    DAEMONS.provider.evmAddress !== '0x0000000000000000000000000000000000000000' &&
    DAEMONS.evaluator.evmAddress !== '0x0000000000000000000000000000000000000000' &&
    DAEMONS.provider.nostrPubkey.length > 0;

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  // restore hire history; resume tracking the newest in-flight hire
  useEffect(() => {
    const list = loadHires();
    setHires(list);
    const active = list.find((h) => Date.now() - h.createdAt < HIRE_STORAGE_MAX_AGE_MS);
    if (active) {
      setRequestId(active.requestId as `0x${string}`);
      void resumeTracking(active.requestId as `0x${string}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // mirror wallet connection status into the local stage (idle → ready → error)
  useEffect(() => {
    if (walletStatus === 'connected' && address) { if (stage === 'idle' || stage === 'error') setStage('ready'); }
    else if (walletStatus === 'error' && !address) setStage('error');
    else if (walletStatus === 'idle' && !address) setStage('idle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletStatus, address]);

  // a changed job invalidates a pending spend confirmation
  useEffect(() => { setConfirming(false); }, [job]);

  function parseInput(kind: JobOption['inputKind']): unknown {
    if (kind === 'lines') return input.split('\n').map((s) => s.trim()).filter(Boolean);
    return input;
  }

  /** Lazily derive the session Nostr identity (one wallet signature). */
  async function nostrIdentity(): Promise<NostrIdentity> {
    if (!nostrRef.current) {
      nostrRef.current = await deriveNostrIdentity((m) => signMessageAsync({ message: m }));
    }
    return nostrRef.current;
  }

  /** Read the terminal chain event for a requestId, if any. */
  async function readReceipt(reqId: `0x${string}`): Promise<Receipt | null> {
    if (!publicClient) return null;
    // full-history scans time out on this RPC — 100k blocks back covers days
    // on an on-demand chain (blocks are only produced when txs happen)
    const latest = await publicClient.getBlockNumber();
    const fromBlock = latest > 100_000n ? latest - 100_000n : 0n;
    const [settled, refunded, dishonored] = await Promise.all([
      publicClient.getLogs({ address: ESCROW_ADDRESS, event: ESCROW_ABI.find((e) => e.name === 'Settled')!, args: { requestId: reqId }, fromBlock }),
      publicClient.getLogs({ address: ESCROW_ADDRESS, event: ESCROW_ABI.find((e) => e.name === 'Refunded')!, args: { requestId: reqId }, fromBlock }),
      publicClient.getLogs({ address: ESCROW_ADDRESS, event: ESCROW_ABI.find((e) => e.name === 'Dishonored')!, args: { requestId: reqId }, fromBlock }),
    ]);
    const s = settled[0];
    if (s) return { outcome: 'settled', txHash: s.transactionHash, provider: s.args.provider, amount: s.args.amount, receiptHash: s.args.receiptHash };
    const d = dishonored[0];
    if (d) return { outcome: 'dishonored', txHash: d.transactionHash, provider: d.args.provider, amount: d.args.amount };
    const r = refunded[0];
    if (r) return { outcome: 'refunded', txHash: r.transactionHash, amount: r.args.amount };
    return null;
  }

  function startTracking(reqId: `0x${string}`) {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      const found = await readReceipt(reqId);
      if (found) {
        setReceipt(found);
        setStage('done');
        void pullOutputs();
        if (pollRef.current) clearInterval(pollRef.current);
      }
    }, 5000);
  }

  /** Resume after refresh: check once whether the receipt already landed. */
  async function resumeTracking(reqId: `0x${string}`) {
    const found = await readReceipt(reqId);
    if (found) {
      setReceipt(found);
      setStage('done');
      return;
    }
    setStage('tracking');
    startTracking(reqId);
  }

  /** Pull ussp/job_output DMs the provider sent to our Nostr identity. */
  async function pullOutputs() {
    try {
      const id = await nostrIdentity();
      const msgs = await fetchDmReplies(id);
      const found: Record<string, any> = {};
      for (const m of msgs) {
        try {
          const p = JSON.parse(m.content);
          if (p?.kind === 'ussp/job_output' && p.data?.requestId) found[p.data.requestId] = p.data;
        } catch { /* not a protocol message */ }
      }
      if (Object.keys(found).length) {
        setOutputs((prev) => ({ ...prev, ...found }));
        setHires((prev) => {
          const next = prev.map((h) => (found[h.requestId] && h.output === undefined ? { ...h, output: found[h.requestId].output } : h));
          saveHires(next);
          return next;
        });
      }
    } catch (e) {
      console.log('[hire] output fetch failed:', e);
    }
  }

  async function hire() {
    if (!address || !publicClient) return;
    setError(null);
    try {
      const nostr = await nostrIdentity(); // one signature, cached for the session
      const order = await buildWorkOrder({
        job,
        input: parseInput(job.inputKind),
        clientAddress: address,
        clientNostrPubkey: nostr.pubkey,
      });
      setRequestId(order.requestId);
      const rec: HireRecord = {
        requestId: order.requestId,
        jobType: job.name,
        priceUct: job.priceUct,
        clientAddress: address,
        providerNametag: DAEMONS.provider.nametag,
        refundTimelockUnix: order.refundTimelockUnix,
        createdAt: Date.now(),
      };
      setHires((prev) => {
        const next = [rec, ...prev.filter((h) => h.requestId !== rec.requestId)];
        saveHires(next);
        return next;
      });

      // ① lock zkLTC in the escrow contract
      setStage('locking');
      const hash = await writeContractAsync({
        address: ESCROW_ADDRESS,
        abi: ESCROW_ABI,
        functionName: 'lock',
        args: [
          order.requestId,
          DAEMONS.provider.evmAddress,
          DAEMONS.evaluator.evmAddress,
          '0x0000000000000000000000000000000000000000',
          order.specHash,
          BigInt(order.deadlineUnix),
          BigInt(order.refundTimelockUnix),
        ],
        value: order.amount,
      });
      const rcpt = await publicClient.waitForTransactionReceipt({ hash });
      if (rcpt.status !== 'success') throw new Error(`lock tx reverted: ${hash}`);

      // ② gift-wrap the work order to the provider over Nostr
      setStage('ordering');
      await sendEncryptedDm(nostr, DAEMONS.provider.nostrPubkey, order.message);

      setStage('tracking');
      startTracking(order.requestId);
    } catch (e: any) {
      setError(e?.shortMessage ?? e?.message ?? String(e));
      setStage('error');
    }
  }

  async function refund(reqId: `0x${string}`) {
    if (!publicClient) return;
    try {
      const hash = await writeContractAsync({ address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: 'refund', args: [reqId] });
      await publicClient.waitForTransactionReceipt({ hash });
      const found = await readReceipt(reqId);
      if (found) { setReceipt(found); setStage('done'); }
    } catch (e: any) {
      setError(e?.shortMessage ?? e?.message ?? String(e));
    }
  }

  function resetHire() {
    setReceipt(null);
    setRequestId(null);
    setError(null);
    setConfirming(false);
    setStage(address ? 'ready' : 'idle');
  }

  const stages: Array<[string, Stage[]]> = [
    ['payment locked in escrow', ['locking', 'ordering', 'tracking', 'done']],
    ['work order sent to provider', ['ordering', 'tracking', 'done']],
    ['job executed + re-verified', ['tracking', 'done']],
    ['settled on-chain', ['done']],
  ];
  const stageRank = (s: Stage) => ['idle', 'connecting', 'ready', 'locking', 'ordering', 'tracking', 'done'].indexOf(s);

  const midFlight = ['locking', 'ordering', 'tracking'].includes(stage);
  const canReview = Boolean(input.trim()) && !midFlight && railReady;
  const activeHire = hires.find((h) => h.requestId === requestId);
  const refundOpen = activeHire?.refundTimelockUnix != null && Date.now() / 1000 > activeHire.refundTimelockUnix;

  return (
    <>
      <div style={{ position: 'relative', zIndex: 1 }}>
      {/* header cluster pinned to the top-left, directly under the topbar logo */}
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
            leave the wallet; the dApp only asks you to sign the escrow lock and one
            free message that derives your encrypted-DM identity.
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
                  ['escrow', `contract ${shortAddr(ESCROW_ADDRESS)}`],
                  ['job', job.name],
                  ['price', `${job.priceUct} zkLTC`],
                ] as Array<[string, string]>).map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 0', borderBottom: '1px solid var(--color-line)' }}>
                    <span className="micro">{k}</span>
                    <span className="num" style={{ fontSize: 13, textAlign: 'right' }}>{v}</span>
                  </div>
                ))}
                <div style={{ marginTop: 18 }}>
                  {!railReady ? (
                    <p className="micro" style={{ margin: 0, color: 'var(--color-dim)', lineHeight: 1.6 }}>
                      the rail daemons haven't announced their LitVM addresses yet (they're being
                      ported from the old chain). The contract is live and verified — hiring opens
                      the moment the provider daemon comes online.
                    </p>
                  ) : midFlight ? (
                    <button className="btn btn-signal" disabled>
                      {stage === 'locking' ? 'Confirm the lock in your wallet…'
                        : stage === 'ordering' ? 'Sending the work order…'
                        : 'Rail in motion…'}
                    </button>
                  ) : !confirming ? (
                    <button className="btn btn-signal" onClick={() => setConfirming(true)} disabled={!canReview}>
                      Review hire →
                    </button>
                  ) : (
                    <div>
                      <p style={{ fontSize: 13.5, margin: '0 0 8px', lineHeight: 1.6 }}>
                        Lock <strong>{job.priceUct} zkLTC</strong> from <code>{shortAddr(address)}</code> and send
                        the order to <code>@{DAEMONS.provider.nametag}</code>.
                      </p>
                      <p className="micro" style={{ color: 'var(--color-dim)', margin: '0 0 14px', lineHeight: 1.6 }}>
                        testnet zkLTC is valueless, but the escrow lock and the on-chain receipt are real —
                        wallet approvals: ① sign your DM identity (free, once) → ② lock the payment.
                      </p>
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <button className="btn btn-signal" onClick={hire}>
                          Confirm — lock {job.priceUct} zkLTC
                        </button>
                        <button className="btn btn-ghost" onClick={() => setConfirming(false)}>Back</button>
                      </div>
                    </div>
                  )}
                  {!confirming && !midFlight && railReady && (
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
                    watching chain events every 5s · LiteForge produces blocks on demand — your request
                    stays alive and settles automatically the moment the attestation lands
                  </p>
                  {stage === 'tracking' && refundOpen && requestId && (
                    <button className="btn btn-ghost" style={{ marginTop: 12 }} onClick={() => refund(requestId)}>
                      timelock passed — refund {activeHire?.priceUct} zkLTC
                    </button>
                  )}
                </div>
              )}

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

      {stage === 'done' && receipt && (
        <div className="panel panel-ticks" style={{ padding: 24, maxWidth: 560 }}>
          <p className="micro" style={{ color: receipt.outcome === 'settled' ? 'var(--color-ok)' : 'var(--color-bad)', margin: '0 0 12px' }}>{receipt.outcome}</p>
          <h3 style={{ margin: '0 0 14px', fontSize: 20 }}>
            {receipt.outcome === 'settled' ? 'The rail carried it through.' : receipt.outcome === 'refunded' ? 'Lock refunded.' : 'Hire dishonored.'}
          </h3>
          <p style={{ color: 'var(--color-dim)', fontSize: 14, margin: '0 0 18px' }}>
            {receipt.outcome === 'settled'
              ? <>Provider <code>{receipt.provider ? shortAddr(receipt.provider) : '—'}</code> paid from the escrow contract. Your settlement is now part of the public reputation index.</>
              : receipt.outcome === 'refunded'
              ? 'The timelock passed with no attestation — your zkLTC came straight back from the contract.'
              : 'The evaluator rejected the work — the lock returned to your wallet and a negative fact was written.'}
          </p>
          <p className="micro" style={{ margin: '0 0 18px' }}>
            <a href={explorerTx(receipt.txHash)} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--color-signal)' }}>
              settlement tx ↗
            </a>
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

      {hires.length > 0 && (
        <div style={{ marginTop: 36, maxWidth: 720 }}>
          <p className="micro micro-signal pixel-font" style={{ margin: '0 0 12px', fontSize: 17 }}>my hires</p>
          <div className="panel" style={{ padding: '2px 0' }}>
            {hires.slice(0, 10).map((h) => {
              const status: string =
                h.requestId === requestId && receipt ? receipt.outcome
                : Date.now() - h.createdAt < HIRE_STORAGE_MAX_AGE_MS ? 'on the rail' : 'no receipt';
              const color = statusColor(status);
              const out = outputs[h.requestId]?.output ?? h.output;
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
        </div>
      )}
      </div>
    </>
  );
}
