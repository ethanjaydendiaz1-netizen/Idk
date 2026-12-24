// Game review: every move of a finished game classified and explained, with the evaluation bar and graph. The engine runs on
// this device after the game is over; nothing is sent to the server. While you play an online game, it will not start.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CLASSES, CLASS_INFO, evalText, reviewGame, type MoveClass, type PositionEval, type Review } from '../shared/review.ts';
import { replay } from '../shared/uci.ts';
import { legalMoves } from '../shared/variants.ts';
import { winPercent } from '../shared/fairplay.ts';
import { EnginesLocked, useRatedLock } from './fairplay.ts';
import { useComputerGames, type ComputerGame } from './play/computer-games.ts';
import { api } from './lib.tsx';
import { PlayBoard } from './play/board.tsx';
import { useOwned } from './play.tsx';
import { cores, resolveEngine, reviewEngines, savedSettings, saveSettings, startReviewEngine, type ReviewChoice, type ReviewEngine } from './review-engine.ts';
import { importPgn, MAX_PGN_CHARS } from '../shared/pgn-import.ts';
import { clampSettings, HASH_CHOICES, REVIEW_CAPS, THREAD_CHOICES, REVIEW_DEFAULTS, type ReviewLimitType, type ReviewSettings } from '../shared/review-settings.ts';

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

/** A short fingerprint of a game's start and moves (FNV-1a), so a saved review is never shown for a different game. */
function contentKey(g: GameForReview): string {
  let h = 0x811c9dc5;
  for (const ch of `${g.startFen}|${g.moves.join(' ')}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${g.moves.length}-${h.toString(16)}`;
}

/** Saves the reviewing player's mistakes, for the Mistake trainer. */
function saveMistakes(g: GameForReview, r: Review) {
  if (!g.you) return;
  const fens = [g.startFen, ...replay(g.startFen, g.moves).plies.map(p => p.fen)];
  const mine = r.moves.filter(m => m.color === g.you && ['mistake', 'blunder', 'miss'].includes(m.cls) && m.best)
    .map(m => ({ key: `${g.id === 'local' ? contentKey(g) : g.id}:${m.ply}`, fen: fens[m.ply]!, played: m.san, best: m.best!, bestSan: m.bestSan, cls: m.cls, at: Date.now() }));
  try {
    const all: typeof mine = JSON.parse(localStorage.getItem(MISTAKES) ?? '[]');
    const keys = new Set(all.map(x => x.key));
    localStorage.setItem(MISTAKES, JSON.stringify([...mine.filter(x => !keys.has(x.key)), ...all].slice(0, 300)));
  } catch { /* storage full or off: the review still shows */ }
}

/** Paste a game in PGN to review it here; nothing is sent to the server. */
function PasteGame({ onGame }: { onGame: (g: GameForReview) => void }) {
  const [text, setText] = useState('');
  const [you, setYou] = useState<'' | 'white' | 'black'>('');
  const [error, setError] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const r = importPgn(text);
    if ('error' in r) { setError(r.error); return; }
    const { chess960: _c, ...g } = r.game;
    onGame({ ...g, id: 'local', you: you || null });
  };
  return (
    <form className="form" onSubmit={submit} aria-labelledby="paste-title">
      <div className="wide">
        <h2 id="paste-title" style={{ marginTop: 0 }}>Review a game</h2>
        <p className="muted">Finish a game on the <a href="#/play">Play</a> page and choose Review, or paste any game in PGN: from this site, another site or a book. The review runs on this device; nothing is uploaded.</p>
      </div>
      <label className="field wide"><span>Game (PGN)</span>
        <textarea rows={8} value={text} maxLength={MAX_PGN_CHARS} spellCheck={false} placeholder={'[White "You"]\n[Black "Opponent"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *'}
          onChange={e => { setText(e.target.value); setError(''); }} />
      </label>
      <label className="field"><span>You played</span>
        <select value={you} onChange={e => setYou(e.target.value as typeof you)}>
          <option value="">Neither side (no mistakes saved)</option><option value="white">White</option><option value="black">Black</option>
        </select>
      </label>
      {error && <p className="notice bad" role="alert">{error}</p>}
      <button type="submit" className="primary" disabled={!text.trim()}>Review this game</button>
    </form>
  );
}

