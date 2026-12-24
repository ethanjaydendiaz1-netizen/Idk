import { DatasetDetail, Datasets } from './datasets.tsx';
import { Library, LibraryDetail } from './library.tsx';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { PIECE_FILTERS } from './piece-filters.ts';
import { DEFAULT_EQUIPPED } from '../shared/rewards.ts';
import { api, Board, Field, Loaded, useLoad } from './lib.tsx';
import { Analyse } from './analyse.tsx';
import { Rewards } from './rewards.tsx';
import { Play } from './play.tsx';
import { Reviewers } from './reviewers.tsx';
import { FairPlayReview } from './fairplay-admin.tsx';
import { GameReview } from './review.tsx';
import { Contribute, ContributionBar } from './contribute.tsx';
import { EngineDetail, Engines } from './engines.tsx';
import { ExperimentDetail, Experiments, ExperimentTable, type Experiment } from './experiments.tsx';

const ICON_PATHS: Record<string, string> = {
  '': 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  play: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM10 8.5v7l6-3.5z',
  review: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.5-4.5M8 11l2 2 4-4',
  analyse: 'M4 20h16M5 16l4-5 4 3 6-8',
  rewards: 'M8 4h8v4a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 12v4M8 21h8M10 16h4l1 5H9z',
  contribute: 'M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM10 10h4v4h-4zM10 2v4M14 2v4M10 18v4M14 18v4M2 10h4M2 14h4M18 10h4M18 14h4',
  engines: 'M12 3 3 8l9 5 9-5zM3 13l9 5 9-5',
  experiments: 'M9 3h6M10 3v6L5 19a1.5 1.5 0 0 0 1.3 2h11.4a1.5 1.5 0 0 0 1.3-2L14 9V3M7.5 15h9',
  datasets: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  library: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 21a2 2 0 0 1 2-2h13',
  docs: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M8 13h8M8 17h6',
  settings: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
};
const Icon = ({ name }: { name: string }) =>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON_PATHS[name]} /></svg>;

const NAV_GROUPS = [
  ['Chess', [['', 'Overview'], ['play', 'Play'], ['review', 'Review'], ['analyse', 'Analyse']]],
  ['Community', [['rewards', 'Shop & rewards'], ['contribute', 'Contribute']]],
  ['Research', [['engines', 'Engines'], ['experiments', 'Experiments'], ['datasets', 'Datasets'], ['library', 'Library']]],
  ['Help', [['docs', 'Documentation'], ['settings', 'Settings']]],
] as const;

/** A middlegame from the Queen's Gambit Declined, shown on the overview. */
const HERO_FEN = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R w KQ - 0 8';
const HERO_LOOKS = { ...DEFAULT_EQUIPPED, board: 'board-walnut', pieces: 'pieces-set-cburnett' };

// The loop UCRN is meant to run, with what actually works in this release.
const LOOP = [
  ['Register engines and experiments', 'Working', true],
  ['Coordinate jobs', 'Working', true],
  ['Volunteers compute in the browser', 'Working', true],
  ['Validate submitted results', 'Working', true],
  ['Play engines against each other', 'Working', true],
  ['Find positions where engines disagree', 'Working', true],
  ['Reuse them as datasets', 'Working', true],
] as const;

const START = [
  ['#/play', 'play', 'Play a game', 'Against the computer, engine against engine, or rated games online. Ten variants.'],
  ['#/review', 'review', 'Review a game', 'Every move classified and explained. Paste a PGN from anywhere.'],
  ['#/rewards', 'rewards', 'Earn rewards', 'Points for playing and for helping. Boards, pieces and perks.'],
  ['#/contribute', 'contribute', 'Lend your computer', 'Leave a tab open to run engine tests for the network.'],] as const;

