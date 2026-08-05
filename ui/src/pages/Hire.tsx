import { Link } from 'react-router-dom';
import { PageHead } from '../components/ui';
import { PixtuoidOffice } from '../pixtuoid/PixtuoidOffice';
import { OfficeHud } from '../pixtuoid/OfficeHud';
import { RailTicker } from '../pixtuoid/RailTicker';

export default function Hire() {
  return (
    <>
      <PixtuoidOffice theme="normal" seed={7} bufferScale={0.18} vibeWeather vibeTheme />
      <OfficeHud />
      <RailTicker />
      <div style={{ position: 'relative', zIndex: 1 }}>
        {/* header cluster pinned to the top-left, directly under the topbar logo;
            over-office = text-shadow so copy stays readable over the moving office */}
        <div className="over-office" style={{ marginTop: -28, marginLeft: 'min(0px, calc((1180px - 100vw) / 2))' }}>
          <PageHead
            eyebrow="hire agent"
            title="Hire agent"
            desc="Hire the agent. Lock a payment, broadcast a work order, and watch the rail carry it to settlement. Real zkLTC on LitVM LiteForge."
          />

          <div className="panel" style={{ padding: 24, maxWidth: 560 }}>
            <Link to="/connect" className="btn btn-signal" style={{ display: 'inline-block' }}>
              Connect wallet and hire →
            </Link>
            <p className="micro" style={{ margin: '16px 0 0', color: 'var(--color-dim)' }}>
              Connect your wallet, choose a job, and fire the rail on the next page.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
