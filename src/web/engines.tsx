// The Engines pages: every engine the site knows (registered ones, the two built in, and the visitor's own), what each can do
// here, its match results, and the exact files behind it.
import { useEffect, useRef, useState } from 'react';
import { EngineIcon } from './engine-icon.tsx';
import { MyEngines } from './play/my-engines-panel.tsx';
import { availableOpponents, type OpponentSpec } from './play/opponents.ts';
import { ENGINE_FILTERS, matchCards, type EngineFilter, type Where } from './listing.ts';
import type { SearchLimit } from '../engine/limits.ts';
import { CATEGORIES, ENVIRONMENTS } from '../shared/labels.ts';
import { matchPackage, type ReleasePackage } from '../shared/release.ts';
import { STUDENT_MODEL, STUDENT_RESULTS } from '../shared/student.ts';
import { loadEngine } from '../engine/load.ts';
import { selfTest } from '../engine/selftest.ts';
import type { BuildItem } from './analyse.tsx';
import { api, CreateForm, Field, Loaded, Status, useLoad } from './lib.tsx';

interface Engine { id: string; name: string; description: string; developer: string | null; category: keyof typeof CATEGORIES; license: string; repositoryUrl: string | null; createdAt: number }
interface FileInfo { path: string; role: string; sizeBytes: number; sha256: string }
interface Version { version: string; build: { capabilities: Record<string, unknown>; id: string; label: string; environment: keyof typeof ENVIRONMENTS; platforms: string; requirements: string; provenance: string; status: string; files: FileInfo[] } }

async function createRecord<T>(path: string, body: unknown) {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body), headers: { 'idempotency-key': crypto.randomUUID() } });
}

/** Registers a package that ships with this release, using its pinned hashes. */
function ShippedEngines({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shipped = useLoad<{ items: (ReleasePackage & { available: boolean })[] }>('/release/engines');
  return (
    <>
      {shipped.data?.items.filter(p => p.available).map(p => <button key={p.id} disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try {
          const existing = (await api<{ items: Engine[] }>('/engines?limit=100')).items.find(e => e.name.toLowerCase() === p.engine.name.toLowerCase());
          const id = existing?.id ?? (await createRecord<{ id: string }>('/engines', p.engine)).id;
          await createRecord(`/engines/${id}/versions`, { version: p.version, build: { ...p.build, environment: 'browser_wasm', status: 'registered', files: p.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 })) } });
          onDone();
          location.hash = `#/engines/${id}`;
        } catch (x) { setError((x as Error).message); }
        setBusy(false);
      }}>Add shipped {p.engine.name} {p.version} ({p.build.label})</button>)}
      {error && <p className="notice bad" role="alert">{error}</p>}
    </>
  );
}

/** Runs the build in this browser and records what it actually did. */
function Approve({ build, onDone }: { build: BuildItem; onDone: () => void }) {
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      <button className="primary" disabled={step !== ''} onClick={async () => {
        setError(''); setStep('Checking files');
        let engine;
        try {
          engine = await loadEngine(build.runtime!);
          const report = await selfTest(engine, setStep, matchPackage(build.runtime!.files)!.limits.selfTest);
          setStep('Saving');
          await api(`/builds/${build.id}/approve`, { method: 'POST', body: JSON.stringify(report) });
          onDone();
        } catch (x) { setError((x as Error).message); }
        finally { engine?.dispose(); setStep(''); }
      }}>Test and approve</button>
      {step && <span role="status" className="muted"> {step}…</span>}
      {error && <p className="notice bad" role="alert">{error}</p>}
    </>
  );
}

const BUILT_IN = {
  student: { name: 'UCRN Student', by: 'This site', licence: 'AGPL-3.0-or-later', category: 'Alpha-beta', summary: 'The engine this site trains. A small alpha-beta search over a small neural network.' },
  bot: { name: 'Variant bot', by: 'This site', licence: 'AGPL-3.0-or-later', category: 'Alpha-beta', summary: 'A small search that knows every game mode here, fog of war included.' },
} as const;
type BuiltInId = keyof typeof BUILT_IN;

