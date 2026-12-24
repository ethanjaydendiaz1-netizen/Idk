// The Puzzles page: puzzles at your level, one for everyone each day, practice by theme, and two kinds of run. The puzzles are
// files of this site; your rating and history stay in this browser.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { HIGHEST, LOWEST, isRight, puzzleAt, THEMES, type Puzzle } from '../shared/puzzles.ts';
import { isProvisional } from '../shared/rating.ts';
import { checkSquare, legalMoves, play, sanMoves } from '../shared/variants.ts';
import { Board } from './lib.tsx';
import { PlayBoard } from './play/board.tsx';
import { Steps, useBrowse } from './play/parts.tsx';
import { bandsAround, dailyPuzzle, dayOf, daysInARow, keepRecord, loadBand, pickPuzzle, puzzleRecord, usePuzzleRecord, withPuzzle, type Kind } from './puzzle-store.ts';
import { playSound, useMoveSounds } from './sound.ts';

const themeOf = (id: string) => THEMES.find(t => t.id === id);
const solver = (p: Puzzle) => (p.fen.split(' ')[1] === 'w' ? 'black' : 'white');
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** The line of a puzzle in standard notation, numbered from 1; each move shows the position after it. */
function Line({ fen, moves, at, go }: { fen: string; moves: string[]; at: number; go: (n: number) => void }) {
  const san = sanMoves('standard', fen, moves), blackFirst = fen.split(' ')[1] === 'b' ? 1 : 0;
  return <p className="puzzle-line">{san.map((s, i) => { const ply = i + blackFirst; return <span key={i}>{ply % 2 === 0 ? <i>{ply / 2 + 1}.</i> : i === 0 && <i>1…</i>}<button type="button" aria-current={at === i + 1 || undefined} onClick={() => go(i + 1)}>{s}</button></span>; })}</p>;
}

type Said = 'watch' | 'move' | 'right' | 'wrong' | 'solved' | 'shown';
/**
 * One puzzle. The opponent moves first, then it is yours. `onResult` is called once: with true if every move was right and no help
 * was used, with false at the first mistake or hint. With `run`, the first mistake ends the puzzle.
 */
