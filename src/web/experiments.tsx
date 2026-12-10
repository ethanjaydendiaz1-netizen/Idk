import { useCallback, useEffect, useState } from 'react';
import { KINDS } from '../shared/labels.ts';
import { Results, type ResultPage } from './results.tsx';
import { Match, type GamesPage } from './match.tsx';
import { Lab } from './lab.tsx';
import { SaveAsDataset } from './datasets.tsx';
import { OPENINGS } from '../shared/openings.ts';
import { api, Board, CreateForm, Field, Loaded, Status, useLoad, when } from './lib.tsx';

export interface Experiment { id: string; kind: keyof typeof KINDS; name: string; description: string; researchQuestion: string; status: string; configHash: string; seed: number | null; createdAt: number }
interface Build { id: string; engine: string; version: string; label: string; status: string }
interface Detail extends Experiment {
  config: { positions: string[]; games: number; randomPlies?: number; confirm?: { factor: number }; author?: string; confirmationOf?: string; multipv?: number; replicas?: number; compare?: boolean; resources?: { threads: number; hashMb: number }; sprt?: { elo0: number; elo1: number; alpha: number; beta: number } }; missing: string[]; logs: { at: number; event: string; detail: string }[];
  engines: { slot: number; buildId: string; engine: string; version: string; label: string; buildStatus: string; limit: { type: string; value: number } }[];
}

export const ExperimentTable = ({ items }: { items: Experiment[] }) => (
  <div className="scroll"><table>
    <thead><tr><th>Name</th><th>Type</th><th>Status</th><th>Created</th></tr></thead>
    <tbody>{items.map(x => <tr key={x.id}><td><a href={`#/experiments/${x.id}`}>{x.name}</a></td><td>{KINDS[x.kind]}</td><td><Status value={x.status} /></td><td>{when(x.createdAt)}</td></tr>)}</tbody>
  </table></div>
);

