// Game review: every move of a finished game classified and explained, with the evaluation bar and graph. The engine runs on
// this device after the game is over; nothing is sent to the server. While you play an online game, it will not start.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CLASSES, CLASS_INFO, evalText, reviewGame, type MoveClass, type PositionEval, type Review } from '../shared/review.ts';
import { replay } from '../shared/uci.ts';
import { legalMoves } from '../shared/variants.ts';
import { winPercent } from '../shared/fairplay.ts';
import { EnginesLocked, useRatedLock } from './fairplay.ts';
import { api } from './lib.tsx';
import { PlayBoard } from './play/board.tsx';
import { useOwned } from './play.tsx';
import { startReviewEngine, type ReviewEngine } from './review-engine.ts';

export interface GameForReview { id: string; startFen: string; moves: string[]; white: string; black: string; result: string | null; you: 'white' | 'black' | null }
const LOCAL = 'ucrn-review-local';
const MISTAKES = 'ucrn-mistakes';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** Opens a review of a game played on this device (against the computer, or engine against engine). */
export function reviewLocal(g: Omit<GameForReview, 'id'>) {
  sessionStorage.setItem(LOCAL, JSON.stringify({ ...g, id: 'local' }));
  location.hash = '#/review/local';
}

/** Vertical evaluation bar: White's share from the bottom. Shown only on finished games and games against the computer. */
export function EvalBar({ cp, mate, flipped = false }: { cp: number; mate: number | null; flipped?: boolean }) {
  const white = mate !== null ? (mate > 0 ? 100 : 0) : winPercent(cp);
  const label = mate !== null ? `M${Math.abs(mate)}` : (Math.abs(cp) / 100).toFixed(1);
  return (
    <div className={`evalbar ${flipped ? 'flipped' : ''}`} role="meter" aria-label="Evaluation" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(white)} aria-valuetext={evalText(cp, mate)}>
      <div className="evalbar-white" style={{ height: `${white}%` }} />
      <span className={`evalbar-label ${white >= 50 ? 'low' : 'high'}`}>{label}</span>
    </div>
  );
}

function EvalGraph({ graph, moves, at, onPick }: { graph: number[]; moves: Review['moves']; at: number; onPick: (ply: number) => void }) {
  const W = 600, H = 110, n = Math.max(1, graph.length - 1);
  const y = (cp: number) => H / 2 - (winPercent(cp) - 50) / 50 * (H / 2 - 4);
  const pts = graph.map((cp, i) => `${(i / n) * W},${y(cp)}`).join(' ');
  return (
    <svg className="evalgraph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Evaluation through the game"
      onClick={ev => { const r = (ev.currentTarget as SVGSVGElement).getBoundingClientRect(); onPick(Math.round((ev.clientX - r.left) / r.width * n)); }}>
      <polygon points={`0,${H} ${pts} ${W},${H}`} className="evalgraph-white" />
      <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="evalgraph-mid" />
      {moves.map((m, i) => ['blunder', 'mistake', 'miss', 'brilliant', 'great'].includes(m.cls) &&
        <circle key={i} cx={((i + 1) / n) * W} cy={y(graph[i + 1]!)} r={4} className={`mc-${m.cls}`} />)}
      <line x1={(at / n) * W} x2={(at / n) * W} y1={0} y2={H} className="evalgraph-at" />
    </svg>
  );
}

const Badge = ({ cls }: { cls: MoveClass }) => <span className={`mc mc-${cls}`} title={CLASS_INFO[cls].label} aria-label={CLASS_INFO[cls].label}>{CLASS_INFO[cls].symbol}</span>;

/** Saves the reviewing player's mistakes, for the Mistake trainer. */
function saveMistakes(g: GameForReview, r: Review) {
  if (!g.you) return;
  const fens = [g.startFen, ...replay(g.startFen, g.moves).plies.map(p => p.fen)];
  const mine = r.moves.filter(m => m.color === g.you && ['mistake', 'blunder', 'miss'].includes(m.cls) && m.best)
    .map(m => ({ key: `${g.id}:${m.ply}`, fen: fens[m.ply]!, played: m.san, best: m.best!, bestSan: m.bestSan, cls: m.cls, at: Date.now() }));
  try {
    const all: typeof mine = JSON.parse(localStorage.getItem(MISTAKES) ?? '[]');
    const keys = new Set(all.map(x => x.key));
    localStorage.setItem(MISTAKES, JSON.stringify([...mine.filter(x => !keys.has(x.key)), ...all].slice(0, 300)));
  } catch { /* storage full or off: the review still shows */ }
}