const WHERE: Record<Where, string> = { plays: 'Plays in your browser', worker: 'Runs in the desktop worker', waiting: 'Waiting for approval', none: 'No build yet' };
const ORDER: Where[] = ['plays', 'worker', 'waiting', 'none'];
interface EngineCard { key: string; name: string; note: string; summary: string; facts: string[]; where: Where; group: 'site' | 'yours'; href?: string; play?: string; analyse?: string }

function cardsOf(engines: Engine[], builds: BuildItem[], opponents: OpponentSpec[]): EngineCard[] {
  const cards: EngineCard[] = engines.map(e => {
    const own = builds.filter(b => b.engine === e.name), approved = own.filter(b => b.status === 'approved');
    const opponent = opponents.find(o => o.build && own.some(b => b.id === o.build!.id));
    const newest = approved[0] ?? own[0];
    return { key: e.id, name: e.name, note: newest ? `${newest.version}, ${newest.label}${own.length > 1 ? ` and ${own.length - 1} more` : ''}` : 'Registered', summary: e.description,
      facts: [CATEGORIES[e.category], e.license, ...(e.developer ? [e.developer] : [])], group: 'site', href: `#/engines/${e.id}`,
      where: opponent || approved.some(b => b.runtime) ? 'plays' : approved.length ? 'worker' : own.length ? 'waiting' : 'none',
      play: opponent?.id, analyse: approved.find(b => b.runtime)?.id };
  });
  for (const [id, b] of Object.entries(BUILT_IN)) cards.push({ key: id, name: b.name, note: 'Built in', summary: b.summary, facts: [b.category, b.licence, b.by], where: 'plays', group: 'site', href: `#/engines/${id}`, play: id });
  // What a visitor can play comes first.
  cards.sort((a, b) => ORDER.indexOf(a.where) - ORDER.indexOf(b.where));
  for (const o of opponents) if (o.own) cards.push({ key: o.id, name: o.name, note: o.own.fileName, summary: 'Saved in this browser only. Nobody else can see or play it.', facts: [`${(o.own.sizeBytes / 1024 / 1024).toFixed(1)} MB`, o.own.threads ? 'Multi-threaded' : 'One thread', o.own.chess960 ? 'Chess960' : 'Ordinary chess'], where: 'plays', group: 'yours', play: o.id });
  return cards;
}

function Card({ c }: { c: EngineCard }) {
  return (
    <li className="engine-card">
      <div className="engine-card-head"><EngineIcon name={c.name} size={44} /><div><h3>{c.href ? <a href={c.href}>{c.name}</a> : c.name}</h3><small>{c.note}</small></div></div>
      <p className={`where ${c.where}`}>{WHERE[c.where]}</p>
      {c.summary && <p className="summary">{c.summary}</p>}
      <p className="card-facts">{c.facts.join(' · ')}</p>
      <div className="actions">{c.play && <a className="button primary" href={`#/play?vs=${encodeURIComponent(c.play)}`} aria-label={`Play ${c.name}`}>Play</a>}
        {c.analyse && <a className="button" href={`#/analyse?build=${c.analyse}`} aria-label={`Analyse with ${c.name}`}>Analyse</a>}
        {c.href && <a className="button" href={c.href} aria-label={`Details of ${c.name}`}>Details</a>}</div>
    </li>
  );
}