function Solve({ puzzle, run, onResult, children }: { puzzle: Puzzle; run?: boolean; onResult: (ok: boolean) => void; children?: (over: boolean) => ReactNode }) {
  const me = solver(puzzle), them = me === 'white' ? 'black' : 'white';
  const [line, setLine] = useState<string[]>([]);
  const [wrong, setWrong] = useState<string | null>(null);
  const [said, setSaid] = useState<Said>('watch');
  const [hint, setHint] = useState(false);
  const told = useRef(false);
  const tell = (ok: boolean) => { if (!told.current) { told.current = true; onResult(ok); } };
  const over = said === 'solved' || said === 'shown';
  const fens = useMemo(() => { const out = [puzzle.fen]; for (const m of line) out.push(play('standard', out.at(-1)!, m)!); return out; }, [puzzle, line]);

  // The opponent's moves: the one that starts the puzzle, and each reply.
  useEffect(() => {
    if (over || wrong || line.length % 2) return;
    const t = setTimeout(() => { setLine(l => [...l, puzzle.moves[l.length]!]); setSaid(s => (s === 'watch' ? 'move' : s)); }, run ? 280 : 550);
    return () => clearTimeout(t);
  }, [line, wrong, over]);
  // A wrong move stays on the board for a moment, then it is taken back.
  useEffect(() => { if (!wrong || run) return; const t = setTimeout(() => setWrong(null), 750); return () => clearTimeout(t); }, [wrong]);

  const { at, go } = useBrowse(line.length);
  const here = fens[over ? at : line.length]!, fen = wrong ? play('standard', here, wrong) ?? here : here;
  const yours = !over && !wrong && line.length % 2 === 1, check = checkSquare('standard', fen);
  useMoveSounds(line.length + (wrong ? 1 : 0), fen, !!check, false);

  const move = (uci: string) => {
    const r = isRight(puzzle, line.length, uci);
    setHint(false);
    if (r === 'no') { setWrong(uci); setSaid('wrong'); return tell(false); }
    const next = [...line, uci], done = r === 'mate' || next.length === puzzle.moves.length;
    setLine(next); setSaid(done ? 'solved' : 'right');
    if (done) { setTimeout(() => playSound('start'), 200); tell(true); }
  };
  const words: Record<Said, string> = { watch: `${capital(them)} is about to move.`, move: `Find the best move for ${capital(me)}.`, right: 'Right. Keep going.', wrong: run ? 'That was not it.' : 'That is not it. Try again.', solved: 'Solved.', shown: 'This was the solution.' };
  const last = wrong ?? (over ? line[at - 1] : line.at(-1)) ?? null;
  return (
    <div className="play-layout puzzle">
      <div>
        <div className={`puzzle-board ${said === 'solved' ? 'good' : wrong ? 'bad' : ''}`}>
          <PlayBoard fen={fen} orientation={me} legal={yours ? legalMoves('standard', fen) : []} onMove={move} check={check} lastMove={last} hint={hint && yours ? puzzle.moves[line.length]!.slice(0, 2) : null} label={`Puzzle board, ${me} to move`} />
        </div>
        {over && !run && <Steps at={at} count={line.length} go={go} />}
      </div>
      <aside>
        <p className="puzzle-say" role="status"><span className={`side-dot ${me}`} aria-hidden="true" />{words[said]}</p>
        {!over && !run && <p className="actions"><button type="button" disabled={!yours || hint} onClick={() => { tell(false); setHint(true); }}>Hint</button>
          <button type="button" disabled={!line.length} onClick={() => { tell(false); setWrong(null); setLine(puzzle.moves); setSaid('shown'); }}>Show the solution</button></p>}
        {children?.(over)}
        {over && !run && <>
          <Line fen={puzzle.fen} moves={line} at={at} go={go} />
          <p className="tags" aria-label="Themes">{puzzle.themes.map(t => <a key={t} href={`#/puzzles/${t}`}>{themeOf(t)?.name}</a>)}</p>
          <p className="muted">Puzzle rated {puzzle.rating}. <a href={`#/analyse?fen=${encodeURIComponent(puzzleAt(puzzle, 1))}`}>Analyse the position</a> or <a href={`https://lichess.org/training/${puzzle.id}`} target="_blank" rel="noopener noreferrer">see it at Lichess</a>.</p>
        </>}
      </aside>
    </div>
  );
}

const keep = (p: Puzzle, ok: boolean, kind: Kind) => { const now = Date.now(); keepRecord(withPuzzle(puzzleRecord(), p, ok, kind, now, dayOf(now))); };

/** The rating after each of the latest rated puzzles. Pointing at the line reads out one of them. */
function RatingLine() {
  const r = usePuzzleRecord(), pts = r.history.slice(-100);
  const [on, setOn] = useState<number | null>(null);
  if (pts.length < 5) return null;
  const W = 300, H = 74, all = pts.map(p => p.rating), lo = Math.min(...all), hi = Math.max(...all), x = (i: number) => 4 + (i / (pts.length - 1)) * (W - 8), y = (v: number) => 8 + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - 16);
  const i = on ?? pts.length - 1, p = pts[i]!;
  return (
    <figure className="rating-line">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Puzzle rating over the last ${pts.length} rated puzzles: from ${all[0]} to ${all.at(-1)}, lowest ${lo}, highest ${hi}`}
        onPointerMove={e => { const b = e.currentTarget.getBoundingClientRect(); setOn(Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - b.left) / b.width) * (pts.length - 1))))); }} onPointerLeave={() => setOn(null)}>
        <polyline points={all.map((v, k) => `${x(k)},${y(v)}`).join(' ')} />
        {on !== null && <line x1={x(i)} x2={x(i)} y1={2} y2={H - 2} />}
        <circle cx={x(i)} cy={y(p.rating)} r="4" />
      </svg>
      <figcaption>{on === null ? `Last ${pts.length} rated puzzles, between ${lo} and ${hi}` : `${p.rating} after ${p.ok ? 'solving' : 'missing'} one on ${new Date(p.at).toLocaleDateString()}`}</figcaption>
    </figure>
  );
}

function YourPuzzles() {
  const r = usePuzzleRecord();
  const weak = Object.entries(r.themes).filter(([id, [, n]]) => n >= 6 && themeOf(id) && themeOf(id)!.group !== 'Phases').map(([id, [s, n]]) => ({ id, s, n, rate: s / n })).sort((a, b) => a.rate - b.rate).slice(0, 3);
  return (
    <div className="your-puzzles">
      <p className="puzzle-rating"><b>{Math.round(r.rating.rating)}{isProvisional(r.rating) && '?'}</b> <span>puzzle rating</span></p>
      <RatingLine />
      <p className="muted">{r.tried ? `${r.solved.toLocaleString('en')} of ${r.tried.toLocaleString('en')} solved at the first try.` : 'It starts at 1500 and settles after a dozen puzzles.'} Kept in this browser.</p>
      {weak.length > 0 && <><h3>Worth practising</h3><ul className="weak">{weak.map(t => <li key={t.id}><a href={`#/puzzles/${t.id}`}>{themeOf(t.id)!.name}</a> <span>{t.s} of {t.n}</span></li>)}</ul></>}
    </div>
  );
}