/** Your finished games against the computer that a review can cover. */
function YourGames({ onGame }: { onGame: (g: GameForReview) => void }) {
  const games = useComputerGames().filter(g => g.result && g.moves.length > 1 && (g.variant === 'standard' || g.variant === 'chess960'));
  const [all, setAll] = useState(false);
  if (!games.length) return null;
  const word = (g: ComputerGame) => (g.result === '1/2-1/2' ? 'Draw' : (g.result === '1-0') === (g.you === 'white') ? 'Won' : 'Lost');
  const open = (g: ComputerGame) => { const n = g.opponent.levelName ? `${g.opponent.name} (${g.opponent.levelName})` : g.opponent.name; onGame({ id: 'local', startFen: g.startFen, moves: g.moves, white: g.you === 'white' ? 'You' : n, black: g.you === 'black' ? 'You' : n, result: g.result, you: g.you }); };
  return (
    <section aria-label="Your games against the computer" className="my-games played">
      <h2>Your games against the computer</h2>
      <ul>{games.slice(0, all ? undefined : 6).map(g => <li key={g.id}><button type="button" onClick={() => open(g)}><b><i className={`outcome ${word(g).toLowerCase()}`}>{word(g)}</i> {g.opponent.name}{g.opponent.levelName && <small> {g.opponent.levelName}</small>}</b><span>{Math.ceil(g.moves.length / 2)} {g.moves.length < 3 ? 'move' : 'moves'}, {new Date(g.at).toLocaleDateString()}</span><em>Review</em></button></li>)}</ul>
      {games.length > 6 && !all && <p><button type="button" className="link" onClick={() => setAll(true)}>All {games.length}</button></p>}
    </section>
  );
}