export function Engines({ admin }: { admin: boolean }) {
  const q = useLoad<{ items: Engine[]; nextCursor: string | null }>('/engines?limit=100');
  const builds = useLoad<{ items: BuildItem[] }>('/builds');
  const [opponents, setOpponents] = useState<OpponentSpec[]>([]);
  const [more, setMore] = useState<{ items: Engine[]; next: string | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<EngineFilter>('all');
  const [search, setSearch] = useState('');
  const [ownOpen, setOwnOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [f, set] = useState({ name: '', developer: '', category: 'alpha_beta', license: '', repositoryUrl: '', description: '' });
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value }) });
  const findOpponents = () => { availableOpponents().then(setOpponents); };
  useEffect(findOpponents, []);
  return (
    <>
      <header className="page"><div><h1>Engines</h1><p className="muted">Play them, analyse with them, or see how they did against each other.</p></div>
        {admin && <div className="actions"><ShippedEngines onDone={q.reload} /><button onClick={() => setAdding(!adding)}>{adding ? 'Close form' : 'Register engine'}</button></div>}</header>
      {adding && (
        <CreateForm path="/engines" body={() => f} submit="Register engine" onDone={r => { location.hash = `#/engines/${r.id}`; }}>
          <Field label="Name"><input required maxLength={80} {...bind('name')} /></Field>
          <Field label="Developer or organisation"><input maxLength={120} {...bind('developer')} /></Field>
          <Field label="Architecture"><select {...bind('category')}>{Object.entries(CATEGORIES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <Field label="Licence" hint="For example GPL-3.0-or-later"><input required maxLength={80} {...bind('license')} /></Field>
          <Field label="Source repository" wide><input type="url" placeholder="https://" {...bind('repositoryUrl')} /></Field>
          <Field label="Description" wide><textarea rows={3} maxLength={1000} {...bind('description')} /></Field>
        </CreateForm>
      )}
      <Loaded q={q}>{({ items, nextCursor }) => {
        const engines = [...items, ...(more?.items ?? [])], next = more ? more.next : nextCursor;
        const cards = cardsOf(engines, builds.data?.items ?? [], opponents), shown = matchCards(cards, filter, search);
        return (
          <>
            <div className="engine-tools">
              <div className="kinds" role="group" aria-label="Show engines">{ENGINE_FILTERS.map(([id, label]) => { const n = matchCards(cards, id, '').length;
                return n || id === 'all' || id === 'yours' ? <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label} <small>{n}</small></button> : null; })}</div>
              <input type="search" aria-label="Search engines" placeholder="Search by name, licence or developer" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            {shown.length || filter === 'yours' && !search ? <ul className="engine-cards">{shown.map(c => <Card key={c.key} c={c} />)}
                {!search && (filter === 'all' || filter === 'yours') && <li><button type="button" className="engine-card add" onClick={() => { setOwnOpen(true); setTimeout(() => panel.current?.scrollIntoView({ block: 'center' })); }}><b>Add your own engine</b><span>It is checked, saved in this browser and never uploaded.</span></button></li>}</ul>
              : <p className="empty">No engine matches. <button className="link" onClick={() => { setSearch(''); setFilter('all'); }}>Show all</button></p>}
            {items.length === 0 && <p className="notice">No other engine has been added to this site yet. {admin ? <>Use “Add shipped…” above for the ones that come with this release, then “Test and approve” on their page.</> : 'The site owner adds them.'}</p>}
            {next && <p className="pager"><button onClick={() => api<{ items: Engine[]; nextCursor: string | null }>(`/engines?limit=100&cursor=${next}`).then(r => setMore({ items: [...(more?.items ?? []), ...r.items], next: r.nextCursor }), e => setError((e as Error).message))}>Show more engines</button></p>}
            {error && <p className="notice bad" role="alert">{error}</p>}
          </>
        );
      }}</Loaded>
      <div ref={panel}><MyEngines list={opponents} onChange={findOpponents} open={ownOpen} /></div>
      <p className="muted credits">Engine logos belong to their projects and are shown only to name each engine. Stockfish icon by Klein Maetschke. pawnocchio logo by the pawnocchio project, <a href="https://creativecommons.org/licenses/by-nd/4.0/" rel="noopener noreferrer" target="_blank">CC BY-ND 4.0</a>.</p>
    </>
  );
}

interface MatchItem { id: string; name: string; status: string; createdAt: number; version: string; limit: SearchLimit; opponent: { id: string; name: string; version: string; limit: SearchLimit }; games: number; wins: number; draws: number; losses: number }
const limitText = (l: SearchLimit) => (l.type === 'movetime' ? `${l.value / 1000} s a move` : l.type === 'depth' ? `depth ${l.value}` : `${l.value.toLocaleString('en')} nodes a move`);

