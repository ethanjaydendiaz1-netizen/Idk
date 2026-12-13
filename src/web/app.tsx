import { DatasetDetail, Datasets } from './datasets.tsx';
import { Library, LibraryDetail } from './library.tsx';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { PIECE_FILTERS } from './piece-filters.ts';
import { api, Field, Loaded, useLoad } from './lib.tsx';
import { Analyse } from './analyse.tsx';
import { Rewards } from './rewards.tsx';
import { Play } from './play.tsx';
import { Reviewers } from './reviewers.tsx';
import { FairPlayReview } from './fairplay-admin.tsx';
import { GameReview } from './review.tsx';
import { Contribute, ContributionBar } from './contribute.tsx';
import { EngineDetail, Engines } from './engines.tsx';
import { ExperimentDetail, Experiments, ExperimentTable, type Experiment } from './experiments.tsx';

const NAV = [['', 'Overview'], ['play', 'Play'], ['review', 'Review'], ['analyse', 'Analyse'], ['rewards', 'Rewards'], ['contribute', 'Contribute'], ['engines', 'Engines'], ['experiments', 'Experiments'], ['datasets', 'Datasets'], ['library', 'Library'], ['docs', 'Documentation'], ['settings', 'Settings']] as const;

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
  ['#/play', 'Play a game', 'Against the computer, engine against engine, or rated games online. Ten variants.'],
  ['#/review', 'Review a game', 'Every move classified and explained. Paste a PGN from anywhere.'],
  ['#/rewards', 'Earn rewards', 'Points for playing and for helping. Boards, pieces and perks.'],
  ['#/contribute', 'Lend your computer', 'Leave a tab open to run engine tests for the network.'],
] as const;

function Overview() {
  const q = useLoad<{ games: number; engines: number; versions: number; builds: number; experiments: number; activeWorkers: number; positionsAnalysed: number; jobs: Record<string, number>; recentExperiments: Experiment[] }>('/overview');
  return (
    <>
      <header className="page"><h1>Where engines disagree, look closer</h1></header>
      <p className="lede">Play, review your games and help engines get stronger. Every game and every test result here is checked by the server before it counts.</p>
      <ul className="start" aria-label="Start here">
        {START.map(([href, title, text]) => <li key={href}><a href={href}><b>{title}</b><span>{text}</span></a></li>)}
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
    : section === 'rewards' ? <Rewards />
    : section === 'docs' ? <Docs /> : section === 'settings' ? <Settings session={session} refresh={refresh} />
    : <p className="empty">That page does not exist. <a href="#/">Go to the overview</a>.</p>;

  return (
    <div className="shell">
      {/* The SVG filters that sculpt drawn pieces; a fixed string from piece-filters.ts, no user input. */}
      <div className="svg-defs" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PIECE_FILTERS }} />
      <nav aria-label="Main">
        <div className="nav-top">
          <a className="brand" href="#/"><b>UCRN</b><span>Universal Chess Research Network</span></a>
          <button type="button" className="menu-toggle" aria-expanded={menu} aria-controls="main-menu" onClick={() => setMenu(m => !m)}>{menu ? 'Close' : 'Menu'}</button>
        </div>
        <ul id="main-menu" className={menu ? 'open' : undefined}>{NAV.map(([path, label]) => <li key={path}><a href={`#/${path}`} onClick={() => setMenu(false)} aria-current={(section ?? '') === path ? 'page' : undefined}>{label}</a></li>)}</ul>
        <p className={`who ${menu ? 'open' : ''}`}>{session.admin ? 'Administrator' : 'Read only'}</p>
      </nav>
      <main>{section !== 'contribute' && <ContributionBar />}{!online && <p className="notice bad" role="status">You are offline. Nothing can be loaded or saved until you reconnect.</p>}{page}</main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