export function GameReview({ id }: { id: string }) {
  const [game, setGame] = useState<GameForReview | null>(null);
  const [error, setError] = useState('');
  const [pasting, setPasting] = useState(false);
  const pasted = (g: GameForReview) => {
    try { sessionStorage.setItem(LOCAL, JSON.stringify(g)); } catch { /* storage off: the review still shows */ }
    setPasting(false); setError(''); setGame(g);
    if (id !== 'local') history.replaceState(null, '', '#/review/local');
  };
  useEffect(() => {
    if (id === 'paste') { setPasting(true); return; }
    if (id === 'local') {
      try { const g = JSON.parse(sessionStorage.getItem(LOCAL) ?? 'null') as GameForReview | null; g ? setGame(g) : setPasting(true); }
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
      <header className="page"><h1>Game review</h1>{game && !pasting && <p><button type="button" className="link" onClick={() => setPasting(true)}>Review another game (paste PGN)</button></p>}</header>
      {pasting ? <><YourGames onGame={pasted} /><PasteGame onGame={pasted} /></> : error ? <p className="notice bad" role="alert">{error}</p> : !game ? <p className="muted">Loading the game…</p> : <Reviewer key={`${game.id}:${contentKey(game)}:${game.you}`} game={game} />}
    </>
  );
}

const LIMIT_LABEL: Record<ReviewLimitType, string> = { nodes: 'Nodes per position', depth: 'Depth (plies)', movetime: 'Time per position (ms)' };

/** Engine, threads, hash, search limit and lines for review, kept in this browser. */
function ReviewSettingsForm({ settings, onChange, deep, disabled }: { settings: ReviewSettings; onChange: (s: ReviewSettings) => void; deep: boolean; disabled: boolean }) {
  const [choices, setChoices] = useState<ReviewChoice[] | null>(null);
  const [engine, setEngine] = useState<ReviewChoice | null>(null);
  useEffect(() => { reviewEngines().then(setChoices); }, []);
  // A saved engine that is no longer offered: back to automatic, and say so, rather than showing one engine and using another.
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (choices && settings.engine !== 'auto' && !choices.some(c => c.id === settings.engine)) { setGone(true); onChange({ ...settings, engine: 'auto' }); }
  }, [choices, settings.engine]);
  useEffect(() => { resolveEngine(settings.engine).then(setEngine, () => setEngine(null)); }, [settings.engine, choices]);
  const caps = REVIEW_CAPS[deep ? 'deep' : 'standard'];
  const facts = { threaded: !!engine?.threaded, cores: cores(), student: !!engine?.student };
  const shown = clampSettings(settings, caps, facts);
  // Stored as typed; each engine applies its own limits when it starts (switching engines keeps your choices).
  const set = (p: Partial<ReviewSettings>) => onChange({ ...settings, ...p });
  const maxThreads = facts.student || !facts.threaded ? 1 : caps.threads;
  const limitMax = caps[shown.limit.type];
  // The limit as typed: brought within its range when you leave the box (and again when the engine starts), not on each key.
  const [limitText, setLimitText] = useState(String(shown.limit.value));
  useEffect(() => { setLimitText(String(shown.limit.value)); }, [shown.limit.type, shown.limit.value]);
  const commitLimit = () => {
    const limit = { type: shown.limit.type, value: Number(limitText) };
    setLimitText(String(clampSettings({ ...settings, limit }, caps, facts).limit.value));
    set({ limit });
  };
  return (
    <details className="review-settings" open>
      <summary>Engine settings</summary>
      <div className="form-grid">
        <label className="field"><span>Engine</span>
          <select value={settings.engine} disabled={disabled} onChange={e => set({ engine: e.target.value })}>
            <option value="auto">Automatic{engine ? ` (${engine.name})` : ''}</option>
            {choices?.map(c => <option key={c.id} value={c.id} disabled={!c.usable}>{c.name}{c.usable ? '' : ` (${c.why})`}</option>)}
          </select>
          {gone && <small className="muted">The engine you chose before is no longer available here; Automatic is used instead.</small>}</label>
        <label className="field"><span>Threads</span>
          <select value={shown.threads} disabled={disabled || maxThreads === 1} onChange={e => set({ threads: Number(e.target.value) })}>
            {THREAD_CHOICES.map(t => <option key={t} value={t} disabled={t > maxThreads}>{t} thread{t === 1 ? '' : 's'}{t > maxThreads && facts.threaded && !facts.student ? ' (Deep review)' : ''}</option>)}
          </select>
          <small className="muted">{facts.student ? 'The student engine uses one thread.' : !facts.threaded ? 'This build is single-threaded.' : `${deep ? 'Up to 8.' : 'Up to 2; Deep review allows up to 8.'} This device reports ${facts.cores} cores${shown.threads > facts.cores ? ': more threads than that will not search faster' : ''}.`}</small></label>
        <label className="field"><span>Hash</span>
          <select value={shown.hashMb} disabled={disabled || facts.student} onChange={e => set({ hashMb: Number(e.target.value) })}>
            {HASH_CHOICES.map(h => <option key={h} value={h} disabled={h > caps.hashMb}>{h} MB{h > caps.hashMb ? ' (Deep review)' : ''}</option>)}
          </select>
          <small className="muted">{facts.student ? 'Not used by the student engine.' : `Up to ${caps.hashMb} MB${deep ? '' : '; Deep review allows up to 512 MB'}.`}</small></label>
        <label className="field"><span>Search limit</span>
          <select value={shown.limit.type} disabled={disabled} onChange={e => set({ limit: { type: e.target.value as ReviewLimitType, value: NaN } })}>
            <option value="nodes">Nodes</option><option value="depth">Depth</option><option value="movetime">Time</option>
          </select></label>
        <label className="field"><span>{LIMIT_LABEL[shown.limit.type]}</span>
          <input type="number" min={1} max={limitMax} value={limitText} disabled={disabled}
            onChange={e => setLimitText(e.target.value)}
            onBlur={commitLimit} onKeyDown={e => { if (e.key === 'Enter') commitLimit(); }} />
          <small className="muted">Up to {limitMax.toLocaleString('en')}.</small></label>
        <label className="field"><span>Lines</span>
          <input type="number" min={1} max={caps.lines} value={shown.lines} disabled={disabled || facts.student} onChange={e => set({ lines: Number(e.target.value) })} />
          <small className="muted">{facts.student ? 'The student engine gives one line.' : 'Two or more are needed to find “great” moves.'}</small></label>
      </div>
      <p className="muted small">Review always searches at full strength: a weakened engine would misjudge the moves it is judging, so strength here means how long it searches. More nodes, depth or time give a better review and take longer.
        {deep ? ' Deep review is yours: the higher limits are open.' : ' Deep review, a perk in the Rewards shop, raises the limits (up to 8 threads, 512 MB hash, 20 million nodes, depth 40, 20 s, 5 lines).'}
        {' '}<button type="button" className="link" disabled={disabled} onClick={() => onChange({ ...REVIEW_DEFAULTS })}>Reset to defaults</button></p>
    </details>
  );
}