/** Takes the keyboard, so Enter goes on, without moving the page: the board stays in view. */
function Next({ onClick }: { onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  return <p className="actions next-puzzle"><button ref={ref} className="primary lg" onClick={onClick}>Next puzzle</button></p>;
}

/** Puzzles one after another: rated and near your level, or practice on one theme. */
function Stream({ theme }: { theme: string | null }) {
  const [puzzle, setPuzzle] = useState<Puzzle | null>(null);
  const [error, setError] = useState('');
  const [change, setChange] = useState<number | null>(null);
  const next = useCallback(() => {
    setChange(null); setError('');
    const r = puzzleRecord();
    pickPuzzle(r.rating.rating, theme, r.seen).then(p => (p ? setPuzzle(p) : setError('There are no puzzles with this theme.')), x => setError((x as Error).message));
  }, [theme]);
  useEffect(() => { setPuzzle(null); next(); }, [next]);
  if (error) return <div className="notice bad" role="alert"><p>{error}</p><button onClick={next}>Try again</button></div>;
  if (!puzzle) return <p className="muted" role="status">Setting up the board…</p>;
  const done = (ok: boolean) => { const before = puzzleRecord().rating.rating; keep(puzzle, ok, theme ? 'practice' : 'rated'); if (!theme) setChange(Math.round(puzzleRecord().rating.rating) - Math.round(before)); };
  return <Solve key={puzzle.id} puzzle={puzzle} onResult={done}>{over => <>
    {change !== null && <p className={`change ${change < 0 ? 'down' : 'up'}`}>{change < 0 ? '−' : '+'}{Math.abs(change)} <span>rating</span></p>}
    {over && <Next onClick={next} />}
    <YourPuzzles />
  </>}</Solve>;
}

function useDaily(): { day: string; puzzle: Puzzle | null; error: string } {
  const [day] = useState(() => dayOf(Date.now()));
  const [s, set] = useState<{ puzzle: Puzzle | null; error: string }>({ puzzle: null, error: '' });
  useEffect(() => { let live = true; dailyPuzzle(day).then(puzzle => live && set({ puzzle, error: '' }), x => live && set({ puzzle: null, error: (x as Error).message })); return () => { live = false; }; }, [day]);
  return { day, ...s };
}

function Daily() {
  const { day, puzzle, error } = useDaily(), r = usePuzzleRecord();
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!puzzle) return <p className="muted" role="status">Setting up the board…</p>;
  const row = daysInARow(r.daily, day);
  return <Solve puzzle={puzzle} onResult={ok => keep(puzzle, ok, 'daily')}>{over => <>
    <p>{day in r.daily ? (r.daily[day] ? 'You solved today’s puzzle.' : 'You needed help with today’s puzzle.') : 'Everyone gets the same puzzle today.'} {row > 0 && <b>{row} {row === 1 ? 'day' : 'days'} in a row.</b>}</p>
    {over && <p className="actions"><a className="button primary lg" href="#/puzzles">More puzzles</a></p>}
    <p className="muted">A new one comes at midnight UTC. It does not change your rating.</p>
  </>}</Solve>;
}

