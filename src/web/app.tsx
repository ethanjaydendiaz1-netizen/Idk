import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Analyse } from './analyse.tsx';
import { Contribute, ContributionBar } from './contribute.tsx';
import { useCosmetics } from './cosmetics.ts';
import { DatasetDetail, Datasets } from './datasets.tsx';
import { EngineDetail, Engines } from './engines.tsx';
import { ExperimentDetail, Experiments } from './experiments.tsx';
import { Help } from './help.tsx';
import { Home } from './home.tsx';
import { Icon, Mark } from './icons.tsx';
import { api } from './lib.tsx';
import { Library, LibraryDetail } from './library.tsx';
import { useMe } from './me.ts';
import { PIECE_FILTERS } from './piece-filters.ts';
import { Play } from './play.tsx';
import { startPrefs } from './prefs.ts';
import { Puzzles } from './puzzles.tsx';
import { Rewards } from './rewards.tsx';
import { GameReview } from './review.tsx';
import { Settings, type Session } from './settings.tsx';

const NAV_GROUPS = [
  ['Chess', [['', 'Home'], ['play', 'Play'], ['puzzles', 'Puzzles'], ['review', 'Review'], ['analyse', 'Analyse']]],
  ['You', [['rewards', 'Shop & rewards'], ['contribute', 'Contribute']]],
  ['Research', [['engines', 'Engines'], ['experiments', 'Experiments'], ['datasets', 'Datasets'], ['library', 'Library']]],
  ['Help', [['docs', 'Help'], ['settings', 'Settings']]],
] as const;
const TITLES: Record<string, string> = Object.fromEntries(NAV_GROUPS.flatMap(g => g[1].map(([path, label]) => [path, label])));
/** The bar at the bottom of a phone's screen; everything else is behind Menu. */
const PHONE = [['', 'Home'], ['play', 'Play'], ['puzzles', 'Puzzles'], ['rewards', 'Shop']] as const;

/** Who is using the site: the administrator, a player with a reward key, or a guest. */
function Who({ admin }: { admin: boolean }) {
  const { key } = useCosmetics(), me = useMe();
  if (admin) return <p className="who admin"><a href="#/settings">Administrator</a></p>;
  if (!key) return <p className="who guest"><a href="#/rewards/key">Playing as a guest</a><small>Make a key to keep a rating and points</small></p>;
  return <p className="who player"><a href="#/rewards/perks"><b>{me ? <>{me.rating.value}{me.rating.provisional && '?'}</> : '…'}</b> rating</a><a href="#/rewards"><b>{me ? me.balance.toLocaleString('en') : '…'}</b> points</a></p>;
}

function App() {
  const read = () => location.hash.replace(/^#\/?/, '').split('?')[0]!.replace(/^help(?=\/|$)/, 'docs').split('/');
  const [[section, id], setRoute] = useState(read);
  const [menu, setMenu] = useState(false);
  const [session, setSession] = useState<Session>({ configured: true, admin: false });
  const [online, setOnline] = useState(navigator.onLine);
  const refresh = useCallback(() => { api<Session>('/admin/session').then(setSession, () => setSession({ configured: true, admin: false })); }, []);
  useEffect(() => {
    let last = read()[0];
    const route = () => { const r = read(); setRoute(r); setMenu(false); if (r[0] !== 'docs' || last !== 'docs' || !r[1]) window.scrollTo(0, 0); last = r[0]; refresh(); };
    const net = () => setOnline(navigator.onLine);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    addEventListener('hashchange', route); addEventListener('online', net); addEventListener('offline', net); addEventListener('keydown', esc);
    refresh();
    return () => { removeEventListener('hashchange', route); removeEventListener('online', net); removeEventListener('offline', net); removeEventListener('keydown', esc); };
  }, [refresh]);
  const here = section ?? '';
  useEffect(() => { document.title = here && TITLES[here] ? `${TITLES[here]} · UCRN` : 'UCRN: play chess and review your games'; }, [here]);

  const page = !section ? <Home />
    : section === 'engines' ? (id ? <EngineDetail key={id} id={id} admin={session.admin} /> : <Engines admin={session.admin} />)
    : section === 'play' ? <Play key={id ?? ''} id={id} />
    : section === 'puzzles' ? <Puzzles tab={id ?? ''} />
    : section === 'analyse' ? <Analyse admin={session.admin} />
    : section === 'review' ? <GameReview key={id ?? 'local'} id={id ?? 'local'} />
    : section === 'contribute' ? <Contribute admin={session.admin} />
    : section === 'experiments' ? (id ? <ExperimentDetail key={id} id={id} admin={session.admin} /> : <Experiments admin={session.admin} />)
    : section === 'datasets' ? (id ? <DatasetDetail key={id} id={id} admin={session.admin} /> : <Datasets admin={session.admin} />)
    : section === 'library' ? (id ? <LibraryDetail key={id} id={id} admin={session.admin} /> : <Library admin={session.admin} />)
    : section === 'rewards' ? <Rewards tab={id ?? ''} />
    : section === 'docs' ? <Help section={id} /> : section === 'settings' ? <Settings session={session} refresh={refresh} />
    : <div className="empty"><h1>That page does not exist</h1><p><a href="#/">Go to the home page</a></p></div>;

  return (
    <div className="shell">
      {/* The SVG filters that sculpt drawn pieces; a fixed string from piece-filters.ts, no user input. */}
      <div className="svg-defs" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PIECE_FILTERS }} />
      <a className="skip" href="#main" onClick={e => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to the page</a>
      <nav aria-label="Main" className="side">
        <a className="brand" href="#/"><span className="mark" aria-hidden="true"><Mark /></span><span><b>UCRN</b><span>Chess Research Network</span></span></a>
        <div id="main-menu" className={menu ? 'nav-groups open' : 'nav-groups'}>
          {NAV_GROUPS.map(([group, items]) => (
            <div className="nav-group" key={group}>
              <h2>{group}</h2>
              <ul>{items.map(([path, label]) => <li key={path}><a href={`#/${path}`} onClick={() => setMenu(false)} aria-current={here === path ? 'page' : undefined}><Icon name={path} />{label}</a></li>)}</ul>
            </div>
          ))}
        </div>
        <Who admin={session.admin} />
      </nav>
      <nav aria-label="Quick" className="phone-bar">
        {PHONE.map(([path, label]) => <a key={path} href={`#/${path}`} onClick={() => setMenu(false)} aria-current={!menu && here === path ? 'page' : undefined}><Icon name={path} />{label}</a>)}
        <button type="button" aria-expanded={menu} aria-controls="main-menu" onClick={() => setMenu(m => !m)}><Icon name={menu ? 'close' : 'menu'} />{menu ? 'Close' : 'Menu'}</button>
      </nav>
      {menu && <div className="menu-shade" onClick={() => setMenu(false)} />}
      <main id="main" tabIndex={-1}>
        {section !== 'contribute' && <ContributionBar />}{!online && <p className="notice bad" role="status">You are offline. Nothing can be loaded or saved until you reconnect.</p>}{page}
        <footer><span>UCRN is free software.</span>{([['docs/playing', 'How to play'], ['docs/fair-play', 'Fair play'], ['docs/privacy', 'Privacy'], ['docs/credits', 'Credits and source code']] as const).map(([to, label]) => <a key={to} href={`#/${to}`}>{label}</a>)}</footer>
      </main>
    </div>
  );
}

startPrefs();
createRoot(document.getElementById('root')!).render(<App />);