/** How the engine did, one row for each match. Matches differ in limits and openings, so they are never added up. */
function Matches({ id, name }: { id: string; name: string }) {
  const q = useLoad<{ items: MatchItem[] }>(`/engines/${id}/matches`);
  return (
    <section aria-label="Match results">
      <h2>Match results</h2>
      <Loaded q={q}>{({ items }) => items.length === 0 ? <p className="empty">No match has been played with this engine yet. <a href="#/experiments">Set one up</a> on the Experiments page.</p> : <>
        <ul className="match-rows">{items.map(m => {
          const pct = (n: number) => `${(100 * n) / m.games}%`, score = (m.wins + m.draws / 2) / m.games;
          return <li key={m.id}>
            <div className="match-names"><b>against {m.opponent.name}</b><small className="muted">{m.opponent.version} · {limitText(m.limit)}{JSON.stringify(m.limit) !== JSON.stringify(m.opponent.limit) ? ` against ${limitText(m.opponent.limit)}` : ''}</small></div>
            <div className="wdl" role="img" aria-label={`${name} won ${m.wins}, drew ${m.draws} and lost ${m.losses} of ${m.games} games`}>{m.wins > 0 && <i className="w" style={{ width: pct(m.wins) }}>{m.wins}</i>}{m.draws > 0 && <i className="d" style={{ width: pct(m.draws) }}>{m.draws}</i>}{m.losses > 0 && <i className="l" style={{ width: pct(m.losses) }}>{m.losses}</i>}</div>
            <b className="match-score">{Math.round(score * 100)}%</b>
            <a href={`#/experiments/${m.id}`} aria-label={`Open the match ${m.name}`}>Details</a>
          </li>; })}</ul>
        <p className="muted">Won, drawn and lost, seen from {name}. Each match has its own limits and openings, so results of different matches cannot be added up or compared. The match page has the statistics and its margin of error.</p>
      </>}</Loaded>
    </section>
  );
}

async function hashFile(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const sha256 = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  const role = /\.wasm$/.test(file.name) ? 'binary' : /\.m?js$/.test(file.name) ? 'loader' : /\.(pb|nnue|onnx)(\.gz)?$/.test(file.name) ? 'network' : /licen|copying/i.test(file.name) ? 'license' : 'binary';
  return { path: file.name.replace(/[^A-Za-z0-9._-]/g, '-'), role, sizeBytes: file.size, sha256 };
}