export function GameReview({ id }: { id: string }) {
  const [game, setGame] = useState<GameForReview | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (id === 'local') {
      try { const g = JSON.parse(sessionStorage.getItem(LOCAL) ?? 'null') as GameForReview | null; g ? setGame(g) : setError('There is no game from this device to review. Finish a game on the Play page first.'); }
      catch { setError('That game could not be read.'); }
      return;
    }
    const t = localStorage.getItem(`ucrn-play-seat:${id}`);
    api<{ status: string; variant: string; startFen: string | null; moves: (string | null)[]; white: { name: string | null }; black: { name: string | null }; result: string | null; you: 'white' | 'black' | null }>(
      `/play/games/${id}`, { headers: t ? { authorization: `Bearer ${t}` } : {} }).then(g => {
      if (g.status !== 'finished' && g.status !== 'aborted') { setError('A game can be reviewed only after it ends. The engine stays off while it is being played.'); return; }
      if (g.variant !== 'standard' && g.variant !== 'chess960') { setError('Review covers ordinary chess and Chess960.'); return; }
      setGame({ id, startFen: g.startFen ?? START, moves: g.moves.filter((m): m is string => !!m), white: g.white.name ?? 'White', black: g.black.name ?? 'Black', result: g.result, you: g.you });
    }, x => setError((x as Error).message));
  }, [id]);
  return (
    <>
      <header className="page"><h1>Game review</h1></header>
      {error ? <p className="notice bad" role="alert">{error}</p> : !game ? <p className="muted">Loading the game…</p> : <Reviewer game={game} />}
    </>
  );
}