const RUNS = {
  climb: { name: 'Climb', rule: 'Every puzzle is harder than the last. The first mistake ends it.', seconds: null, lives: 1, start: 600, rise: 50, icon: 'M4 20h4v-5h4v-5h4V5h4' },
  clock: { name: 'Three minutes', rule: 'Solve as many as you can. The third mistake ends it early.', seconds: 180, lives: 3, start: 550, rise: 40, icon: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z' },
} as const;
type Run = keyof typeof RUNS;

function Runs({ kind }: { kind: Run }) {
  const rule = RUNS[kind], r = usePuzzleRecord();
  const [game, setGame] = useState<{ seen: string[]; solved: number; top: number; missed: Puzzle[]; ends: number | null } | null>(null);
  const [puzzle, setPuzzle] = useState<Puzzle | null>(null);
  const [now, setNow] = useState(Date.now());
  const [over, setOver] = useState<{ solved: number; record: boolean } | null>(null);
  const [error, setError] = useState('');
  const ended = useRef(true);
  const playing = !!game && !over, left = game?.ends ? Math.max(0, game.ends - now) : null;
  const level = (solved: number) => Math.min(HIGHEST + 50, Math.max(LOWEST, rule.start + rule.rise * solved));

  const deal = (g: NonNullable<typeof game>) => pickPuzzle(level(g.solved + g.missed.length * 0.5), null, g.seen, Math.random).then(setPuzzle, x => setError((x as Error).message));
  const start = async () => {
    setOver(null); setError(''); setPuzzle(null);
    try { await loadBand(bandsAround(rule.start)[0]!); } catch (x) { return setError((x as Error).message); }
    const g = { seen: puzzleRecord().seen, solved: 0, top: 0, missed: [], ends: rule.seconds ? Date.now() + rule.seconds * 1000 : null };
    ended.current = false; setNow(Date.now()); setGame(g); void deal(g);
  };
  const finish = (g: NonNullable<typeof game>) => {
    if (ended.current) return;
    ended.current = true;
    const rec = puzzleRecord(), record = g.solved > rec.best[kind];
    if (record) keepRecord({ ...rec, best: { ...rec.best, [kind]: g.solved } });
    setOver({ solved: g.solved, record }); playSound('end');
  };
  useEffect(() => { if (!playing || !game?.ends) return; const t = setInterval(() => setNow(Date.now()), 200); return () => clearInterval(t); }, [playing, game?.ends]);
  useEffect(() => { if (playing && left === 0) finish(game!); }, [left, playing]);
  // The next puzzle's file is fetched ahead, so a run never waits for the network.
  useEffect(() => { if (game) void loadBand(bandsAround(level(game.solved + 3))[0]!).catch(() => {}); }, [game?.solved]);

  const done = (ok: boolean) => {
    if (!game || over || !puzzle) return;
    keep(puzzle, ok, 'run');
    const g = { ...game, seen: [...game.seen, puzzle.id], solved: game.solved + (ok ? 1 : 0), top: ok ? Math.max(game.top, puzzle.rating) : game.top, missed: ok ? game.missed : [...game.missed, puzzle] };
    setGame(g);
    if (g.missed.length >= rule.lives) setTimeout(() => finish(g), 700); else setTimeout(() => deal(g), ok ? 320 : 700);
  };
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!playing) return (
    <section className="run-card">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={rule.icon} /></svg>
      <h2>{over ? `${over.solved} solved` : rule.name}</h2>
      <p role="status">{over ? (over.record ? 'Your best yet.' : `Your best is ${r.best[kind]}.`) : rule.rule}{over && game && game.top > 0 && ` The hardest was rated ${game.top}.`}</p>
      {!over && r.best[kind] > 0 && <p className="muted">Your best is {r.best[kind]}.</p>}
      <p className="actions"><button className="primary lg" autoFocus={!!over} onClick={start}>{over ? 'Again' : 'Start'}</button></p>
      {over && game && game.missed.length > 0 && <><h3>{game.missed.length === 1 ? 'The one you missed' : 'The ones you missed'}</h3>
        <ul className="missed">{game.missed.map(p => { const fen = puzzleAt(p, 1), [best] = sanMoves('standard', fen, [p.moves[1]!]); return <li key={p.id}><a href={`#/analyse?fen=${encodeURIComponent(fen)}`}><Board fen={fen} label={`Missed puzzle, ${solver(p)} to move`} flipped={solver(p) === 'black'} /><b>{best}</b><span>{capital(solver(p))} to move, rated {p.rating}</span></a></li>; })}</ul></>}
    </section>
  );
  const lives = rule.lives - game.missed.length;
  return <>
    <div className="run-bar" role="status"><b>{game.solved}</b><span>solved</span>
      {left !== null && <time className={left < 20_000 ? 'low' : ''}>{Math.floor(left / 60_000)}:{String(Math.floor(left / 1000) % 60).padStart(2, '0')}</time>}
      {rule.lives > 1 && <span className="lives" aria-label={`${lives} of ${rule.lives} chances left`}>{Array.from({ length: rule.lives }, (_, i) => <i key={i} className={i < lives ? 'on' : ''} />)}</span>}
      <button type="button" onClick={() => finish(game)}>Stop</button></div>
    {puzzle ? <Solve key={puzzle.id} puzzle={puzzle} run onResult={done}>{() => <p className="muted">{rule.rule} This one is rated {puzzle.rating}.</p>}</Solve> : <p className="muted" role="status">Setting up the board…</p>}
  </>;
}