function Overview() {
  const q = useLoad<{ games: number; engines: number; versions: number; builds: number; experiments: number; activeWorkers: number; positionsAnalysed: number; jobs: Record<string, number>; recentExperiments: Experiment[] }>('/overview');
  return (
    <>
      <section className="hero">
        <div>
          <p className="eyebrow">Universal Chess Research Network</p>
          <h1>Where engines disagree, look closer</h1>
          <p className="lede">Play, review your games and help engines get stronger. Every game and every test result here is checked by the server before it counts.</p>
          <div className="cta"><a className="button primary lg" href="#/play">Play now</a><a className="button lg" href="#/review">Review a game</a></div>
        </div>
        <div className="hero-board"><Board fen={HERO_FEN} looks={HERO_LOOKS} /></div>
      </section>
      <ul className="start" aria-label="Start here">
        {START.map(([href, icon, title, text]) => <li key={href}><a href={href}><span className="ic"><Icon name={icon} /></span><b>{title}</b><span>{text}</span></a></li>)}
      </ul>
      <h2>The research loop</h2>
      <p className="muted">UCRN compares chess engines that think in different ways. Workers run position analysis and engine matches; the server checks and stores what they return.</p>
      <ol className="loop">{LOOP.map(([step, when, done]) => <li key={step} className={done ? 'done' : ''}><span>{step}</span><small>{when}</small></li>)}</ol>
      <Loaded q={q}>{d => (
        <>
          <h2>In the registry</h2>
          <dl className="counts">{([['Engines', d.engines], ['Versions', d.versions], ['Builds', d.builds], ['Experiments', d.experiments]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          <h2>Computation</h2>
          <dl className="counts">{([['Jobs waiting', d.jobs.available ?? 0], ['Jobs in progress', (d.jobs.leased ?? 0) + (d.jobs.running ?? 0)], ['Jobs completed', d.jobs.completed ?? 0], ['Positions analysed', d.positionsAnalysed], ['Games played', d.games], ['Workers seen, last 2 min', d.activeWorkers]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          <p className="muted">Counted from the database when this page loaded.</p>
          <h2>Recent experiments</h2>
          {d.recentExperiments.length ? <ExperimentTable items={d.recentExperiments} /> : <p className="empty">None yet. Start by <a href="#/engines">registering an engine</a>.</p>}
        </>
      )}</Loaded>
    </>
  );
}

function Docs() {
  return (
    <>
      <header className="page"><h1>Documentation</h1></header>
      <h2>What works now</h2>
      <p>An engine registry with versions, builds and file hashes. Experiment plans with legal-position checks and a configuration hash. Analysis with Stockfish in your browser, from files checked against their hashes. Position-analysis experiments computed by opted-in browsers or the command-line worker, with leases, retries, validation and stored results. Engine matches from paired openings, with every move checked, match statistics and PGN download. A second engine, Leela Chess Zero, when the site owner has added its network file; it runs in browsers only. A library of research resources with licences and hashes; it records where things are and never serves a file that may not be given out. Datasets of deduplicated positions with a licence, freezing and a checksum, and export; the lab’s top positions can be saved as one. A disagreement lab: two engines analyse the same positions, and a ranked list shows where they differ, with every part of each score shown. Administrator sign-in. A health check at <a href="/api/health">/api/health</a>.</p>
      <h2>Not built yet</h2>
      <p>Self-play and finding positions in large game collections. Training, GPU workers and a desktop worker come later still.</p>
      <h2>Build statuses</h2>
      <dl className="facts"><dt>planned</dt><dd>Recorded without files.</dd><dt>registered</dt><dd>Files and hashes recorded. Not tested, and not approved to run.</dd><dt>approved</dt><dd>Files match this release and an administrator’s browser passed the self-test. The server records what that browser reported.</dd><dt>revoked</dt><dd>Withdrawn. Cannot be selected again.</dd></dl>
      <h2>What a stored result tells you</h2>
      <p>Accepted means the output was well formed and its moves were legal; for a game, that every move was legal and the game had ended. It does not prove that an engine computed it. Each game is played once, by one worker, so match results rest on that worker. When an experiment asks for independent runs of a build that repeats exactly, matching and differing runs are labelled.</p>
      <h2>What a hash tells you</h2>
      <p>It identifies a file exactly. It does not show that the file is safe, correct or built from any particular source.</p>
    </>
  );
}

function Settings({ session, refresh }: { session: Session; refresh: () => void }) {
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const health = useLoad<{ status: string; release: string; schemaVersion: number }>('/health');
  async function signIn(e: FormEvent) {
    e.preventDefault(); setError('');
    try { await api('/admin/session', { method: 'POST', body: JSON.stringify({ secret }) }); setSecret(''); refresh(); }
    catch (x) { setError((x as Error).message); }
  }
  return (
    <>
      <header className="page"><h1>Settings</h1></header>
      <h2>Administrator</h2>
      {!session.configured ? <p className="notice">Sign-in is off. Set the ADMIN_SECRET and SESSION_KEY secrets on the Worker, each at least 24 characters. The README shows how.</p>
        : session.admin ? <><p>You are signed in for up to 8 hours.</p><button onClick={async () => { try { await api('/admin/session', { method: 'DELETE' }); refresh(); } catch (x) { setError((x as Error).message); } }}>Sign out</button></>
        : <form onSubmit={signIn} className="form narrow"><Field label="Administrator secret" wide><input type="password" autoComplete="current-password" required value={secret} onChange={e => setSecret(e.target.value)} /></Field><button className="primary">Sign in</button></form>}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <Reviewers admin={session.admin} />
      {session.admin && <FairPlayReview />}
      <h2>This server</h2>
      <Loaded q={health}>{h => <dl className="facts"><dt>Status</dt><dd>{h.status}</dd><dt>Release</dt><dd>{h.release}</dd><dt>Database schema</dt><dd>{h.schemaVersion}</dd></dl>}</Loaded>
    </>
  );
}

interface Session { configured: boolean; admin: boolean }

function App() {
  const read = () => location.hash.replace(/^#\/?/, '').split('?')[0]!.split('/');
  const [[section, id], setRoute] = useState(read);
  const [menu, setMenu] = useState(false);
  const [session, setSession] = useState<Session>({ configured: true, admin: false });
  const [online, setOnline] = useState(navigator.onLine);
  const refresh = useCallback(() => { api<Session>('/admin/session').then(setSession, () => setSession({ configured: true, admin: false })); }, []);
  useEffect(() => {
    const route = () => { setRoute(read()); setMenu(false); window.scrollTo(0, 0); refresh(); };
    const net = () => setOnline(navigator.onLine);
    addEventListener('hashchange', route); addEventListener('online', net); addEventListener('offline', net);
    refresh();
    return () => { removeEventListener('hashchange', route); removeEventListener('online', net); removeEventListener('offline', net); };
  }, [refresh]);

  const page = !section ? <Overview />
    : section === 'engines' ? (id ? <EngineDetail key={id} id={id} admin={session.admin} /> : <Engines admin={session.admin} />)
    : section === 'play' ? <Play key={id ?? ''} id={id} />
    : section === 'analyse' ? <Analyse admin={session.admin} />
    : section === 'review' ? <GameReview key={id ?? 'local'} id={id ?? 'local'} />
    : section === 'contribute' ? <Contribute admin={session.admin} />
    : section === 'experiments' ? (id ? <ExperimentDetail key={id} id={id} admin={session.admin} /> : <Experiments admin={session.admin} />)
    : section === 'datasets' ? (id ? <DatasetDetail key={id} id={id} admin={session.admin} /> : <Datasets admin={session.admin} />)
    : section === 'library' ? (id ? <LibraryDetail key={id} id={id} admin={session.admin} /> : <Library admin={session.admin} />)
    : section === 'rewards' ? <Rewards tab={id ?? ''} />
    : section === 'docs' ? <Docs /> : section === 'settings' ? <Settings session={session} refresh={refresh} />
    : <p className="empty">That page does not exist. <a href="#/">Go to the overview</a>.</p>;

  return (
    <div className="shell">
      {/* The SVG filters that sculpt drawn pieces; a fixed string from piece-filters.ts, no user input. */}
      <div className="svg-defs" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PIECE_FILTERS }} />
      <nav aria-label="Main">
        <div className="nav-top">
          <a className="brand" href="#/"><span className="mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 21h12v-2H6zM7.5 17.5h9L15.4 10H8.6zM6.5 3.5h2.5v2h2v-2h2v2h2v-2h2.5v4.2L16 9H8L6.5 7.7z" /></svg></span><span><b>UCRN</b><span>Chess Research Network</span></span></a>
          <button type="button" className="menu-toggle" aria-expanded={menu} aria-controls="main-menu" onClick={() => setMenu(m => !m)}>{menu ? 'Close' : 'Menu'}</button>
        </div>
        <div id="main-menu" className={menu ? 'nav-groups open' : 'nav-groups'}>
          {NAV_GROUPS.map(([group, items]) => (
            <div className="nav-group" key={group}>
              <h2>{group}</h2>
              <ul>{items.map(([path, label]) => <li key={path}><a href={`#/${path}`} onClick={() => setMenu(false)} aria-current={(section ?? '') === path ? 'page' : undefined}><Icon name={path} />{label}</a></li>)}</ul>
            </div>
          ))}
        </div>
        <p className={`who${session.admin ? ' admin' : ''}${menu ? ' open' : ''}`}>{session.admin ? 'Administrator' : 'Read only'}</p>
      </nav>
      <main>{section !== 'contribute' && <ContributionBar />}{!online && <p className="notice bad" role="status">You are offline. Nothing can be loaded or saved until you reconnect.</p>}{page}</main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