function Reviewer({ game }: { game: GameForReview }) {
  const owned = useOwned();
  const locked = useRatedLock();
  const deepOwned = owned.includes('feature-deep-review');
  const [deep, setDeep] = useState(false);
  const cacheKey = `ucrn-review:${game.id}:${game.moves.length}:${deep ? 'deep' : 'std'}`;
  const [review, setReview] = useState<Review | null>(() => { try { return game.id === 'local' ? null : JSON.parse(sessionStorage.getItem(cacheKey) ?? 'null'); } catch { return null; } });
  const [progress, setProgress] = useState<{ done: number; of: number; engine: string; budget: string } | null>(null);
  const [error, setError] = useState('');
  const [at, setAt] = useState(0); // positions: 0 is the start, k is after move k
  const [flip, setFlip] = useState(game.you === 'black');
  const abort = useRef<AbortController | null>(null);
  const plies = useMemo(() => replay(game.startFen, game.moves).plies, [game]);
  const fens = useMemo(() => [game.startFen, ...plies.map(p => p.fen)], [game, plies]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (locked) abort.current?.abort(); }, [locked]);

  async function run() {
    setError(''); abort.current?.abort();
    const ac = new AbortController(); abort.current = ac;
    let engine: ReviewEngine | null = null;
    try {
      engine = await startReviewEngine(deep && deepOwned);
      const evals: PositionEval[] = [];
      setProgress({ done: 0, of: fens.length, engine: engine.name, budget: engine.budget });
      for (const fen of fens) {
        if (ac.signal.aborted) throw new EnginesLocked('Stopped.');
        evals.push(await engine.evaluate(fen, ac.signal));
        setProgress(p => p && { ...p, done: evals.length });
      }
      const r = reviewGame(game.startFen, game.moves, evals, { twoLines: engine.twoLines });
      setReview(r); setAt(0);
      try { sessionStorage.setItem(cacheKey, JSON.stringify(r)); } catch { /* too large: fine */ }
      saveMistakes(game, r);
    } catch (x) {
      setError(x instanceof EnginesLocked ? 'Review stopped: an online game is being played in this browser, and the site’s engines stay off until it ends.' : (x as Error).message);
    } finally { engine?.dispose(); setProgress(null); }
  }

  useEffect(() => {
    if (!review) return;
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select')) return;
      if (e.key === 'ArrowLeft') setAt(a => Math.max(0, a - 1));
      if (e.key === 'ArrowRight') setAt(a => Math.min(game.moves.length, a + 1));
      if (e.key === 'Home') setAt(0);
      if (e.key === 'End') setAt(game.moves.length);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [review, game.moves.length]);

  const head = <p className="muted">{game.white} (White) against {game.black} (Black){game.result ? ` · ${game.result}` : ''} · {game.moves.length} moves</p>;
  if (!review) return (
    <section className="panel">
      {head}
      {locked ? <p className="notice">An online game is in progress in this browser. Review, like every engine on this site, stays off until it ends.</p> : <>
        <p>The engine analyses every position on this device and then classifies each move: brilliant, great, best, excellent, good, book, inaccuracy, mistake, miss or blunder, with a short explanation.</p>
        {deepOwned && <label className="check"><input type="checkbox" checked={deep} onChange={e => setDeep(e.target.checked)} /> Deep review (ten times the search, more lines)</label>}
        {!deepOwned && <p className="muted small">Deep review, with ten times the search, is a perk in the Rewards shop.</p>}
        {progress ? <><progress value={progress.done} max={progress.of} /> <span className="muted">{progress.done} of {progress.of} positions · {progress.engine} · {progress.budget}</span>
          <button onClick={() => abort.current?.abort()}>Stop</button></>
          : <button className="primary" onClick={run}>Start review</button>}
      </>}
      {error && <p className="notice bad" role="alert">{error}</p>}
    </section>
  );

  const m = at > 0 ? review.moves[at - 1]! : null;
  const evalHere = at === 0 ? { cp: review.graph[0]!, mate: null } : m!.evalAfter;
  const rows = [];
  for (let i = 0; i < review.moves.length; i += 2) rows.push(review.moves.slice(i, i + 2));
  const firstBlack = review.moves[0]?.color === 'black';
  return (
    <>
      <section className="panel review-summary" aria-label="Summary">
        {head}
        {review.opening && <p>Opening: <b>{review.opening}</b>{review.bookPlies ? ` (book for ${review.bookPlies} ${review.bookPlies === 1 ? "half-move" : "half-moves"})` : ''}</p>}
        <table className="review-counts">
          <thead><tr><th></th><th>{game.white}</th><th>{game.black}</th></tr></thead>
          <tbody>
            <tr><th>Accuracy</th><td className="acc">{review.white.accuracy ?? '–'}</td><td className="acc">{review.black.accuracy ?? '–'}</td></tr>
            {CLASSES.map(c => <tr key={c}><th><Badge cls={c} /> {CLASS_INFO[c].label}</th><td>{review.white.counts[c]}</td><td>{review.black.counts[c]}</td></tr>)}
            <tr><th>Average centipawn loss</th><td>{review.white.acpl ?? '–'}</td><td>{review.black.acpl ?? '–'}</td></tr>
          </tbody>
        </table>
        <EvalGraph graph={review.graph} moves={review.moves} at={at} onPick={p => setAt(Math.max(0, Math.min(game.moves.length, p)))} />
      </section>
      <div className="review-main">
        <div className="review-board">
          <EvalBar cp={evalHere.cp} mate={evalHere.mate} flipped={flip} />
          <PlayBoard fen={fens[at]!} orientation={flip ? 'black' : 'white'} legal={[]} lastMove={m?.uci ?? null} label="Review board" />
        </div>
        <div className="review-side">
          <div className="actions">
            <button aria-label="First position" onClick={() => setAt(0)}>⏮</button>
            <button aria-label="Previous move" onClick={() => setAt(a => Math.max(0, a - 1))}>◀</button>
            <button aria-label="Next move" onClick={() => setAt(a => Math.min(game.moves.length, a + 1))}>▶</button>
            <button aria-label="Last position" onClick={() => setAt(game.moves.length)}>⏭</button>
            <button onClick={() => setFlip(f => !f)}>Flip board</button>
          </div>
          <div className="review-move" aria-live="polite">
            {m ? <>
              <h3><Badge cls={m.cls} /> {Math.floor(m.ply / 2) + 1}{m.color === 'white' ? '.' : '…'} {m.san} <span className={`mc-word mc-text-${m.cls}`}>{CLASS_INFO[m.cls].label}</span></h3>
              <ul>{m.explain.map((t, i) => <li key={i}>{t}</li>)}</ul>
              <p className="muted">Evaluation after the move: {evalText(m.evalAfter.cp, m.evalAfter.mate)}{m.bestSan && m.cls !== 'best' && m.cls !== 'brilliant' && m.cls !== 'great' && m.cls !== 'book' && m.cls !== 'forced' ? ` · best was ${m.bestSan}` : ''}</p>
            </> : <p className="muted">The starting position. Use the arrows (or the arrow keys) to step through the moves.</p>}
          </div>
          <ol className="review-moves">
            {rows.map((pair, r) => <li key={r}>
              <span className="num">{Math.floor(pair[0]!.ply / 2) + 1}.</span>
              {firstBlack && r === 0 && <span>…</span>}
              {pair.map(x => <button key={x.ply} aria-pressed={at === x.ply + 1} className={`rm mc-row-${x.cls}`} onClick={() => setAt(x.ply + 1)}><Badge cls={x.cls} /> {x.san}</button>)}
            </li>)}
          </ol>
        </div>
      </div>
    </>
  );
}

