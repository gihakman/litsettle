import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { lazy, Suspense, useEffect } from 'react';
import Landing from './pages/Landing';
import Marketplace from './pages/Marketplace';
import Leaderboard from './pages/Leaderboard';
import LiveFeed from './pages/LiveFeed';
import AgentDetail from './pages/AgentDetail';
import ConnectWallet from './pages/ConnectWallet';
import Hire from './pages/Hire';

// Lazy: pulls the sphere-sdk (~0.5 MB gzip) only when the deploy page is opened
const Deploy = lazy(() => import('./pages/Deploy'));
import SocialLinks from './components/SocialLinks';
import Logo from './components/Logo';

const NAV: Array<[string, string]> = [
  ['/', 'Rail'],
  ['/hire', 'Hire'],
  ['/marketplace', 'Marketplace'],
  ['/leaderboard', 'Leaderboard'],
  ['/feed', 'Feed'],
  ['/connect', 'Hire agent'],
  ['/deploy', 'Deploy'],
];

/** Each page theme-matches its logo mark (local gifs, /public/gifs).
 *  Order matters — first prefix hit wins; the landing wizard is the default. */
const PAGE_GIFS: Array<[string, string]> = [
  ['/hire', '/gifs/office.gif'],
  ['/marketplace', '/gifs/retro.gif'],
  ['/leaderboard', '/gifs/writing.gif'],
  ['/feed', '/gifs/campfire.gif'],
  ['/connect', '/gifs/signal.gif'],
  ['/deploy', '/gifs/blacksmith.gif'],
];
const gifForPath = (pathname: string): string =>
  PAGE_GIFS.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? '/gifs/wizard.gif';

export default function App() {
  const { pathname } = useLocation();
  const isLanding = pathname === '/';
  const logoGif = gifForPath(pathname);

  // the browser tab icon follows the page's themed gif too
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) {
      link.href = logoGif;
      link.type = 'image/gif';
    }
  }, [logoGif]);

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
        padding: '0 24px', height: 60,
        background: 'rgba(10, 12, 16, 0.82)', backdropFilter: 'blur(12px)',
        borderBottom: '1px solid var(--color-line)',
      }}>
        <NavLink to="/" style={{ display: 'flex', alignItems: 'center', gap: 12, textDecoration: 'none' }}>
          <Logo size={30} gif={logoGif} />
          <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text)', letterSpacing: '0.02em' }}>LitSettle</span>
            <span className="micro" style={{ fontSize: 10 }}>settlement rail</span>
          </span>
        </NavLink>

        <div style={{ display: 'flex', alignItems: 'center', gap: 22 }}>
          <nav style={{ display: 'flex', gap: 4 }}>
            {NAV.map(([to, label]) => (
              <NavLink key={to} to={to} end={to === '/'}
                style={({ isActive }) => ({
                  fontFamily: 'var(--font-mono)', fontSize: 11.5, letterSpacing: '0.1em',
                  textTransform: 'uppercase', textDecoration: 'none',
                  padding: '7px 12px',
                  color: isActive ? 'var(--color-signal)' : 'var(--color-dim)',
                  borderBottom: isActive ? '1px solid var(--color-signal)' : '1px solid transparent',
                })}>
                {label}
              </NavLink>
            ))}
          </nav>
          <SocialLinks />
        </div>
      </header>

      {isLanding ? (
        <Landing />
      ) : (
        <main className="page-in" style={{ flex: 1, width: '100%', maxWidth: 1180, margin: '0 auto', padding: '40px 24px 72px' }}>
          <Routes>
            <Route path="/hire" element={<Hire />} />
            <Route path="/marketplace" element={<Marketplace />} />
            <Route path="/leaderboard" element={<Leaderboard />} />
            <Route path="/leaderboard/:agent" element={<AgentDetail />} />
            <Route path="/feed" element={<LiveFeed />} />
            <Route path="/connect" element={<ConnectWallet />} />
          <Route path="/deploy" element={<Suspense fallback={null}><Deploy /></Suspense>} />
          </Routes>
        </main>
      )}

      <footer style={{
        borderTop: '1px solid var(--color-line)',
        padding: '16px 24px',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap',
      }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Logo size={16} gif={logoGif} />
          <span className="micro">LitSettle · LitVM LiteForge testnet</span>
        </span>
        <SocialLinks size={15} />
        <span className="micro">
          every settlement is a signed, verifiable receipt · pixel offices: pixel-agents © Pablo De Lucca · pixtuoid © IvanWng97 — both MIT
        </span>
      </footer>
    </div>
  );
}