interface SavedReview { review: Review; deep: boolean; engine: string; budget: string }

function Reviewer({ game }: { game: GameForReview }) {
  const owned = useOwned();
  const locked = useRatedLock();
  const deepOwned = owned.includes('feature-deep-review');
  const [settings, setSettingsState] = useState<ReviewSettings>(() => ({ ...REVIEW_DEFAULTS, ...savedSettings() }) as ReviewSettings);
  const setSettings = (s: ReviewSettings) => { setSettingsState(s); saveSettings(s); };
  // The last review of this game in this tab, with the engine and limits it was made with. One made with Deep review is shown
  // only while Deep review is yours.
  const cacheKey = `ucrn-review:${game.id}:${contentKey(game)}`;
  const [saved, setSaved] = useState<SavedReview | null>(() => {
    if (game.id === 'local') return null;
    try { const v = JSON.parse(sessionStorage.getItem(cacheKey) ?? 'null'); return v?.review ? v : null; } catch { return null; }
  });
  const review = saved && (!saved.deep || deepOwned) ? saved.review : null;
  const userStop = useRef(false);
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
    const ac = new AbortController(); abort.current = ac; userStop.current = false;
    // Busy from the first moment: loading the engine can take a while, and a second click would start a second review.
    setProgress({ done: 0, of: fens.length, engine: 'Starting the engine…', budget: '' });
    let engine: ReviewEngine | null = null;
    try {
      engine = await startReviewEngine(settings, deepOwned);
      if (ac.signal.aborted) throw new Error('Stopped.');
      const evals: PositionEval[] = [];
      setProgress({ done: 0, of: fens.length, engine: engine.name, budget: engine.budget });
      for (const fen of fens) {
        if (ac.signal.aborted) throw new Error('Stopped.');
        evals.push(await engine.evaluate(fen, ac.signal));
        setProgress(p => p && { ...p, done: evals.length });
      }
      const r = reviewGame(game.startFen, game.moves, evals, { twoLines: engine.twoLines });
      const s: SavedReview = { review: r, deep: deepOwned, engine: engine.name, budget: engine.budget };
      setSaved(s); setAt(0);
      try { sessionStorage.setItem(cacheKey, JSON.stringify(s)); } catch { /* too large: fine */ }
      saveMistakes(game, r);
    } catch (x) {
      if (abort.current !== ac || userStop.current) return;
      setError(x instanceof EnginesLocked || ac.signal.aborted ? 'Review stopped: an online game is being played in this browser, and the site’s engines stay off until it ends.' : (x as Error).message);
    } finally { engine?.dispose(); if (abort.current === ac) setProgress(null); }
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

  const head = <p className="muted">{game.white} (White) against {game.black} (Black){game.result ? ` · ${game.result}` : ''} · {Math.ceil(game.moves.length / 2)} {game.moves.length < 3 ? 'move' : 'moves'}</p>;
  if (!review) return (
    <section className="panel">
      {head}
      {locked ? <p className="notice">An online game is in progress in this browser. Review, like every engine on this site, stays off until it ends.</p> : <>
        <p>The engine analyses every position on this device and then classifies each move: brilliant, great, best, excellent, good, book, inaccuracy, mistake, miss or blunder, with a short explanation.</p>
        <ReviewSettingsForm settings={settings} onChange={setSettings} deep={deepOwned} disabled={!!progress} />
        {progress ? <><progress value={progress.done} max={progress.of} /> <span className="muted">{progress.done} of {progress.of} positions · {progress.engine} · {progress.budget}</span>
          <button onClick={() => { userStop.current = true; abort.current?.abort(); }}>Stop</button></>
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
        <p className="muted small">Reviewed by {saved!.engine}{saved!.budget ? ` · ${saved!.budget}` : ''} ·{' '}
          <button type="button" className="link" onClick={() => { setSaved(null); try { sessionStorage.removeItem(cacheKey); } catch { /* storage off */ } }}>Review again with other settings</button></p>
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
