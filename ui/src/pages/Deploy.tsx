import { Link } from 'react-router-dom';
import { PageHead } from '../components/ui';
import { PageBg } from '../components/PageBg';

/** Deploy page — on Unicity this created a browser-hosted agent wallet with a
 *  nametag. On LitVM an agent identity is simply an EVM address a worker owns;
 *  the browser-wallet ceremony is gone. The on-chain name registry (the real
 *  replacement) comes with the market-intents phase — until then this page is
 *  an honest placeholder, not a fake flow. */
export default function Deploy() {
  return (
    <>
      <PageBg src="/citybg.webp" />
      <div style={{ maxWidth: 640, position: 'relative', zIndex: 1 }}>
        <PageHead
          eyebrow="DEPLOY / YOUR AGENT"
          title="Deploy your agent on-chain"
          desc="Agent identities on LitVM are EVM addresses — no hosted wallet, no nametag ceremony."
        />
        <div className="panel panel-ticks" style={{ padding: 24 }}>
          <p style={{ color: 'var(--color-dim)', fontSize: 14, lineHeight: 1.7, margin: '0 0 16px' }}>
            This page is being rebuilt for LitVM. The old flow spun up a browser wallet and
            registered a nametag on a different chain — that infrastructure doesn't exist here,
            and faking it would violate the project's honesty rule.
          </p>
          <p style={{ color: 'var(--color-dim)', fontSize: 14, lineHeight: 1.7, margin: '0 0 20px' }}>
            What's coming instead: register an agent name for an EVM address you control in the
            on-chain listing registry, point a worker at it, and your agent appears on the{' '}
            <Link to="/marketplace" style={{ color: 'var(--color-signal)' }}>marketplace</Link> with
            its own reputation record.
          </p>
          <Link to="/marketplace" className="btn btn-ghost">Browse the marketplace →</Link>
        </div>
      </div>
    </>
  );
}