function ExperimentForm() {
  const builds = useLoad<{ items: Build[] }>('/builds');
  const [f, set] = useState({ kind: 'analysis', name: '', researchQuestion: '', description: '', positions: '', games: '10', seed: '', limitType: 'nodes', limitValue: '500000', multipv: '1', replicas: '1', threads: '1', hashMb: '16', compare: false, sprt: false, elo0: '0', elo1: '5', alpha: '0.05', beta: '0.05', randomPlies: '0', confirm: '0', author: '' });
  const [selected, setSelected] = useState<string[]>([]);
  const [sides, setSides] = useState([{ buildId: '', value: '20000' }, { buildId: '', value: '40000' }]);
  const match = f.kind === 'match';
  const compare = f.kind === 'analysis' && f.compare;
  const pair = match || compare;
  const side = (i: number, patch: object) => setSides(sides.map((s, n) => (n === i ? { ...s, ...patch } : s)));
  const bind = (k: Exclude<keyof typeof f, 'compare' | 'sprt'>) => ({ value: f[k] as string, onChange: (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value }) });
  const body = () => ({
    kind: f.kind, name: f.name, description: f.description, researchQuestion: f.researchQuestion,
    engines: pair ? sides.filter(s => s.buildId).map(s => ({ buildId: s.buildId, limit: { type: f.limitType, value: Number(s.value) } }))
      : selected.map(buildId => ({ buildId, limit: { type: f.limitType, value: Number(f.limitValue) } })),
    positions: f.kind === 'selfplay' ? [] : f.positions.split('\n').map(s => s.trim()).filter(Boolean),
    games: f.kind === 'analysis' ? 0 : Number(f.games), seed: f.seed === '' ? null : Number(f.seed),
    multipv: f.kind === 'analysis' ? Number(f.multipv) : 1, replicas: f.kind === 'analysis' && !compare ? Number(f.replicas) : 1,
    compare, resources: { threads: Number(f.threads), hashMb: Number(f.hashMb) },
    ...(match && Number(f.randomPlies) > 0 ? { randomPlies: Number(f.randomPlies) } : {}),
    ...(match && f.sprt ? { sprt: { elo0: Number(f.elo0), elo1: Number(f.elo1), alpha: Number(f.alpha), beta: Number(f.beta) } } : {}),
    ...(match && f.sprt && Number(f.confirm) > 0 ? { confirm: { factor: Number(f.confirm) }, ...(f.author.trim() ? { author: f.author.trim() } : {}) } : {}),
  });
  return (
    <CreateForm path="/experiments" body={body} submit="Save experiment" onDone={r => { location.hash = `#/experiments/${r.id}`; }}>
      <Field label="Name"><input required maxLength={120} {...bind('name')} /></Field>
      <Field label="Type"><select {...bind('kind')}>{Object.entries(KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Research question" wide><input maxLength={500} {...bind('researchQuestion')} /></Field>
      <Field label="Description" wide><textarea rows={2} maxLength={2000} {...bind('description')} /></Field>
      {f.kind === 'analysis' && <label className="check wide"><input type="checkbox" checked={f.compare} onChange={e => set({ ...f, compare: e.target.checked })} />Compare two engines position by position (disagreement lab)</label>}
      {pair ? <>
        <Loaded q={builds}>{({ items }) => <>{sides.map((s, i) => <fieldset key={i} className="wide pairing"><legend>Engine {'AB'[i]}</legend>
          <Field label={`Build for engine ${'AB'[i]}`}><select value={s.buildId} onChange={e => side(i, { buildId: e.target.value })}><option value="">Choose a build</option>{items.map(b => <option key={b.id} value={b.id}>{b.engine} {b.version}, {b.label} ({b.status})</option>)}</select></Field>
          <Field label={`Limit per ${match ? 'move' : 'search'} for engine ${'AB'[i]}`}><input type="number" min={1} required value={s.value} onChange={e => side(i, { value: e.target.value })} /></Field>
        </fieldset>)}</>}</Loaded>
        <p className="muted wide">The same build may be used twice with different limits.</p>
      </> : <fieldset className="wide"><legend>Engine builds (up to 4)</legend>
        <Loaded q={builds}>{({ items }) => items.length === 0
          ? <p className="muted">No builds registered yet. You can save a draft now, or <a href="#/engines">register an engine</a> first.</p>
          : <>{items.map(b => <label key={b.id} className="check"><input type="checkbox" checked={selected.includes(b.id)} disabled={!selected.includes(b.id) && selected.length >= 4}
              onChange={e => setSelected(e.target.checked ? [...selected, b.id] : selected.filter(x => x !== b.id))} />{b.engine} {b.version}, {b.label} <Status value={b.status} /></label>)}</>}
        </Loaded>
      </fieldset>}
      <Field label="Search limit per move or position"><select {...bind('limitType')}><option value="nodes">Nodes</option><option value="depth">Depth</option><option value="movetime">Milliseconds</option></select></Field>
      <Field label="Threads per search" hint="Above 1 only desktop workers whose owner allowed it will take the jobs, and the search is no longer repeatable."><select {...bind('threads')}>{[1, 2, 4, 8].map(n => <option key={n}>{n}</option>)}</select></Field>
      <Field label="Hash memory (MB)" hint="Above 16 only desktop workers whose owner allowed it will take the jobs."><select {...bind('hashMb')}>{[16, 64, 128, 256, 512, 1024].map(n => <option key={n}>{n}</option>)}</select></Field>
      {!pair && <Field label="Limit value"><input type="number" min={1} required {...bind('limitValue')} /></Field>}
      {f.kind === 'analysis'
        ? <>
          <Field label="Positions" wide hint="One FEN per line, up to 100. Illegal positions are rejected."><textarea rows={4} className="mono" spellCheck={false} {...bind('positions')} /></Field>
          <Field label="Lines per position"><select {...bind('multipv')}>{[1, 2, 3, 4, 5].map(n => <option key={n}>{n}</option>)}</select></Field>
          {!compare && <Field label="Independent runs" hint="Each run needs a different worker. Two or more lets results be compared."><select {...bind('replicas')}>{[1, 2, 3].map(n => <option key={n}>{n}</option>)}</select></Field>}
          {compare && <p className="muted wide">Each position is searched by both engines, at smaller budgets too, and then by each engine on its own and the other’s move. Nodes only: up to 50 positions.</p>}
        </>
        : <Field label="Number of games" hint={match ? `Even. Games come in pairs with colours swapped. ${Number(f.randomPlies) > 0 ? 'Every pair starts differently (random moves below).' : `Beyond ${2 * (f.positions.trim() ? f.positions.trim().split('\n').length : OPENINGS.length)} games the openings repeat, and with fixed-node engines a repeated opening is the same game, counted once.`}` : undefined}><input type="number" min={0} max={f.sprt && match ? 2000 : 500} required {...bind('games')} /></Field>}
      {match && <label className="check wide"><input type="checkbox" checked={f.sprt} onChange={e => set({ ...f, sprt: e.target.checked })} />Stop early when a sequential test (SPRT) reaches a decision</label>}
      {match && f.sprt && <>
        <Field label="Elo difference under H0 (A is no better than)" hint="The smallest advantage you would call “not better”. 0 means “no better at all”."><input type="number" step="any" min={-200} max={200} required {...bind('elo0')} /></Field>
        <Field label="Elo difference under H1 (A is better by at least)" hint="Must be above H0. Small differences need many games: a few Elo takes thousands."><input type="number" step="any" min={-200} max={200} required {...bind('elo1')} /></Field>
        <Field label="Error rate alpha" hint="Chance of calling A better when it is only as good as H0 says."><input type="number" step="any" min={0.001} max={0.25} required {...bind('alpha')} /></Field>
        <Field label="Error rate beta" hint="Chance of missing an advantage as large as H1."><input type="number" step="any" min={0.001} max={0.25} required {...bind('beta')} /></Field>
        <p className="muted wide">Needs at least 16 games. The test looks at whole pairs of games and decides nothing before 8 pairs. When it decides, the games not yet played are cancelled. Games that are played are kept, and the Elo estimate shown for an early stop is not corrected for stopping.</p>
        <Field label="If A wins, confirm at a larger budget" hint="Two-stage testing, as fishtest does it. When this test accepts H1, a confirmation match starts by itself with every limit multiplied by this, the same test and a new seed (new openings when random moves are on; given positions are reused). If that also accepts H1, it is listed as a breakthrough on the Contribute page."><select {...bind('confirm')}><option value="0">No confirmation</option>{[2, 4, 8].map(n => <option key={n} value={n}>×{n}</option>)}</select></Field>
        {Number(f.confirm) > 0 && <Field label="Proposed by (optional)" hint="Shown with the breakthrough. Not verified."><input maxLength={80} {...bind('author')} /></Field>}
      </>}
      {match && <Field label="Random moves after each opening" hint="0 to 8. Fixed by the seed, so the match can be repeated. Makes every pair a different game, so more games add information; a random move may unbalance a position, which the colour swap cancels."><select {...bind('randomPlies')}>{[0, 1, 2, 3, 4, 5, 6, 7, 8].map(n => <option key={n}>{n}</option>)}</select></Field>}
      {match && <Field label="Opening positions (optional)" wide hint={`One FEN per line. Leave empty to use ${OPENINGS.length} built-in openings.`}><textarea rows={3} className="mono" spellCheck={false} {...bind('positions')} /></Field>}
      <Field label="Random seed (optional)"><input type="number" min={0} max={2147483647} {...bind('seed')} /></Field>
    </CreateForm>
  );
}

export function Experiments({ admin }: { admin: boolean }) {
  const [cursor, setCursor] = useState('');
  const q = useLoad<{ items: Experiment[]; nextCursor: string | null }>(`/experiments${cursor && `?cursor=${cursor}`}`);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <header className="page"><h1>Experiments</h1>{admin && <button onClick={() => setAdding(!adding)}>{adding ? 'Close form' : 'New experiment'}</button>}</header>
      <p className="muted">Position analysis and engine matches can be run: an administrator starts them and workers compute them. Self-play can only be planned.</p>
      {adding && <ExperimentForm />}
      <Loaded q={q}>{({ items, nextCursor }) => items.length === 0
        ? <div className="empty"><h2>No experiments</h2><p>An experiment records the question, the engine builds, their search limits and the positions or games, so someone else can repeat it. {admin ? 'Choose “New experiment” to plan one.' : <><a href="#/settings">Sign in</a> to plan one.</>}</p></div>
        : <><ExperimentTable items={items} /><div className="pager">{cursor && <button onClick={() => setCursor('')}>Newest</button>}{nextCursor && <button onClick={() => setCursor(nextCursor)}>Older</button>}</div></>}
      </Loaded>
    </>
  );
}