function BuildForm({ engineId, onDone }: { engineId: string; onDone: () => void }) {
  const [f, set] = useState({ version: '', label: '', environment: 'browser_wasm', platforms: '', requirements: '', provenance: '' });
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [hashing, setHashing] = useState(false);
  const [fileError, setFileError] = useState('');
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value }) });
  const body = () => ({ version: f.version, build: { label: f.label, environment: f.environment, platforms: f.platforms, requirements: f.requirements, provenance: f.provenance, status: files.length ? 'registered' : 'planned', files } });
  return (
    <CreateForm path={`/engines/${engineId}/versions`} body={body} submit="Add build" onDone={onDone}>
      <Field label="Version"><input required maxLength={40} {...bind('version')} /></Field>
      <Field label="Build label" hint="For example lite, single thread"><input required maxLength={60} {...bind('label')} /></Field>
      <Field label="Environment"><select {...bind('environment')}>{Object.entries(ENVIRONMENTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Platforms"><input required maxLength={200} {...bind('platforms')} /></Field>
      <Field label="Where the files came from" wide><input required maxLength={500} placeholder="Package and version, release URL, or how you built it" {...bind('provenance')} /></Field>
      <Field label="Runtime and memory requirements" wide><input maxLength={500} {...bind('requirements')} /></Field>
      <Field label="Build files" wide hint="Hashed in your browser. Nothing is uploaded. With no files, the build is recorded as planned.">
        <input type="file" multiple onChange={async e => {
          const list = [...(e.target.files ?? [])];
          setFileError(''); setFiles([]);
          if (list.length > 8 || list.some(x => x.size > 200_000_000)) { setFileError('Choose at most 8 files, each under 200 MB.'); return; }
          setHashing(true);
          try { setFiles(await Promise.all(list.map(hashFile))); } catch { setFileError('A file could not be read.'); }
          setHashing(false);
        }} />
      </Field>
      {hashing && <p className="wide muted" role="status">Calculating hashes…</p>}
      {fileError && <p className="wide notice bad" role="alert">{fileError}</p>}
      {files.length > 0 && <ul className="wide hashes">{files.map(x => <li key={x.path}>{x.path} ({x.role}, {x.sizeBytes.toLocaleString()} bytes)<code>{x.sha256}</code></li>)}</ul>}
    </CreateForm>
  );
}

const signed = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x)}`;
/** The two engines that are part of the site's own code. */
function BuiltInDetail({ id }: { id: BuiltInId }) {
  const e = BUILT_IN[id];
  return (
    <>
      <p><a href="#/engines">← Engines</a></p>
      <header className="page engine-page"><div className="engine-title"><EngineIcon name={e.name} size={56} /><div><h1>{e.name}</h1><p className="muted">Built into this site</p></div></div>
        <div className="actions"><a className="button primary" href={`#/play?vs=${id}`} aria-label={`Play ${e.name}`}>Play</a></div></header>
      {id === 'student' ? <>
        <p>A small chess engine written for this site, so that its training pipeline has something to train. It searches with alpha-beta: iterative deepening, a transposition table, null-move pruning, and a capture search at the end of every line. What it thinks of a position comes from a separate evaluation model, which is the part training replaces.</p>
        <section className="model-card" aria-labelledby="model-h">
          <h2 id="model-h">The network it plays with</h2>
          <p>A small neural network with {STUDENT_MODEL.weights.toLocaleString('en')} weights, trained for this site on {STUDENT_MODEL.positions.toLocaleString('en')} positions. Most are from the Lichess open database, scored by Stockfish. The rest are positions that came up inside the Student’s own search, which look little like positions from games; the Stockfish build this site ships scored those.</p>
          <div className="scroll"><table aria-label="Match results of the network">
            <thead><tr><th>Against, in the same search</th><th>Games</th><th>Points</th><th>Elo difference</th></tr></thead>
            <tbody>{STUDENT_RESULTS.map(r => <tr key={r.against + r.limit}><td>{r.against}<small>{r.limit}</small></td><td>{r.games}</td><td>{(r.score * 100).toFixed(1)}%</td><td><b>{signed(r.elo)}</b><small>{signed(r.low)} to {signed(r.high)}</small></td></tr>)}</tbody>
          </table></div>
          <p className="muted">The smaller figures are the range the true difference is in, with 95% confidence; if it spans zero, the match did not show which is stronger. The network is slower to work out than the tables, so at equal time it loses its lead over them. These compare versions of this one engine with each other. They are not a rating, and the Student is much weaker than Stockfish.</p>
        </section>
        <p className="muted">How it is trained and tested: <code>docs/TRAINING.md</code> in the source. The model file: <code>engines/student/model.json</code>, {STUDENT_MODEL.id}.</p>
      </> : <p>A small search that follows the rules of every mode on the Play page: Chess960, King of the Hill, Three-check, Atomic, Antichess, Horde, Racing Kings, Crazyhouse and Fog of War. In fog it only ever sees what a player on its side would see.</p>}
      <dl className="facts"><dt>Architecture</dt><dd>{e.category}</dd><dt>Licence</dt><dd>{e.licence}</dd><dt>Runs</dt><dd>In your browser, with no download</dd></dl>
    </>
  );
}

export function EngineDetail(props: { id: string; admin: boolean }) {
  return props.id in BUILT_IN ? <BuiltInDetail id={props.id as BuiltInId} /> : <RegisteredEngine {...props} />;
}

