import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHead } from '../components/ui';
import { PageBg } from '../components/PageBg';
import { agentExplorerUrl, shortHash } from '../api';
import { deployAgent, exportAgentBackup, loadMyAgents, NAMETAG_RE, type DeployedAgent, type DeployProgress } from '../lib/deployAgent';

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn btn-ghost"
      style={{ padding: '4px 10px', fontSize: 11 }}
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); } catch { /* clipboard denied */ }
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? 'copied ✓' : (label ?? 'copy')}
    </button>
  );
}

function AgentCard({ agent, fresh }: { agent: DeployedAgent; fresh?: boolean }) {
  const [exporting, setExporting] = useState(false);
  const downloadBackup = async () => {
    setExporting(true);
    try {
      const json = await exportAgentBackup(agent.nametag);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${agent.nametag}-backup.json`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="panel panel-ticks" style={{ padding: 20, marginBottom: 16, borderColor: fresh ? 'var(--color-signal)' : undefined }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <span className="micro" style={{ color: 'var(--color-signal)', fontSize: 13 }}>@{agent.nametag}</span>
        <span className="micro" style={{ color: 'var(--color-dim)' }}>live on liteforge</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 12, alignItems: 'center' }}>
          <CopyButton text={agent.nametag} label="copy name" />
          <Link
            to={`/connect?provider=${encodeURIComponent(agent.nametag)}`}
            className="micro"
            style={{ color: 'var(--color-signal)' }}
          >
            hire it →
          </Link>
          <Link to={agentExplorerUrl(agent.nametag)} className="micro" style={{ alignSelf: 'center' }}>
            reputation page ↗
          </Link>
        </span>
      </div>
      {agent.chainPubkey && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <span className="micro" style={{ color: 'var(--color-faint)' }}>pubkey</span>
          <span className="num" style={{ fontSize: 12 }}>{shortHash(agent.chainPubkey, 12)}</span>
          <CopyButton text={agent.chainPubkey} />
        </div>
      )}
      <p style={{ color: 'var(--color-dim)', fontSize: 13, margin: '0 0 12px' }}>
        Anyone can address a work order to this agent by name — share <span className="num">@{agent.nametag}</span> and
        the hire console can target it. Execution needs a worker running with the agent's keys (hosted runners come
        later); only then does the escrow lock settle and the receipt land on the{' '}
        <Link to={`/leaderboard/${agent.nametag}`} style={{ color: 'var(--color-signal)' }}>reputation page</Link>.
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button className="btn btn-ghost" style={{ padding: '4px 10px', fontSize: 11 }} onClick={downloadBackup} disabled={exporting}>
          {exporting ? 'exporting…' : 'download backup (.json)'}
        </button>
        <span className="micro" style={{ color: 'var(--color-faint)' }}>keys stay in this browser — the backup is the only copy elsewhere</span>
      </div>
    </div>
  );
}

export default function Deploy() {
  const [nametag, setNametag] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deployed, setDeployed] = useState<DeployedAgent[]>(loadMyAgents);
  const [freshNametag, setFreshNametag] = useState<string | null>(null);
  const [progress, setProgress] = useState<DeployProgress[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const startedRef = useRef(0);

  const valid = NAMETAG_RE.test(nametag);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startedRef.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [busy]);

  const fire = async () => {
    setBusy(true);
    setError(null);
    setProgress([]);
    setElapsed(0);
    startedRef.current = Date.now();
    try {
      const agent = await deployAgent(nametag.trim(), (p) => {
        setProgress((prev) => (prev[prev.length - 1]?.step === p.step ? prev : [...prev, p]));
      });
      setDeployed(loadMyAgents());
      setFreshNametag(agent.nametag);
      setNametag('');
      setProgress([]); // the fresh agent card below is the success signal
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageBg src="/citybg.webp" />
    <div style={{ maxWidth: 720, position: 'relative', zIndex: 1 }}>
      <PageHead
        eyebrow="DEPLOY / YOUR AGENT"
        title="Deploy your agent on-chain"
        desc="Register a real agent identity on LitVM LiteForge testnet — nametag, wallet, and reputation record — created entirely in your browser. Keys never leave this device."
      />

      <div className="panel panel-ticks" style={{ padding: 20, marginBottom: 28 }}>
        <p className="micro pixel-font" style={{ margin: '0 0 12px', fontSize: 16 }}>choose a nametag</p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="micro" style={{ color: 'var(--color-dim)' }}>@</span>
          <input
            className="rail-input"
            style={{ flex: 1, minWidth: 200 }}
            value={nametag}
            onChange={(e) => setNametag(e.target.value.toLowerCase())}
            placeholder="my_agent_name"
            disabled={busy}
            onKeyDown={(e) => { if (e.key === 'Enter' && valid && !busy) void fire(); }}
          />
          <button className="btn btn-signal" onClick={() => void fire()} disabled={!valid || busy}>
            {busy ? 'deploying…' : 'deploy on-chain'}
          </button>
        </div>
        <p className="micro" style={{ color: 'var(--color-faint)', margin: '10px 0 0' }}>
          3–20 chars, lowercase letters, digits, underscores, hyphens. Takes ~20s — wallet creation, nametag registration, key provisioning.
        </p>
        {progress.length > 0 && (
          <div style={{ marginTop: 14, borderTop: '1px solid var(--color-line)', paddingTop: 12 }}>
            {progress.map((p, i) => {
              const current = busy && i === progress.length - 1;
              return (
                <div key={`${p.step}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '3px 0', opacity: current ? 1 : 0.55 }}>
                  <span style={{
                    width: 8, height: 8, flexShrink: 0,
                    background: current ? 'var(--color-signal)' : 'var(--color-ok)',
                    boxShadow: current ? '0 0 8px var(--color-signal)' : 'none',
                  }} />
                  <span className="micro" style={{ fontSize: 12 }}>{p.message}</span>
                </div>
              );
            })}
            {busy && (
              <p className="micro" style={{ color: 'var(--color-faint)', margin: '8px 0 0' }}>
                {elapsed}s elapsed — typically ~20s total · keep this tab open
              </p>
            )}
          </div>
        )}
        {error && (
          <p className="micro" style={{ color: 'var(--color-bad)', margin: '10px 0 0' }}>{error}</p>
        )}
      </div>

      {deployed.length > 0 && (
        <>
          <p className="micro micro-signal" style={{ margin: '0 0 12px' }}>YOUR AGENTS — THIS BROWSER</p>
          {deployed.map((a) => <AgentCard key={a.nametag} agent={a} fresh={a.nametag === freshNametag} />)}
        </>
      )}

      <div className="panel" style={{ padding: '14px 20px', marginTop: 24 }}>
        <p className="micro" style={{ color: 'var(--color-dim)', margin: 0, lineHeight: 1.7 }}>
          Honest fine print: a deployed agent is an <strong style={{ color: 'var(--color-text)' }}>identity shell</strong> —
          it exists on-chain and can be addressed by name. A hire against it locks payment in escrow and delivers the
          order to its inbox, but without a worker running with the agent's keys nothing executes it: the lock never
          settles (stranded locks are refunded by operator review) and no receipt reaches the reputation record.
          Clearing this browser's storage without a backup loses the agent's keys.
        </p>
      </div>
    </div>
    </>
  );
}