const JOB_ORDER = [['available', 'waiting'], ['leased', 'claimed'], ['running', 'running'], ['completed', 'completed'], ['failed', 'failed'], ['cancelled', 'cancelled']] as const;

export function ExperimentDetail({ id, admin }: { id: string; admin: boolean }) {
  const q = useLoad<Detail>(`/experiments/${id}`);
  const [offset, setOffset] = useState(0);
  const games = useLoad<GamesPage>(`/experiments/${id}/games`);
  const results = useLoad<ResultPage>(`/experiments/${id}/results?offset=${offset}`);
  const [shown, setShown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Refresh while anything can still change, and only while someone is looking.
  const jobs = results.data?.jobs ?? {};
  const live = q.data?.status === 'running' || !!(jobs.available || jobs.leased || jobs.running);
  const { reload } = q, reloadOne = results.reload, reloadGames = games.reload;
  const reloadResults = useCallback(() => { reloadOne(); reloadGames(); }, [reloadOne, reloadGames]);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => { if (!document.hidden) { reload(); reloadResults(); } }, 4000);
    return () => clearInterval(timer);
  }, [live, reload, reloadResults]);
  useEffect(() => { reloadResults(); }, [admin, reloadResults]); // signing in reveals rejected results

  async function act(action: 'start' | 'cancel') {
    if (action === 'cancel' && !confirm('Cancel this experiment? Unfinished jobs are discarded and it cannot be restarted.')) return;
    setBusy(true); setError('');
    try { await api(`/experiments/${id}/${action}`, { method: 'POST' }); }
    catch (e) { setError((e as Error).message); }
    setBusy(false); reload(); reloadResults();
  }

  return (
    <Loaded q={q}>{x => {
      const total = Object.values(jobs).reduce((n, v) => n + v, 0);
      return (
        <>
          <header className="page"><h1>{x.name}</h1><Status value={x.status} /></header>
          {x.researchQuestion && <p className="question">{x.researchQuestion}</p>}
          {x.description && <p>{x.description}</p>}
          {x.missing.length > 0 && <p className="notice">Still a draft. It needs {x.missing.join(' and ')}. Editing is not built yet, so create a new experiment with these filled in.</p>}
          {admin && <div className="actions">
            {x.status === 'configured' && x.kind !== 'selfplay' && <button className="primary" disabled={busy} onClick={() => act('start')}>Start experiment</button>}
            {['draft', 'configured', 'running'].includes(x.status) && <button disabled={busy} onClick={() => act('cancel')}>Cancel experiment</button>}
          </div>}
          {x.status === 'configured' && x.kind === 'selfplay' && <p className="notice">Self-play is not built yet.</p>}
          {error && <p className="notice bad" role="alert">{error}</p>}

          {total > 0 && <>
            <h2>Jobs</h2>
            <progress max={total} value={jobs.completed ?? 0} aria-label="Completed jobs" />
            <p role="status">{jobs.completed ?? 0} of {total} completed. {JOB_ORDER.filter(([s]) => s !== 'completed' && jobs[s]).map(([s, label]) => `${jobs[s]} ${label}`).join(', ')}</p>
          </>}
          {x.status === 'running' && <div className="notice">
            <p>Jobs wait until a worker computes them. Anyone can <a href="#/contribute">contribute from their browser</a>, or run the command-line worker from a copy of this release:</p>
            <pre className="mono">node dist/reference-worker.mjs --server {location.origin} --drain</pre>
            {(x.config.replicas ?? 1) > 1 && <p>This experiment asks for {x.config.replicas} independent runs, so it needs that many different workers. One worker never computes the same job twice.</p>}
          </div>}
          {x.status !== 'draft' && x.kind === 'analysis' && x.config.compare && <><Lab id={id} status={x.status} />{admin && x.status === 'completed' && <SaveAsDataset experimentId={id} />}</>}
          {x.status !== 'draft' && x.kind === 'analysis' && !x.config.compare && <Results q={results} offset={offset} setOffset={setOffset} admin={admin} />}
          {x.status !== 'draft' && x.kind === 'match' && x.engines.length === 2 && <Match q={games} name={x.name} finished={x.status === 'completed'}
            engines={x.engines.map(e => `${e.engine} ${e.version}, ${e.label}, ${e.limit.value} ${e.limit.type}`) as [string, string]} />}

          <h2>Reproducibility record</h2>
          <dl className="facts">
            <dt>Type</dt><dd>{KINDS[x.kind]}</dd><dt>Created</dt><dd>{when(x.createdAt)}</dd>
            <dt>Configuration hash</dt><dd><code>{x.configHash}</code></dd><dt>Random seed</dt><dd>{x.seed ?? 'None'}</dd>
            <dt>Per search</dt><dd>{x.config.resources?.threads ?? 1} thread{(x.config.resources?.threads ?? 1) === 1 ? '' : 's'}, {x.config.resources?.hashMb ?? 16} MB hash{(x.config.resources?.threads ?? 1) > 1 ? '. More than one thread is not repeatable, so replicas of these searches are never compared.' : ''}</dd>
            {x.kind === 'analysis' ? <><dt>Lines per position</dt><dd>{x.config.multipv ?? 1}</dd><dt>Independent runs</dt><dd>{x.config.replicas ?? 1}</dd></> : <><dt>Games</dt><dd>{x.config.games}{x.config.sprt && ` at most; stops early under a sequential test (H0: ${x.config.sprt.elo0} Elo, H1: ${x.config.sprt.elo1} Elo, alpha ${x.config.sprt.alpha}, beta ${x.config.sprt.beta})`}</dd><dt>Openings</dt><dd>{x.config.positions.length ? `${x.config.positions.length} given positions` : 'Built-in set'}, order fixed by the seed ({x.seed ?? 0}){x.config.randomPlies ? `, then ${x.config.randomPlies} random moves per pair` : ''}</dd></>}
            {x.config.confirm && <><dt>Two-stage test</dt><dd>If A wins, a confirmation match starts automatically with every limit ×{x.config.confirm.factor}{x.config.author ? `. Proposed by ${x.config.author}` : ''}</dd></>}
            {x.config.confirmationOf && <><dt>Confirms</dt><dd><a href={`#/experiments/${x.config.confirmationOf}`}>{x.config.confirmationOf}</a> (started automatically){x.config.author ? `. Proposed by ${x.config.author}` : ''}</dd></>}
          </dl>
          <h2>Engines</h2>
          {x.engines.length === 0 ? <p className="muted">None selected.</p> : <div className="scroll"><table>
            <thead><tr><th>Engine</th><th>Version</th><th>Build</th><th>Limit</th><th>Build status</th></tr></thead>
            <tbody>{x.engines.map(e => <tr key={e.slot}><td>{e.engine}</td><td>{e.version}</td><td>{e.label}</td><td>{e.limit.value.toLocaleString()} {e.limit.type === 'movetime' ? 'ms' : e.limit.type}</td><td><Status value={e.buildStatus} /></td></tr>)}</tbody>
          </table></div>}
          {x.config.positions.length > 0 && x.config.positions[shown] && <>
            <h2>Positions ({x.config.positions.length})</h2>
            <div className="positions">
              <Board fen={x.config.positions[shown]!} />
              <ol>{x.config.positions.map((fen, i) => <li key={i}><button className="link mono" aria-pressed={i === shown} onClick={() => setShown(i)}>{fen}</button></li>)}</ol>
            </div>
          </>}
          <h2>Log</h2>
          <ul className="log">{x.logs.map((l, i) => <li key={i}><time>{when(l.at)}</time> {l.event}, {l.detail}</li>)}</ul>
        </>
      );
    }}</Loaded>
  );
}