function RegisteredEngine({ id, admin }: { id: string; admin: boolean }) {
  const q = useLoad<Engine & { versions: Version[] }>(`/engines/${id}`);
  const builds = useLoad<{ items: BuildItem[] }>('/builds');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const refresh = () => { q.reload(); builds.reload(); };
  const playable = q.data && builds.data?.items.find(b => b.engine === q.data!.name && b.status === 'approved' && b.runtime)?.id;
  return (
    <Loaded q={q}>{e => (
      <>
        <p><a href="#/engines">← Engines</a></p>
        <header className="page engine-page"><div className="engine-title"><EngineIcon name={e.name} size={56} /><div><h1>{e.name}</h1><p className="muted">{CATEGORIES[e.category]}{e.developer ? ` · ${e.developer}` : ''}</p></div></div>
          <div className="actions">{playable && <><a className="button primary" href={`#/play?vs=${playable}`} aria-label={`Play ${e.name}`}>Play</a><a className="button" href={`#/analyse?build=${playable}`} aria-label={`Analyse with ${e.name}`}>Analyse</a></>}
            {admin && <button onClick={() => setAdding(!adding)}>{adding ? 'Close form' : 'Add build'}</button>}</div></header>
        {e.description && <p>{e.description}</p>}
        <dl className="facts">
          <dt>Architecture</dt><dd>{CATEGORIES[e.category]}</dd><dt>Developer</dt><dd>{e.developer ?? 'Not recorded'}</dd>
          <dt>Licence</dt><dd>{e.license}</dd><dt>Source</dt><dd>{e.repositoryUrl ? <a href={e.repositoryUrl} rel="noreferrer" target="_blank">{e.repositoryUrl}</a> : 'Not recorded'}</dd>
        </dl>
        {adding && <BuildForm engineId={id} onDone={() => { setAdding(false); refresh(); }} />}
        {error && <p className="notice bad" role="alert">{error}</p>}
        <Matches id={id} name={e.name} />
        <h2>Builds</h2>
        {e.versions.length === 0 && <p className="empty">No builds yet. A build ties a version number to exact files and their hashes.</p>}
        {e.versions.map(({ version, build: b }) => (
          <section key={b.id} className="build">
            <h3>{version}, {b.label} <Status value={b.status} /></h3>
            <p className="muted">{ENVIRONMENTS[b.environment]}. {b.platforms}.</p>
            {b.status === 'approved' && <p>Self-test: {String(b.capabilities.idName)}. Multiple lines {b.capabilities.multipv ? 'yes' : 'no'}, single-move search {b.capabilities.searchmoves ? 'yes' : 'no'}, win/draw/loss {b.capabilities.wdl ? 'yes' : 'no'}, repeat search {b.capabilities.repeatable === 'exact' ? 'identical' : 'differed'}.</p>}
            {b.environment === 'native' && b.status === 'registered' && <p className="muted">A native build is approved by the command-line worker on a computer that has the engine: <code>UCRN_ADMIN_SECRET=… node dist/reference-worker.mjs --server {location.origin} --native FILE --approve-build {b.id}</code>. It checks the file against the hash above, runs the self-test and records the result.</p>}
            {b.environment === 'native' && b.status === 'approved' && <p className="muted">Runs only in the command-line worker, from a file whose SHA-256 is exactly the one above, which the person running it chose and got from the engine's own source.</p>}
            {b.status === 'registered' && b.environment !== 'native' && builds.data && !builds.data.items.find(x => x.id === b.id)?.runtime && <p className="muted">These files do not match anything shipped with this release, so this build cannot run here.</p>}
            <p>Source of files: {b.provenance}</p>
            {b.requirements && <p>Requirements: {b.requirements}</p>}
            <details><summary>Files and hashes ({b.files.length})</summary><ul className="hashes">{b.files.map(f => <li key={f.path}>{f.path} ({f.role}, {f.sizeBytes.toLocaleString()} bytes)<code>{f.sha256}</code></li>)}</ul></details>
            {admin && b.status === 'registered' && builds.data?.items.filter(x => x.id === b.id && x.runtime).map(x => <Approve key={x.id} build={x} onDone={refresh} />)}{' '}
            {admin && b.status !== 'revoked' && <button onClick={async () => {
              if (!confirm(`Revoke build “${version}, ${b.label}”? It cannot be selected in new experiments, and this cannot be undone.`)) return;
              try { setError(''); await api(`/builds/${b.id}/revoke`, { method: 'POST' }); refresh(); } catch (x) { setError((x as Error).message); }
            }}>Revoke build</button>}
          </section>
        ))}
      </>
    )}</Loaded>
  );
}
