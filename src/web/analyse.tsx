import { useEffect, useRef, useState, type FormEvent } from 'react';
import { noteEngineUse, ratedGameInProgress, useRatedLock } from './fairplay.ts';
import { loadEngine, type Runnable } from '../engine/load.ts';
import type { SearchLimit } from '../engine/limits.ts';
import { matchPackage } from '../shared/release.ts';
import type { RawSearch, UciEngine } from '../engine/uci-engine.ts';
import { fromWhite, positionFrom, replay, summarise, type SummaryLine } from '../shared/uci.ts';
import { parseFen, makeFen } from 'chessops/fen';
import { checkSquare, legalMoves, play } from '../shared/variants.ts';
import { Field, Loaded, useLoad } from './lib.tsx';
import { PlayBoard } from './play/board.tsx';
import { playThreads } from './play/levels.ts';
import { Steps } from './play/parts.tsx';

export interface BuildItem { id: string; engine: string; version: string; label: string; status: string; capabilities: { multipv?: boolean; searchmoves?: boolean; repeatable?: string }; runtime: (Runnable & { source: string }) | null }
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function scoreText(line: SummaryLine, side: 'w' | 'b'): string {
  const { score, bound } = fromWhite(line, side);
  if (!score) return 'No score';
  let text: string;
  if (score.type === 'mate') text = score.value === 0 ? 'Checkmate' : `${score.value > 0 ? 'White' : 'Black'} mates in ${Math.abs(score.value)}`;
  else text = `${score.value > 0 ? '+' : ''}${(score.value / 100).toFixed(2)}`;
  return bound === 'exact' ? text : `${bound === 'lower' ? 'at least' : 'at most'} ${text}`;
}

function parsePosition(input: string): string | null {
  try { const fen = makeFen(parseFen(input.trim()).unwrap()); positionFrom(fen); return fen; } catch { return null; }
}

interface Run { fen: string; build: BuildItem; limit: SearchLimit; multipv: number; only: string; threads: number }

export function Analyse({ admin }: { admin: boolean }) {
  const builds = useLoad<{ items: BuildItem[] }>('/builds');
  return (
    <>
      <header className="page"><h1>Analyse a position</h1></header>
      <p className="muted">Set up a position by playing moves on the board or pasting a FEN. The engine runs on your device; nothing is sent to the server or saved.</p>
      <Loaded q={builds}>{({ items }) => {
        const ready = items.filter(b => b.status === 'approved' && b.runtime);
        return ready.length ? <Analyser builds={ready} /> : (
          <div className="empty"><h2>No engine is approved to run</h2><p>{admin
            ? <>Go to <a href="#/engines">Engines</a>, add the engine shipped with this release, then choose “Test and approve” on its build.</>
            : 'An administrator needs to test and approve an engine build first.'}</p><p>Meanwhile you can <a href="#/play">play the student engine</a> or <a href="#/review">review a game</a>, which falls back to the student engine.</p></div>
        );
      }}</Loaded>
    </>
  );
}

/** What the address asks for: another page links here with a build or a position (#/analyse?build=ID&fen=FEN). */
const asked = (name: string) => new URLSearchParams(location.hash.split('?')[1] ?? '').get(name);
const packageOf = (b: BuildItem) => matchPackage(b.runtime!.files)!;