interface Mistake { key: string; fen: string; played: string; best: string; bestSan: string | null; cls: string; at: number }
/** Mistake trainer (perk): positions where you went wrong in reviewed games; find the engine's move. */
export function MistakeTrainer() {
  const [items, setItems] = useState<Mistake[]>(() => { try { return JSON.parse(localStorage.getItem(MISTAKES) ?? '[]'); } catch { return []; } });
  const [i, setI] = useState(0);
  const [answer, setAnswer] = useState<{ ok: boolean; san: string } | null>(null);
  const [score, setScore] = useState({ right: 0, tried: 0 });
  if (!items.length) return <p className="muted">No positions yet. Review your games (Play → finished game → Review); your mistakes, blunders and misses are collected here.</p>;
  const it = items[i % items.length]!;
  const side = it.fen.split(' ')[1] === 'w' ? 'white' : 'black';
  const legal = answer ? [] : legalMoves('standard', it.fen);
  const pick = (uci: string) => {
    const ok = uci === it.best;
    const san = replay(it.fen, [uci]).plies[0]?.san ?? uci;
    setAnswer({ ok, san }); setScore(s => ({ right: s.right + (ok ? 1 : 0), tried: s.tried + 1 }));
  };
  const next = () => { setAnswer(null); setI(x => x + 1); };
  const drop = () => { const left = items.filter(x => x.key !== it.key); setItems(left); localStorage.setItem(MISTAKES, JSON.stringify(left)); setAnswer(null); };
  return (
    <div className="trainer">
      <p>{items.length} position{items.length === 1 ? '' : 's'} · this session {score.right} of {score.tried}. You played {side === 'white' ? 'White' : 'Black'} and chose <b>{it.played}</b> ({it.cls}). Find a better move.</p>
      <div className="trainer-board"><PlayBoard fen={it.fen} orientation={side} legal={legal} onMove={pick} label="Trainer board" /></div>
      {answer && <p className={`notice ${answer.ok ? '' : 'bad'}`} role="status">{answer.ok ? `Yes: ${answer.san} is the engine’s move.` : `${answer.san ? `${answer.san} is not it. ` : ''}The engine’s move was ${it.bestSan ?? it.best}.`}</p>}
      <div className="actions">{answer ? <button className="primary" onClick={next}>Next position</button> : <button onClick={() => pick('')}>Show the answer</button>}
        {answer?.ok && <button onClick={drop}>Mastered: remove it</button>}</div>
    </div>
  );
}