function Themes() {
  const r = usePuzzleRecord();
  return <>{(['Mates', 'Tactics', 'Ideas', 'Phases'] as const).map(g => <section key={g} aria-label={g}>
    <h2>{g}</h2>
    <ul className="themes">{THEMES.filter(t => t.group === g).map(t => { const [s, n] = r.themes[t.id] ?? [0, 0]; return <li key={t.id}><a href={`#/puzzles/${t.id}`}><b>{t.name}</b><span>{t.hint}</span><em>{n ? `${s} of ${n} solved` : 'Not tried yet'}</em></a></li>; })}</ul>
  </section>)}</>;
}

const TABS = [['', 'For you'], ['daily', 'Today’s puzzle'], ['themes', 'Themes'], ['climb', 'Climb'], ['clock', 'Three minutes']] as const;
export function Puzzles({ tab }: { tab: string }) {
  const theme = themeOf(tab), tabs = useRef<HTMLElement>(null);
  useEffect(() => { const box = tabs.current, on = box?.querySelector<HTMLElement>('[aria-current]'); if (box && on) box.scrollLeft = on.offsetLeft - (box.clientWidth - on.clientWidth) / 2; }, [tab]);
  return (
    <>
      <header className="page-head"><h1>Puzzles</h1></header>
      <nav className="tabs" ref={tabs} aria-label="Kinds of puzzle">{TABS.map(([id, name]) => <a key={id} href={`#/puzzles${id && `/${id}`}`} aria-current={(theme ? 'themes' : tab) === id ? 'page' : undefined}>{name}</a>)}</nav>
      {theme ? <><p className="theme-head"><b>{theme.name}.</b> {theme.hint} Practice does not change your rating. <a href="#/puzzles/themes">All themes</a></p><Stream key={theme.id} theme={theme.id} /></>
        : tab === 'daily' ? <Daily /> : tab === 'themes' ? <Themes /> : tab === 'climb' || tab === 'clock' ? <Runs key={tab} kind={tab} />
        : tab === '' ? <Stream key="rated" theme={null} /> : <p className="empty">There is no such kind of puzzle. <a href="#/puzzles">Puzzles at your level</a></p>}
    </>
  );
}

/** Today's puzzle on the front page. */
export function DailyCard() {
  const { day, puzzle, error } = useDaily(), r = usePuzzleRecord();
  if (error || !puzzle) return null;
  const row = daysInARow(r.daily, day), side = solver(puzzle);
  return (
    <section className="daily-card" aria-label="Today’s puzzle">
      <a className="daily-board" href="#/puzzles/daily" tabIndex={-1} aria-hidden="true"><Board fen={puzzleAt(puzzle, 1)} label="" flipped={side === 'black'} /></a>
      <div><h2>Today’s puzzle</h2><p>{capital(side)} to move. {day in r.daily ? (r.daily[day] ? 'You have solved it.' : 'You have tried it.') : 'Can you find the best move?'}{row > 1 && ` ${row} days in a row.`}</p>
        <p className="cta"><a className="button primary" href="#/puzzles/daily">{day in r.daily ? 'Look at it again' : 'Solve it'}</a><a className="button" href="#/puzzles">Puzzles at your level</a></p>
        <p className="muted">Practise forks, pins and {THEMES.length - 2} other themes, or see how many you can solve in three minutes.</p></div>
    </section>
  );
}