function Analyser({ builds }: { builds: BuildItem[] }) {
  const [first0] = useState(() => builds.find(b => b.id === asked('build')) ?? builds.find(b => packageOf(b).family === 'stockfish-js') ?? builds[0]!);
  const [buildId, setBuildId] = useState(first0.id);
  const [input, setInput] = useState(() => parsePosition(asked('fen') ?? '') ?? START);
  const [past, setPast] = useState<string[]>([]);
  const [flip, setFlip] = useState(false);
  const [follow, setFollow] = useState(false);
  const [threads, setThreads] = useState(playThreads());
  const [type, setType] = useState<SearchLimit['type']>('nodes');
  const [value, setValue] = useState(String(packageOf(first0).limits.default.nodes));
  const [multipv, setMultipv] = useState('3');
  const [only, setOnly] = useState('');
  const [run, setRun] = useState<Run | null>(null);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'searching'>('idle');
  const [raw, setRaw] = useState<string[]>([]);
  const [result, setResult] = useState<RawSearch | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState({ line: 0, ply: 0 });
  const engine = useRef<{ id: string; engine: UciEngine } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; abort.current?.abort(); engine.current?.engine.dispose(); engine.current = null; }; }, []);
  const locked = useRatedLock();
  useEffect(() => { if (locked) { abort.current?.abort(); engine.current?.engine.dispose(); engine.current = null; } }, [locked]);

  const build = builds.find(b => b.id === buildId)!;
  const pkg = packageOf(build);
  const fen = parsePosition(input);
  const legalOnly = !only || (fen !== null && replay(fen, [only]).complete);

  async function analyse(e?: FormEvent) {
    e?.preventDefault();
    if (!fen) return setError('That is not a legal position.');
    if (!legalOnly) return setError(`${only} is not a legal move in this position. Write moves like e2e4 or e7e8q.`);
    if (ratedGameInProgress()) return setError('The site’s engines are off while you play a rated game in this browser. They come back when it ends.');
    noteEngineUse();
    const next: Run = { fen, build, limit: { type, value: Number(value) }, multipv: Number(multipv), only, threads: pkg.threaded ? threads : 1 };
    const controller = (abort.current = new AbortController());
    setError(''); setResult(null); setRaw([]); setRun(next); setView({ line: 0, ply: 0 });
    try {
      if (!engine.current || engine.current.id !== build.id || engine.current.engine.dead) {
        engine.current?.engine.dispose(); engine.current = null;
        setPhase('loading');
        const loaded = await loadEngine(build.runtime!);
        if (!mounted.current) return loaded.dispose();
        engine.current = { id: build.id, engine: loaded };
      }
      if (controller.signal.aborted) return setError('Stopped before the search began.');
      if (pkg.threaded) await engine.current.engine.configure([['Threads', next.threads, 1]]);
      setPhase('searching');
      let shown = 0;
      const r = await engine.current.engine.analyse(
        { fen: next.fen, limit: next.limit, multipv: next.multipv, searchMoves: next.only ? [next.only] : undefined },
        { signal: controller.signal, wallTimeoutMs: next.limit.type === 'movetime' ? next.limit.value + 10_000 : 120_000,
          onInfo: lines => { if (Date.now() - shown > 150) { shown = Date.now(); setRaw([...lines]); } } });
      setRaw(r.rawLines); setResult(r);
    } catch (x) { setError((x as Error).message); }
    finally { if (mounted.current) setPhase('idle'); }
  }

  // With "follow" on, a new position on the board stops the search of the old one and is searched next.
  useEffect(() => {
    if (!follow || !fen || locked || fen === run?.fen) return;
    if (phase === 'idle') void analyse(); else if (phase === 'searching') abort.current?.abort();
  }, [follow, fen, phase, locked]);

  const lines = run ? summarise(raw) : [];
  const side = (run?.fen.split(' ')[1] ?? 'w') as 'w' | 'b';
  const variation = run && lines[view.line] ? replay(run.fen, lines[view.line]!.pv) : null;
  const ply = Math.min(view.ply, variation?.plies.length ?? 0);
  const current = ply > 0 ? variation!.plies[ply - 1]! : null;
  const busy = phase !== 'idle';
  const first = lines[0]?.pv[0];
  // The board shows your position, or a step along the chosen line; a move played on it goes on from what is shown.
  const stale = !!run && !!fen && run.fen !== fen;
  const shown = current && !stale ? current.fen : fen ?? run?.fen ?? START;
  const lastMove = current && !stale ? `${current.from}${current.to}` : null;
  const held = busy && !follow;
  const setPosition = (next: string) => { setPast(p => [...p, fen ?? START].slice(-300)); setInput(next); setView({ line: 0, ply: 0 }); setOnly(''); };
  const choose = (id: string) => { const b = builds.find(x => x.id === id)!; setBuildId(id); setValue(String(packageOf(b).limits.default[type])); setOnly(''); };

  return (
    <>
      {locked && <p className="notice" role="status">You are playing a rated game in this browser, so the engines are off until it ends.</p>}
      <div className="play-layout analyse-layout">
        <div>
          <PlayBoard fen={shown} orientation={flip ? 'black' : 'white'} legal={held ? [] : legalMoves('standard', shown)} lastMove={lastMove} check={checkSquare('standard', shown)}
            onMove={held ? undefined : uci => { const next = play('standard', shown, uci); if (next) setPosition(next); }} label="Position to analyse" />
          <Steps at={stale ? 0 : ply} count={stale ? 0 : variation?.plies.length ?? 0} go={n => setView({ ...view, ply: n })} />
          <p className="actions">
            <button type="button" disabled={!past.length || held} onClick={() => { setInput(past.at(-1)!); setPast(p => p.slice(0, -1)); setView({ line: 0, ply: 0 }); }}>Undo</button>
            <button type="button" disabled={held || fen === START} onClick={() => setPosition(START)}>Starting position</button>
            <button type="button" onClick={() => setFlip(f => !f)}>Flip board</button>
          </p>
        </div>
        <aside>
          <form className="analyse-form" onSubmit={analyse}>
            <Field label="Engine" wide><select value={buildId} disabled={busy} onChange={e => choose(e.target.value)}>{builds.map(b => <option key={b.id} value={b.id}>{b.engine} {b.version}, {b.label}</option>)}</select></Field>
            <Field label="Position (FEN)" wide hint={fen ? `${fen.split(' ')[1] === 'w' ? 'White' : 'Black'} to move` : 'Not a legal position'}><input className="mono" spellCheck={false} value={input} disabled={held} onChange={e => { setInput(e.target.value); setView({ line: 0, ply: 0 }); }} /></Field>
            <Field label="Search limit"><select value={type} disabled={busy} onChange={e => { const t = e.target.value as SearchLimit['type']; setType(t); setValue(String(pkg.limits.default[t])); }}><option value="nodes">Nodes</option><option value="depth">Depth</option><option value="movetime">Milliseconds</option></select></Field>
            <Field label="Limit value"><input type="number" min={1} max={pkg.limits.max[type]} required value={value} disabled={busy} onChange={e => setValue(e.target.value)} /></Field>
            {build.capabilities.multipv && <Field label="Lines to show"><select value={multipv} disabled={busy} onChange={e => setMultipv(e.target.value)}>{[1, 2, 3, 4, 5].map(n => <option key={n}>{n}</option>)}</select></Field>}
            {pkg.threaded && playThreads() > 1 && <Field label="Threads"><select value={threads} disabled={busy} onChange={e => setThreads(Number(e.target.value))}>{Array.from({ length: playThreads() }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></Field>}
            {build.capabilities.searchmoves && <Field label="Only consider this move (optional)"><input className="mono" placeholder="e2e4" maxLength={5} value={only} disabled={busy} onChange={e => setOnly(e.target.value.trim().toLowerCase())} /></Field>}
            {pkg.note && <details className="wide"><summary>About this build</summary><p className="muted">{pkg.note}</p></details>}
            <div className="wide actions">
              <button className="primary" disabled={busy || !fen}>Analyse</button>
              {busy && <button type="button" onClick={() => { setFollow(false); abort.current?.abort(); }}>Stop</button>}
              <label className="check"><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} /> Analyse each move I make</label>
              <span role="status" className="muted">{phase === 'loading' ? 'Downloading and checking the engine…' : phase === 'searching' ? 'Searching…' : ''}</span>
            </div>
          </form>
          {error && <p className="notice bad" role="alert">{error}</p>}
          {result && result.completion !== 'complete' && !(follow && stale) && <p className="notice bad" role="alert">
            {result.completion === 'stopped' ? 'You stopped this search before it finished. The lines below are incomplete.'
              : result.completion === 'timeout' ? 'The search hit the time safety limit and did not finish. The lines below are incomplete.'
              : `The search failed: ${result.error}`}</p>}
          {result?.completion === 'complete' && !result.bestMove && <p className="notice">There is no legal move here: the game is over in this position.</p>}
          {!run && !busy && <p className="muted analyse-hint">Press Analyse to search this position.</p>}
          {stale && !follow && <p className="notice">These lines are for the position before your changes. Press Analyse for the one on the board.</p>}
          <div className={stale ? 'lines stale' : 'lines'}>
            {run && result && <p className="best">{result.bestMove ? <>Best move <strong>{replay(run.fen, [result.bestMove]).plies[0]?.san ?? result.bestMove}</strong>{run.only && ' (search restricted to this move)'}</> : result.completion === 'complete' ? 'No best move' : 'No best move was returned'}</p>}
            {result?.bestMove && first && result.bestMove !== first && <p className="notice">The best move differs from the first line below. The engine changed its choice before it finished a complete line.</p>}
            {run && lines.map((l, i) => {
              const moves = replay(run.fen, l.pv);
              const wdl = fromWhite(l, side).wdl;
              return (
                <section key={l.multipv} className={i === view.line ? 'pv selected' : 'pv'}>
                  <h3>{scoreText(l, side)}</h3>
                  <p className="muted">Depth {l.depth ?? '?'}{l.nodes !== undefined && `, ${l.nodes.toLocaleString()} nodes`}{l.timeMs !== undefined && `, ${l.timeMs.toLocaleString()} ms`}{wdl && `. White win, draw, loss estimate: ${wdl.map(n => `${(n / 10).toFixed(1)}%`).join(', ')}`}</p>
                  {l.deeperBound && <p className="muted">A deeper search of this line was unfinished, so the last complete one is shown.</p>}
                  <p className="moves">{moves.plies.map((p, n) => <button key={n} type="button" className="link mono" disabled={stale} aria-pressed={i === view.line && ply === n + 1} onClick={() => setView({ line: i, ply: n + 1 })}>{p.san}</button>)}{!moves.complete && <span className="muted"> (rest of line was not legal and is hidden)</span>}</p>
                </section>
              );
            })}
            {run && lines.length > 0 && <p className="muted">Scores are in pawns from White’s side, on this engine’s own scale.</p>}
          </div>
        </aside>
      </div>

      {run && result && <details>
        <summary>Reproduction details and raw engine output</summary>
        <dl className="facts">
          <dt>Engine</dt><dd>{run.build.engine} {run.build.version}, {run.build.label}</dd>
          <dt>Position</dt><dd><code>{run.fen}</code></dd>
          <dt>Limit</dt><dd>{run.limit.value.toLocaleString()} {run.limit.type}</dd>
          <dt>Lines requested</dt><dd>{run.multipv}</dd>
          {run.threads > 1 && <><dt>Threads</dt><dd>{run.threads}</dd></>}
          <dt>Completion</dt><dd>{result.completion}</dd>
          <dt>Repeatability</dt><dd>{run.threads > 1 ? 'A search with several threads does not repeat exactly' : run.build.capabilities.repeatable === 'exact' ? 'Identical on a repeat during the approval test, on one device' : 'Not shown to repeat exactly'}</dd>
          {run.build.runtime!.files.map(f => <span className="pair" key={f.path}><dt>{f.path}</dt><dd><code>{f.sha256}</code></dd></span>)}
          <dt>Engine source</dt><dd><a href={run.build.runtime!.source} target="_blank" rel="noreferrer">{run.build.runtime!.source}</a></dd>
        </dl>
        <pre className="mono">{result.rawLines.join('\n')}</pre>
      </details>}
    </>
  );
}
