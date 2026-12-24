// The Play page: play the computer, watch two engines play each other, or play another person online, in ten game modes.
// Local games run entirely in this browser, which also keeps the ones you play (play/computer-games.ts). Online games are kept by the server, which checks every move.
import { useEffect, useMemo, useRef, useState } from 'react';
import { checkSquare, fogView, gameEnd, legalMoves, play, sanMoves, sideToMove, startFen, VARIANTS, variantOf, type GameEnd, type VariantId } from '../shared/variants.ts';
import { finishOf, rewardKey, useCosmetics } from './cosmetics.ts';
import { holdRatedLock, MoveMonitor, useRatedLock } from './fairplay.ts';
import { EvalBar, reviewLocal } from './review.tsx';
import { EngineIcon } from './engine-icon.tsx';
import { savedSettings, startReviewEngine, type ReviewEngine } from './review-engine.ts';
import { openingName } from '../shared/book.ts';
import { LOSS, toCp, type PositionEval } from '../shared/review.ts';
import { winPercent } from '../shared/fairplay.ts';
import { replay } from '../shared/uci.ts';
import { aged, forecast, isProvisional, POOL_NAMES, poolOf, ratingIn, START_VOLATILITY, stakesFor, type Pool, type PoolRating } from '../shared/rating.ts';
import { PLAY_STAKES } from '../shared/rewards.ts';
import { api, Field } from './lib.tsx';
import { useMe } from './me.ts';
import { gamePgn } from './pgn.ts';
import { usePrefs } from './prefs.ts';
import { playSound, useMoveSounds } from './sound.ts';
import { PlayBoard, type PlayBoardProps } from './play/board.tsx';
import { Board3DView } from './play/board3d.tsx';
import { CopyPgn, MoveList, PlayerBar, Steps, Taken, useBrowse } from './play/parts.tsx';
import { computerGames, dropGame, keepGame, positionsOf, useComputerGames, type ComputerGame } from './play/computer-games.ts';
import { rememberLevel, usualLevel } from './play/levels.ts';
import { useMyGames } from './play/my-games.ts';
import { finishedGame, seatKey, tokenOf } from './play/seats.ts';

/** The 3D board when it is switched on (not in Crazyhouse, whose pockets need the flat board), else the flat one. */
const AnyBoard = ({ three, ...p }: PlayBoardProps & { three: boolean }) => (three ? <Board3DView {...p} /> : <PlayBoard {...p} />);
import { availableOpponents, checkedMove, plays, startOpponent, type Mover, type OpponentSpec } from './play/opponents.ts';
import { MyEngines } from './play/my-engines-panel.tsx';

type Color = 'white' | 'black';
const other = (c: Color): Color => (c === 'white' ? 'black' : 'white');

function VariantPicker({ value, onChange, allowed }: { value: VariantId; onChange: (v: VariantId) => void; allowed?: (v: VariantId) => boolean }) {
  return (
    <div className="variants" role="group" aria-label="Game mode">
      {VARIANTS.map(v => {
        const ok = allowed ? allowed(v.id) : true;
        return <button key={v.id} type="button" aria-pressed={value === v.id} disabled={!ok} onClick={() => onChange(v.id)} title={ok ? v.description : 'No opponent you picked plays this mode.'}>
          <b>{v.name}</b><small className="muted">{v.description}</small></button>;
      })}
    </div>
  );
}

const resultText = (end: GameEnd, names: Record<Color, string>) =>
  end.result === '1/2-1/2' ? `Draw: ${end.reason}.` : `${end.result === '1-0' ? names.white : names.black} won: ${end.reason}.`;

/** Whether this browser has the 3D board mod and has it switched on. */
function use3d(): [boolean, boolean, (v: boolean) => void] {
  const has = useCosmetics().equipped.mods.includes('mod-3d');
  const [on, set] = useState(() => localStorage.getItem('ucrn-play-3d') !== 'off');
  return [has, has && on, v => { localStorage.setItem('ucrn-play-3d', v ? 'on' : 'off'); set(v); }];
}

// ---------------------------------------------------------------- local games (you vs computer, computer vs computer)

interface Side { kind: 'human' }
type Seat = Side | { kind: 'engine'; spec: OpponentSpec; level: number };
interface LocalSetup { variant: VariantId; white: Seat; black: Seat; n960?: number; /** Moves already made: one on the home page, or a game being carried on. */ moves?: string[]; /** The kept game this carries on. */ saved?: string }

function LocalGame({ setup, onExit, onRematch }: { setup: LocalSetup; onExit: () => void; onRematch: () => void }) {
  const [begin] = useState(() => {
    const start = startFen(setup.variant, setup.n960), fens = [start], moves: string[] = [];
    for (const m of setup.moves ?? []) { const next = play(setup.variant, fens.at(-1)!, m); if (!next) break; fens.push(next); moves.push(m); }
    return { fens, moves, id: setup.saved ?? crypto.randomUUID() };
  });
  const [fens, setFens] = useState(begin.fens);
  const [moves, setMoves] = useState<string[]>(begin.moves);
  const [end, setEnd] = useState<GameEnd | null>(null);
  const [thinking, setThinking] = useState<Color | null>(null);
  const [error, setError] = useState('');
  const [movers, setMovers] = useState<Partial<Record<Color, Mover>> | null>(null);
  const [flip, setFlip] = useState(false);
  const [has3d, on3d, set3d] = use3d();
  const owned = useOwned();
  const fen = fens[fens.length - 1]!;
  const turn = sideToMove(fen);
  const fog = setup.variant === 'fog';
  const human: Color | null = setup.white.kind === 'human' ? 'white' : setup.black.kind === 'human' ? 'black' : null;
  const names: Record<Color, string> = {
    white: setup.white.kind === 'human' ? 'You' : setup.white.spec.name,
    black: setup.black.kind === 'human' ? 'You' : setup.black.spec.name,
  };

  // Your games are kept as they are played, so closing the page loses nothing.
  useEffect(() => {
    const seat = human && setup[other(human)];
    if (!seat || seat.kind !== 'engine') return;
    if (moves.length > (human === 'white' ? 0 : 1)) keepGame({ id: begin.id, variant: setup.variant, startFen: fens[0]!, n960: setup.n960 ?? null, moves, you: human, opponent: { id: seat.spec.id, name: seat.spec.name, level: seat.level, levelName: seat.spec.levels[seat.level]?.name ?? '' }, result: end?.result ?? null, reason: end?.reason ?? null, at: Date.now() });
    else dropGame(begin.id);
  }, [moves, end]);

  // Load both engines once for the game; unload them when it ends.
  useEffect(() => {
    let live = true;
    const made: Partial<Record<Color, Mover>> = {};
    (async () => {
      try {
        for (const c of ['white', 'black'] as Color[]) { const s = setup[c]; if (s.kind === 'engine') made[c] = await startOpponent(s.spec, s.level); }
        if (live) setMovers(made);
      } catch (x) { if (live) setError(`An engine could not be started: ${(x as Error).message}`); }
    })();
    return () => { live = false; Object.values(made).forEach(m => m?.dispose()); };
  }, [setup]);

  function apply(uci: string) {
    const next = play(setup.variant, fen, uci);
    if (!next) return false;
    const all = [...fens, next];
    setFens(all); setMoves(m => [...m, uci]);
    setEnd(gameEnd(setup.variant, all));
    return true;
  }
  /** Takes back your last move, and the computer's answer to it if it has answered. */
  const undoable = turn === human ? 2 : 1;
  const canTakeBack = !!human && !end && moves.length >= undoable;
  function takeBack() {
    setThinking(null);
    setFens(f => f.slice(0, -undoable)); setMoves(m => m.slice(0, -undoable));
  }

  // When it is an engine's turn, ask it; its answer is checked like anyone else's.
  useEffect(() => {
    const seat = setup[turn];
    if (end || !movers || seat.kind !== 'engine') return;
    const mover = movers[turn];
    if (!mover) return;
    const ac = new AbortController();
    setThinking(turn);
    mover.move(setup.variant, fens[0]!, moves, fen, ac.signal).then(
      uci => {
        if (ac.signal.aborted) return;
        setThinking(null);
        const ok = checkedMove(setup.variant, fen, uci);
        if (!ok || !apply(ok)) setEnd({ result: turn === 'white' ? '0-1' : '1-0', reason: `${names[turn]} played ${uci}, which is not legal here` });
      },
      x => { if (!ac.signal.aborted) { setThinking(null); setEnd({ result: turn === 'white' ? '0-1' : '1-0', reason: `${names[turn]} failed (${(x as Error).message})` }); } },
    );
    return () => ac.abort();
  }, [fen, movers, end]);

  const orientation: Color = (human ?? 'white') === 'white' ? (flip ? 'black' : 'white') : flip ? 'white' : 'black';
  // In fog you see what your side sees; watching two engines, you see everything.
  const hidden = fog && !!human && !end;
  const mineAt = (i: number) => (i % 2 === 0) === (human === 'white');
  const { at, live, go } = useBrowse(moves.length);
  const fenAt = fens[at] ?? fen;
  const shown = hidden ? fogView(fenAt, human!) : { fen: fenAt, visible: null };
  const lastShown = at && !(hidden && !mineAt(at - 1)) ? moves[at - 1]! : null;
  const legal = human && turn === human && !end && live ? legalMoves(setup.variant, fen) : [];
  const shownMoves = sanMoves(setup.variant, fens[0]!, hidden ? moves.map((m, i) => (mineAt(i) ? m : null)) : moves);
  const checked = checkSquare(setup.variant, fenAt);
  useMoveSounds(moves.length, hidden ? null : fen, live && !!checked, !!end);

  // Evaluation bar and coach: only in games on this device against the computer or engine against engine, never in fog
  // (it would show what the fog hides) and never online. The engine lock stops it if an online game starts in this browser.
  const canEval = !fog && (setup.variant === 'standard' || setup.variant === 'chess960');
  const coach = canEval && !!human && owned.includes('feature-coach');
  const [barOn, setBarOn] = useState(() => localStorage.getItem('ucrn-evalbar') !== 'off');
  const [evals, setEvals] = useState<Record<string, PositionEval>>({});
  const [hint, setHint] = useState(false);
  const evaluator = useRef<Promise<ReviewEngine> | null>(null);
  // One evaluation at a time, in order, each kept: the coach needs the position before and after your move even when the
  // computer has already replied. Leaving the game stops the engine.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const gone = useRef(new AbortController());
  useEffect(() => () => { gone.current.abort(); evaluator.current?.then(e => e.dispose(), () => {}); }, []);
  useEffect(() => {
    if (!canEval || !(barOn || coach)) return;
    const signal = gone.current.signal;
    // The engine chosen for review; if it cannot start (revoked, or it needs an isolated page), the best one that can. A failure
    // is not kept, so the next move tries again (after an online game ends in another tab, for one).
    const bar = { limit: { type: 'nodes' as const, value: 150_000 }, lines: 1 };
    evaluator.current ??= startReviewEngine({ ...savedSettings(), ...bar }).catch(() => startReviewEngine({ ...savedSettings(), engine: 'auto', ...bar }));
    const engine = evaluator.current;
    engine.catch(() => { if (evaluator.current === engine) evaluator.current = null; });
    queue.current = queue.current.then(() => signal.aborted ? null : engine.then(e => e.evaluate(fen, signal)))
      .then(v => { if (v && !signal.aborted) setEvals(x => ({ ...x, [fen]: v })); }, () => {});
    setHint(false);
  }, [fen, barOn, coach]);
  const here = evals[fen], barEval = evals[fenAt];
  const whiteSign = sideToMove(fenAt) === 'white' ? 1 : -1;
  // Coach: how your last move compares with the engine's best, in the same terms as game review.
  // Your latest move, even after the computer has replied.
  const firstMover = sideToMove(fens[0]!);
  const lastPly = human ? moves.length - 1 - ((moves.length - 1 + (firstMover === human ? 0 : 1)) % 2) : -1;
  const coachNote = (() => {
    if (!coach || lastPly < 0) return null;
    const before = evals[fens[lastPly]!], after = evals[fens[lastPly + 1]!];
    if (!before || !after) return null;
    const loss = Math.max(0, winPercent(toCp(before)) - winPercent(-toCp(after))) / 100;
    const best = before.best && before.best !== moves[lastPly] ? replay(fens[lastPly]!, [before.best]).plies[0]?.san : null;
    const word = before.best === moves[lastPly] || loss < LOSS.excellent ? 'Strong move' : loss < LOSS.good ? 'Good move' : loss < LOSS.inaccuracy ? 'Inaccuracy' : loss < LOSS.mistake ? 'Mistake' : 'Blunder';
    const played = replay(fens[lastPly]!, [moves[lastPly]!]).plies[0]?.san ?? moves[lastPly];
    return `${played}: ${word.toLowerCase()}.${best && loss >= LOSS.good ? ` ${best} was better.` : ''}`;
  })();
  const opening = setup.variant === 'standard' ? openingName(moves.slice(0, at)) : null;
  const hintSan = here?.best && turn === human ? replay(fen, [here.best]).plies[0]?.san : null;
  const bar = (c: Color) => {
    const seat = setup[c];
    return <PlayerBar icon={seat.kind === 'engine' ? <EngineIcon name={names[c]} size={30} /> : undefined} taken={<Taken variant={setup.variant} fen={fenAt} side={c} />}
      end={thinking === c ? <span className="thinking muted" role="status">thinking…</span> : undefined}><b>{names[c]}</b>{seat.kind === 'engine' && <small> {seat.spec.levels[seat.level]?.name}</small>}</PlayerBar>;
  };

  return (
    <div className="play-layout">
      <div>
        {bar(other(orientation))}
        <div className="board-with-bar">
        {canEval && barOn && <EvalBar cp={barEval ? toCp(barEval) * whiteSign : 0} mate={barEval?.mate != null && barEval.mate !== 0 ? barEval.mate * whiteSign : null} flipped={orientation === 'black'} />}
        <AnyBoard three={on3d && setup.variant !== 'crazyhouse'} fen={shown.fen} orientation={orientation} legal={legal} onMove={uci => apply(uci)} lastMove={lastShown} visible={shown.visible} check={checked}
          label={`${variantOf(setup.variant)!.name} board, ${turn} to move`} />
        </div>
        {bar(orientation)}
        <Steps at={at} count={moves.length} go={go} />
      </div>
      <aside>
        <h2>{variantOf(setup.variant)!.name}</h2>
        <p className="muted">{opening ? <>Opening: <b>{opening}</b></> : variantOf(setup.variant)!.description}</p>
        {error && <p className="notice bad" role="alert">{error}</p>}
        {!movers && !error && <p className="muted" role="status">Starting the engines…</p>}
        {end ? <div className="gameover" role="status"><p><b>{end.result}</b> {resultText(end, names)}</p>
            {canEval && moves.length > 1 ? <><button className="primary lg" onClick={() => reviewLocal({ startFen: fens[0]!, moves, white: names.white, black: names.black, result: end.result, you: human })}>Review this game</button>
              <small>{human ? 'See your mistakes and the better moves, move by move.' : 'Every move classified and explained.'}</small></>
              : <small>Game review covers ordinary chess and Chess960.</small>}</div>
          : <p role="status">{!live ? 'You are looking back. Step forward to the latest position to go on.' : turn === human ? 'Your move.' : `${names[turn]} to move.`}</p>}
        {coach && <div className="coach" role="status"><span className="coach-mark" aria-hidden="true">?</span><b>Coach</b> {coachNote ?? (turn === human ? 'Your move.' : 'Watching.')}
          {turn === human && !end && (hint ? <span> Hint: <b>{hintSan ?? '…'}</b></span> : <button onClick={() => setHint(true)}>Hint</button>)}</div>}
        <MoveList moves={shownMoves} at={at} onPick={go} />
        <p className="actions">
          {end ? <button className="primary" onClick={onRematch}>Play again, colours swapped</button> : null}
          {canTakeBack && <button onClick={takeBack}>Take back</button>}
          {canEval && <label className="check"><input type="checkbox" checked={barOn} onChange={e => { localStorage.setItem('ucrn-evalbar', e.target.checked ? 'on' : 'off'); setBarOn(e.target.checked); }} /> Evaluation bar</label>}
          {!end && human && moves.length > 0 && <button onClick={() => setEnd({ result: human === 'white' ? '0-1' : '1-0', reason: 'you resigned' })}>Resign</button>}
          <button onClick={() => setFlip(f => !f)}>Flip board</button>
          {has3d && <label className="check"><input type="checkbox" checked={on3d} onChange={e => set3d(e.target.checked)} /> 3D board</label>}
          {end && !shownMoves.includes(null) && moves.length > 0 && <CopyPgn file="ucrn-game.pgn" text={() => gamePgn({ event: 'Game against the computer', site: location.host, white: names.white, black: names.black, result: end.result, reason: end.reason,
            variant: setup.variant === 'standard' ? null : variantOf(setup.variant)!.name, startFen: fens[0]!, san: shownMoves as string[], at: Date.now() })} />}
          {end && canEval && <a className="button" href={`#/analyse?fen=${encodeURIComponent(fenAt)}`}>Analyse this position</a>}
          <button className={end ? undefined : 'primary'} onClick={onExit}>New game</button>
        </p>
        {setup.variant === 'chess960' && <p className="muted">Starting position {setup.n960 ?? 'random'}.</p>}
        <p className="muted">{human ? end ? 'This game is in your list on the Review page.' : 'Kept in this browser as you play: you can close the page and carry on later.' : 'Played in your browser.'}</p>
      </aside>
    </div>
  );
}

function OpponentPicker({ list, value, onChange, label }: { list: OpponentSpec[]; value: number; onChange: (i: number) => void; label: string }) {
  return <div className="opponents" role="group" aria-label={label}>
    {list.map((o, i) => <button key={o.id} type="button" aria-pressed={value === i} onClick={() => onChange(i)}>
      <span className="opp-head"><EngineIcon name={o.name} /><b>{o.name}</b></span><small className="muted">{o.tagline}</small><small>{o.variants === 'all' ? 'Every mode' : o.variants.map(v => variantOf(v)!.name).join(', ')}</small>
    </button>)}
  </div>;
}

function LevelPicker({ o, value, onChange, label }: { o: OpponentSpec; value: number; onChange: (i: number) => void; label: string }) {
  return <Field label={label} hint={o.levels[value]?.detail}><select value={value} onChange={e => { rememberLevel(o.kind, Number(e.target.value)); onChange(Number(e.target.value)); }}>
    {o.levels.map((l, i) => <option key={i} value={i}>{l.name}</option>)}
  </select></Field>;
}

function Position960({ variant, value, onChange }: { variant: VariantId; value: string; onChange: (v: string) => void }) {
  if (variant !== 'chess960') return null;
  return <Field label="Chess960 position" hint="0 to 959; 518 is the ordinary start. Leave empty for a random one.">
    <input inputMode="numeric" pattern="\d{1,3}" value={value} onChange={e => onChange(e.target.value)} placeholder="random" /></Field>;
}
const n960 = (s: string) => { const n = Number(s); return s.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 959 ? n : undefined; };

function useOpponents() {
  const [list, set] = useState<OpponentSpec[] | null>(null);
  const [version, setVersion] = useState(0);
  const { key } = useCosmetics();
  useEffect(() => {
    // The Grandmaster level comes with the shop feature of that name.
    const owned = key ? api<{ owned: string[] }>('/rewards/me', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } }).then(m => m.owned.includes('feature-gm-bot'), () => false) : Promise.resolve(false);
    owned.then(gm => availableOpponents(gm)).then(set);
  }, [key, version]);
  return [list, () => setVersion(v => v + 1)] as const;
}

const asked = (name: string) => new URLSearchParams(location.hash.split('?')[1] ?? '').get(name);
const askedOpponent = () => asked('vs');

function VsComputer({ onStart }: { onStart: (s: LocalSetup) => void }) {
  const [list, reload] = useOpponents();
  const [variant, setVariant] = useState<VariantId>('standard');
  // The Engines page links here with the engine to play (#/play?vs=ID).
  const [wanted] = useState(askedOpponent);
  const [chosen, setPick] = useState<number | null>(null);
  const [all, setAll] = useState(!wanted);
  const [switched, setSwitched] = useState('');
  const [level, setLevel] = useState<number | null>(null);
  const [color, setColor] = useState<'white' | 'black' | 'random'>('white');
  const [pos, setPos] = useState('');
  if (!list) return <p className="muted" role="status">Finding opponents…</p>;
  const pick = chosen ?? Math.max(0, list.findIndex(x => x.id === wanted));
  const o = list[pick]!;
  const lv = Math.min(level ?? usualLevel(o.kind, o.levels), o.levels.length - 1);
  const choose = (i: number) => { setPick(i); setLevel(null); };
  const shown = all ? list : [o];
  return (
    <>
      <Unfinished />
      <h2>Opponent</h2>
      <OpponentPicker list={shown} value={all ? pick : 0} onChange={i => { if (!all) return; setSwitched(''); choose(i); if (!plays(list[i]!, variant)) setVariant('standard'); }} label="Opponent" />
      {!all && <p><button type="button" onClick={() => setAll(true)}>Choose another opponent</button></p>}
      <MyEngines list={list} onChange={() => { setPick(0); reload(); }} />
      {!list.some(x => x.kind === 'stockfish') && <p className="muted">Stockfish and the practice partner appear here once the site owner has approved the browser build of Stockfish on the Engines page.</p>}
      <h2>Game mode</h2>
      <VariantPicker value={variant} onChange={v => {
        setVariant(v); setSwitched('');
        if (plays(o, v)) return;
        const i = list.findIndex(x => plays(x, v));
        choose(i); setSwitched(`${o.name} does not play ${variantOf(v)!.name}, so your opponent is now ${list[i]!.name}.`);
      }} />
      {switched && <p className="notice" role="status">{switched}</p>}
      <div className="go-bar">
        <LevelPicker o={o} value={lv} onChange={setLevel} label="Strength" />
        <Field label="You play"><select value={color} onChange={e => setColor(e.target.value as typeof color)}><option value="white">White</option><option value="black">Black</option><option value="random">Random</option></select></Field>
        <Position960 variant={variant} value={pos} onChange={setPos} />
        <button className="primary lg" onClick={() => {
          const me: Color = color === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : color;
          const engine: Seat = { kind: 'engine', spec: o, level: lv };
          onStart({ variant, white: me === 'white' ? { kind: 'human' } : engine, black: me === 'black' ? { kind: 'human' } : engine, n960: n960(pos) });
        }}>Play {o.name}</button>
      </div>
    </>
  );
}

function EngineVsEngine({ onStart }: { onStart: (s: LocalSetup) => void }) {
  const [list] = useOpponents();
  const [variant, setVariant] = useState<VariantId>('standard');
  const [a, setA] = useState(0), [b, setB] = useState(0);
  const [la, setLa] = useState(1), [lb, setLb] = useState(2);
  const [pos, setPos] = useState('');
  if (!list) return <p className="muted" role="status">Finding engines…</p>;
  const wa = list[a]!, wb = list[b]!;
  const ok = plays(wa, variant) && plays(wb, variant);
  return (
    <>
      <div className="pairing">
        <div><h2>White</h2><OpponentPicker list={list} value={a} onChange={setA} label="White engine" /><LevelPicker o={wa} value={Math.min(la, wa.levels.length - 1)} onChange={setLa} label="White strength" /></div>
        <div><h2>Black</h2><OpponentPicker list={list} value={b} onChange={setB} label="Black engine" /><LevelPicker o={wb} value={Math.min(lb, wb.levels.length - 1)} onChange={setLb} label="Black strength" /></div>
      </div>
      <h2>Game mode</h2>
      <VariantPicker value={variant} onChange={setVariant} allowed={v => plays(wa, v) && plays(wb, v)} />
      <div className="form"><Position960 variant={variant} value={pos} onChange={setPos} /></div>
      <p className="muted">One game, shown move by move. For results that mean something, use an experiment: one game says almost nothing about strength.</p>
      <p className="actions">
        <button className="primary" disabled={!ok} onClick={() => onStart({ variant, n960: n960(pos),
          white: { kind: 'engine', spec: wa, level: Math.min(la, wa.levels.length - 1) }, black: { kind: 'engine', spec: wb, level: Math.min(lb, wb.levels.length - 1) } })}>Start the game</button></p>
    </>
  );
}

// ---------------------------------------------------------------- online games

interface LobbyGame {
  id: string; variant: VariantId; host: string | null; hostColor: Color; minutes: number; incrementSeconds: number; stake: number; createdAt: number;
  rated: boolean; hostRating: number | null; hostDeviation: number | null; hostTitle: string | null; maxRatingGap: number | null;
}
interface Lobby { items: LobbyGame[]; active: number }
interface SeatView { name: string | null; joined: boolean; ms: number | null; title: string | null; rating: number | null; provisional: boolean | null; stake: number; delta: number | null; look: string | null }
interface OnlineView {
  id: string; variant: VariantId; status: 'open' | 'active' | 'finished' | 'aborted'; result: string | null; reason: string | null; you: Color | null; stake: number; rated: boolean;
  white: SeatView; black: SeatView;
  clock: { initialMs: number; incrementMs: number } | null; turn: Color; ply: number; fen: string | null; visible: string[] | null; moves: (string | null)[]; startFen: string | null;
  lastMove: string | null; drawOffer: Color | null; legal: string[]; updatedAt: number;
}
interface MyRating { value: number; games: number; peak: number; provisional: boolean; deviation: number; pool: Pool; pools: PoolRating[] }
interface RatingList {
  pool: Pool; pools: { id: Pool; name: string; players: number }[];
  items: { place: number; name: string | null; title: string | null; rating: number; peak: number | null; deviation: number; games: number; provisional: boolean }[];
}
const auth = (id: string): Record<string, string> => { const t = tokenOf(id); return t ? { authorization: `Bearer ${t}` } : {}; };
const NAME_KEY = 'ucrn-play-name';
const keyBody = () => { const k = rewardKey(); return k ? { rewardKey: k } : {}; };

const NOTHING: string[] = [];
/** The items this browser's reward key owns (for features such as premoves). */
export const useOwned = (): string[] => useMe()?.owned ?? NOTHING;
/** The legal moves of `side` if it were its turn: what a premove may be. Checked again when it is played. */
function premoveOptions(variant: VariantId, fen: string, side: Color): string[] {
  const f = fen.split(' ');
  if (f.length < 4) return [];
  f[1] = side === 'white' ? 'w' : 'b'; f[3] = '-';
  try { return legalMoves(variant, f.join(' ')); } catch { return []; }
}

/** What a rated game against this host would mean for you: your chances, the rating change for each result, and your share of the pot. */
function stakesLine(me: MyRating, g: LobbyGame) {
  const now = Date.now(), own = aged(ratingIn(me.pools, poolOf(g.variant)), now);
  const f = forecast(own, { rating: g.hostRating!, deviation: g.hostDeviation ?? 200, volatility: START_VOLATILITY, at: null }, now);
  const sign = (n: number) => (Math.round(n) > 0 ? `+${Math.round(n)}` : Math.round(n) < 0 ? `−${Math.abs(Math.round(n))}` : '±0');
  const share = g.stake ? stakesFor(g.stake, f.expected).white : 0;
  return `Win ${sign(f.win)}, draw ${sign(f.draw)}, lose ${sign(f.loss)}${g.stake ? `; you put in ${share} of ${2 * g.stake}` : ''}`;
}

/** A rating with a question mark while it is provisional. */
const Rating = ({ value, provisional }: { value: number; provisional?: boolean | null }) => <>{value}{provisional && <abbr className="provisional" title="Provisional: too few recent games to be sure of this rating">?</abbr>}</>;

function RatingTable() {
  const [pool, setPool] = useState<Pool>('chess');
  const [list, setList] = useState<RatingList | null>(null);
  useEffect(() => { let live = true; api<RatingList>(`/play/ratings?pool=${pool}`).then(l => live && setList(l), () => {}); return () => { live = false; }; }, [pool]);
  if (!list) return null;
  const pools = list.pools.some(p => p.id === 'chess') ? list.pools : [{ id: 'chess' as Pool, name: POOL_NAMES.chess, players: 0 }, ...list.pools];
  return (
    <section aria-label="Rating list" className="rating-list">
      <h2>Rating list</h2>
      {pools.length > 1 && <div className="chips" role="group" aria-label="Rating pool">{pools.map(p => <button key={p.id} type="button" aria-pressed={pool === p.id} onClick={() => setPool(p.id)}>{p.name} <small>{p.players}</small></button>)}</div>}
      {list.items.length === 0 ? <p className="empty">Nobody has finished a rated game{pool === 'chess' ? '' : ` of ${POOL_NAMES[pool]}`} yet.</p> :
        <table><thead><tr><th>#</th><th>Player</th><th>Rating</th><th>Best</th><th>Games</th></tr></thead><tbody>
          {list.items.map(r => <tr key={r.place}><td>{r.place}</td><td>{r.title && <span className="player-title">{r.title}</span>} {r.name ?? 'Anonymous'}</td>
            <td title={`Give or take ${2 * r.deviation}`}><Rating value={r.rating} provisional={r.provisional} /></td><td>{r.peak ?? '–'}</td><td>{r.games}</td></tr>)}
        </tbody></table>}
      <p className="muted">Glicko-2 ratings from rated online games here, starting at 1500: one for ordinary chess at every speed, and one for each variant. ? marks a provisional rating, not yet sure to within about 220 points; those are listed after the others. Names are what players chose; they are not checked.</p>
    </section>
  );
}

/** Games of yours that are still open, so that closing the page does not lose them. */
export function MyGames() {
  const games = useMyGames(), kept = useComputerGames().filter(g => !g.result);
  if (!games.length && !kept.length) return null;
  return <section aria-label="Your games" className="my-games"><h2>Your games</h2><ul>{games.map(g => <li key={g.id} className={g.yourTurn ? 'your-turn' : ''}>
    <a href={`#/play/${g.id}`}><b>{g.status === 'open' ? 'Waiting for an opponent' : `Against ${g.opponent ?? 'Anonymous'}`}</b><span>{variantOf(g.variant)?.name}{g.rated ? ', rated' : ''}</span>
      <em>{g.status === 'open' ? 'Open' : g.yourTurn ? 'Your move' : 'Their move'}</em></a></li>)}{kept.map(g => <KeptGame key={g.id} g={g} />)}</ul></section>;
}
/** A game against the computer that is not over. */
const KeptGame = ({ g }: { g: ComputerGame }) => <li className="kept">
  <a href={`#/play?resume=${g.id}`}><b>Against {g.opponent.name}{g.opponent.levelName && <small> {g.opponent.levelName}</small>}</b><span>{variantOf(g.variant)?.name}, {Math.ceil(g.moves.length / 2)} {g.moves.length < 3 ? 'move' : 'moves'}</span><em>Carry on</em></a>
  <button type="button" aria-label={`Remove the game against ${g.opponent.name}`} title="Remove" onClick={() => { if (confirm('Remove this unfinished game?')) dropGame(g.id); }}>×</button></li>;
function Unfinished() {
  const kept = useComputerGames().filter(g => !g.result);
  return kept.length ? <section aria-label="Unfinished games" className="my-games"><h2>Carry on</h2><ul>{kept.map(g => <KeptGame key={g.id} g={g} />)}</ul></section> : null;
}

const PACES = [[1, 0], [3, 2], [5, 3], [10, 5], [15, 10], [30, 20], [0, 0]] as const;
function PacePicker({ minutes, inc, onChange }: { minutes: string; inc: string; onChange: (m: string, i: string) => void }) {
  return <div className="chips paces" role="group" aria-label="Clock">{PACES.map(([m, i]) => <button key={`${m}+${i}`} type="button" aria-pressed={Number(minutes) === m && (m === 0 || Number(inc) === i)} onClick={() => onChange(String(m), String(i))}>{m ? `${m}+${i}` : 'No clock'}</button>)}</div>;
}

function Online() {
  const [lobby, setLobby] = useState<Lobby | null>(null);
  const [error, setError] = useState('');
  const [variant, setVariant] = useState<VariantId>('standard');
  const [color, setColor] = useState<'white' | 'black' | 'random'>('random');
  const [minutes, setMinutes] = useState('5'), [inc, setInc] = useState('3');
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [listed, setListed] = useState(true);
  const [rated, setRated] = useState(false);
  const [gap, setGap] = useState(0);
  const [stake, setStake] = useState(0);
  const key = rewardKey();
  const mine: MyRating | null = useMe()?.rating ?? null;
  const [pos, setPos] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => api<Lobby>('/play/games').then(l => live && (setLobby(l), setError('')), e => live && setError((e as Error).message));
    load(); const id = setInterval(load, 4000);
    return () => { live = false; clearInterval(id); };
  }, []);
  const nameBody = () => { const n = name.trim(); localStorage.setItem(NAME_KEY, n); return n ? { name: n.slice(0, 32) } : {}; };
  const isRated = rated || stake > 0;
  async function create() {
    setBusy(true); setError('');
    try {
      const r = await api<{ id: string; token: string }>('/play/games', { method: 'POST', body: JSON.stringify({ variant, color, minutes: Number(minutes), incrementSeconds: Number(inc), listed, position960: n960(pos), ...nameBody(), ...keyBody(),
        ...(isRated && key ? { rated: true, stake, ...(gap ? { maxRatingGap: gap } : {}) } : {}) }) });
      localStorage.setItem(seatKey(r.id), r.token);
      location.hash = `#/play/${r.id}`;
    } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  }
  async function quick() {
    setBusy(true); setError('');
    try {
      const r = await api<{ id: string; token: string; matched: boolean }>('/play/quick', { method: 'POST', body: JSON.stringify({ variant, minutes: Math.max(0.5, Number(minutes) || 5), incrementSeconds: Number(inc), stake, ...nameBody(), rewardKey: key }) });
      localStorage.setItem(seatKey(r.id), r.token);
      location.hash = `#/play/${r.id}`;
    } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  }
  async function join(id: string, needsKey: boolean) {
    setBusy(true); setError('');
    if (needsKey && !key) { setError('This game is rated. Create a reward key on the Rewards page first.'); setBusy(false); return; }
    try { const r = await api<{ token: string }>(`/play/games/${id}/join`, { method: 'POST', body: JSON.stringify({ ...nameBody(), ...keyBody() }) }); localStorage.setItem(seatKey(id), r.token); location.hash = `#/play/${id}`; }
    catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  }
  const outOfRange = (g: LobbyGame) => !!(mine && g.rated && g.maxRatingGap != null && g.hostRating != null && Math.abs(g.hostRating - Math.round(aged(ratingIn(mine.pools, poolOf(g.variant)), Date.now()).rating)) > g.maxRatingGap);
  return (
    <>
      <p>Play another person. No account: the browser that creates or joins a game keeps a secret seat key for it, so you can reload the page and carry on, but only in this browser.
        With a reward key you can play <b>rated</b> games, which change your rating{mine?.games ? <> (yours in {POOL_NAMES[mine.pool]}: <b><Rating value={mine.value} provisional={mine.provisional} /></b>)</> : ''}.</p>
      <MyGames />
      <Field label="Your name (shown to your opponent)"><input value={name} maxLength={32} onChange={e => setName(e.target.value)} placeholder="Anonymous" /></Field>
      {key && <section aria-label="Quick match" className="panel">
        <h2>Quick match</h2>
        <p className="muted">A rated game against the waiting player closest to your rating, with the variant, clock and stake chosen under “Create a game”. If nobody is close, a game opens for players within 200 of you.</p>
        <p className="actions"><button className="primary" disabled={busy || !mine} onClick={quick}>Find a fair opponent</button></p>
      </section>}
      <h2>Waiting for an opponent</h2>
      {error && <p className="notice bad" role="alert">{error}</p>}
      {!lobby ? <p className="muted" role="status">Loading…</p> : lobby.items.length === 0 ? <p className="empty">Nobody is waiting. Create a game below{lobby.active ? `; ${lobby.active} being played now` : ''}.</p> :
        <table><thead><tr><th>Mode</th><th>Player</th><th>Time</th><th>Rated</th><th /></tr></thead><tbody>
          {lobby.items.map(g => <tr key={g.id}><td>{variantOf(g.variant)?.name}</td>
            <td>{g.hostTitle && <span className="player-title">{g.hostTitle}</span>} {g.host ?? 'Anonymous'} ({g.hostColor}){g.hostRating != null && <> · <Rating value={g.hostRating} provisional={g.hostDeviation != null && isProvisional({ deviation: g.hostDeviation })} /></>}</td>
            <td>{g.minutes ? `${g.minutes}+${g.incrementSeconds}` : 'No clock'}</td>
            <td>{g.rated ? <>{g.stake ? `${g.stake}-point stake` : 'Rated'}{g.maxRatingGap ? ` · within ${g.maxRatingGap}` : ''}{mine && g.hostRating != null && <><br /><small className="muted">{stakesLine(mine, g)}</small></>}</> : 'Casual'}</td>
            <td><button disabled={busy || !!tokenOf(g.id) || outOfRange(g)} title={outOfRange(g) ? 'Your rating is outside this player’s range' : undefined} onClick={() => join(g.id, g.rated)}>{tokenOf(g.id) ? 'Yours' : outOfRange(g) ? 'Out of range' : 'Join'}</button></td></tr>)}
        </tbody></table>}
      <h2>Create a game</h2>
      <VariantPicker value={variant} onChange={setVariant} />
      <PacePicker minutes={minutes} inc={inc} onChange={(m, i) => { setMinutes(m); setInc(i); }} />
      <div className="form">
        <Field label="You play"><select value={color} onChange={e => setColor(e.target.value as typeof color)}><option value="random">Random</option><option value="white">White</option><option value="black">Black</option></select></Field>
        <Field label="Minutes each" hint="0 for no clock"><input type="number" min={0} max={60} value={minutes} onChange={e => setMinutes(e.target.value)} /></Field>
        <Field label="Seconds added a move"><input type="number" min={0} max={60} value={inc} onChange={e => setInc(e.target.value)} /></Field>
        <Position960 variant={variant} value={pos} onChange={setPos} />
        <label className="check"><input type="checkbox" checked={listed} onChange={e => setListed(e.target.checked)} /> List it in the lobby (otherwise only people with the link can join)</label>
        <label className="check"><input type="checkbox" checked={isRated} disabled={!key || stake > 0} onChange={e => setRated(e.target.checked)} /> Rated (changes both players’ ratings{key ? '' : '; needs a reward key from the Rewards page'})</label>
        <Field label="Opponents" hint="Rated games only: refuse players whose rating is too far from yours.">
          <select value={gap} disabled={!key || !isRated} onChange={e => setGap(Number(e.target.value))}><option value={0}>Any rating</option>
            {[100, 200, 300, 500].map(n => <option key={n} value={n}>Within {n} of me</option>)}</select></Field>
        <Field label="Stake" hint={key ? 'The pot is twice this. Each player puts in their expected share by rating: the favourite risks more and wins less. The winner takes the pot, a draw splits it, an aborted game returns it. Makes the game rated; needs a clock.' : 'Create a reward key on the Rewards page to play for points.'}>
          <select value={stake} disabled={!key} onChange={e => setStake(Number(e.target.value))}><option value={0}>No points</option>
            {PLAY_STAKES.map(n => <option key={n} value={n}>{n} points</option>)}</select></Field>
      </div>
      {isRated && Number(minutes) === 0 && <p className="notice">A rated game needs a clock, so that a player who stops moving loses on time.</p>}
      <p className="actions"><button className="primary" disabled={busy} onClick={create}>Create game</button></p>
      <RatingTable />
    </>
  );
}

function fmt(ms: number) { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

function OnlineGame({ id }: { id: string }) {
  const [g, setG] = useState<OnlineView | null>(null);
  const [error, setError] = useState('');
  const [fetchedAt, setFetchedAt] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const [flip, setFlip] = useState(false);
  const [joinName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [has3d, on3d, set3d] = use3d();
  const { confirmMoves } = usePrefs();
  const seq = useRef(0);
  const mine = useCosmetics().equipped;
  const owned = useOwned();
  const [premove, setPremove] = useState<string | null>(null);
  const [unsent, setUnsent] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const monitor = useRef<MoveMonitor | null>(null);
  const load = async () => {
    const n = ++seq.current;
    try { const v = await api<OnlineView>(`/play/games/${id}`, { headers: auth(id) }); if (n === seq.current) { setG(v); setFetchedAt(Date.now()); setError(''); } }
    catch (x) { if (n === seq.current) setError((x as Error).message); }
  };
  useEffect(() => { load(); const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 1500); return () => clearInterval(t); }, [id]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);

  // Fair play: the page watches your thinking time and reports it with each move; while a rated game is on, the site's engines
  // are off in every tab of this browser (src/web/fairplay.ts).
  useEffect(() => { if (!g?.you) return; const m = new MoveMonitor(() => boardRef.current); monitor.current = m; return () => { m.dispose(); monitor.current = null; }; }, [g?.you]);
  useEffect(() => { if (g?.you && g.status === 'active' && g.turn === g.you) monitor.current?.turnStarted(); }, [g?.ply, g?.turn, g?.status, g?.you]);
  // Every online game you play, rated or not, switches the site's engines off in every tab of this browser until it ends.
  useEffect(() => { if (g?.you && g.status === 'active') return holdRatedLock(id); }, [g?.you, g?.status]);
  const sendMove = (uci: string, ply: number) => act('move', { uci, ply, ...(monitor.current ? { client: monitor.current.report() } : {}) });
  // A premove is played as soon as it is your turn, if it is legal then; otherwise it is dropped.
  useEffect(() => {
    if (!premove || !g || g.status !== 'active' || g.turn !== g.you) return;
    const m = premove; setPremove(null);
    if (g.legal.includes(m)) sendMove(m, g.ply);
  }, [premove, g?.turn, g?.ply, g?.status]);

  useEffect(() => { setUnsent(null); }, [g?.ply, g?.status]);

  // Every position of the game, worked out here from its moves; in fog of war there is none until the game ends.
  const positions = useRef<{ start: string; moves: string[]; fens: string[] } | null>(null);
  const known = g?.startFen && g.moves.every(m => m !== null) ? { start: g.startFen, moves: g.moves as string[] } : null;
  if (known && g) {
    const p = positions.current;
    if (!p || p.start !== known.start || p.moves.some((m, i) => m !== known.moves[i])) positions.current = { ...known, moves: [], fens: [known.start] };
    const at = positions.current!;
    while (at.moves.length < known.moves.length) {
      const m = known.moves[at.moves.length]!, next = play(g.variant, at.fens[at.fens.length - 1]!, m);
      if (!next) break;
      at.moves.push(m); at.fens.push(next);
    }
  }
  const fens = known ? positions.current!.fens : null;
  const { at, live, go } = useBrowse(g?.ply ?? 0);
  const checked = g?.fen ? checkSquare(g.variant, live ? g.fen : fens?.[at] ?? g.fen) : null;
  useMoveSounds(g?.ply ?? 0, g?.variant === 'fog' ? null : g?.fen ?? null, live && !!checked, g?.status === 'finished');
  const began = useRef<string | null>(null);
  useEffect(() => {
    if (g?.you && began.current === 'open' && g.status === 'active') playSound('start');
    began.current = g?.status ?? null;
    if (g?.status === 'finished' || g?.status === 'aborted') finishedGame(id);
  }, [g?.status]);
  const short = useRef(false);
  useEffect(() => {
    if (!g?.you || g.status !== 'active' || g.turn !== g.you || short.current) return;
    const left = g[g.you].ms;
    if (left !== null && left - (now - fetchedAt) < 20_000 && (g.clock?.initialMs ?? 0) > 60_000) { short.current = true; playSound('low'); }
  }, [now]);

  async function act(path: string, body: unknown) {
    setError('');
    try { const v = await api<OnlineView>(`/play/games/${id}/${path}`, { method: 'POST', body: JSON.stringify(body), headers: auth(id) }); seq.current++; setG(v); setFetchedAt(Date.now()); }
    catch (x) { setError((x as Error).message); load(); }
  }
  async function join() {
    const key = rewardKey();
    if (g?.rated && !key) { setError('This game is rated. Create a reward key on the Rewards page first.'); return; }
    try { const r = await api<{ token: string }>(`/play/games/${id}/join`, { method: 'POST', body: JSON.stringify({ ...(joinName ? { name: joinName } : {}), ...keyBody() }) }); localStorage.setItem(seatKey(id), r.token); load(); }
    catch (x) { setError((x as Error).message); }
  }
  if (!g) return error ? <div className="notice bad" role="alert"><p>{error}</p><a href="#/play">Back to Play</a></div> : <p className="muted" role="status">Loading the game…</p>;
  const v = variantOf(g.variant)!;
  const me = g.you;
  const orientation: Color = flip ? other(me ?? 'white') : me ?? 'white';
  const name = (c: Color) => (c === me ? 'You' : g[c].name ?? (g[c].joined ? 'Anonymous' : 'waiting…'));
  const Who = ({ c }: { c: Color }) => <b>{g[c].title && <span className="player-title">{g[c].title}</span>} {name(c)}{g[c].rating != null && <span className="muted"> (<Rating value={g[c].rating!} provisional={g[c].provisional} />{g[c].delta != null && <span className={g[c].delta! >= 0 ? 'up' : 'down'}> {g[c].delta! >= 0 ? '+' : ''}{Math.round(g[c].delta!)}</span>})</span>}</b>;
  const ms = (c: Color) => { const m = g[c].ms; if (m == null) return null; return g.status === 'active' && g.turn === c ? Math.max(0, m - (now - fetchedAt)) : m; };
  const Clock = ({ c }: { c: Color }) => { const m = ms(c); return m == null ? null : <span className={`clock${g.status === 'active' && g.turn === c ? ' running' : ''}${m < 20_000 ? ' low' : ''}`} role="timer" aria-label={`${c} clock`}>{fmt(m)}</span>; };
  const link = `${location.origin}${location.pathname}#/play/${id}`;
  const over = g.status === 'finished' || g.status === 'aborted';
  // Each side's pieces wear that player's own finish, so both players see each other's style. Your own side, if you sat down
  // without a reward key, wears what you have on.
  const looks = { ...mine, finish: null, finishWhite: g.white.look ?? (me === 'white' ? finishOf(mine, 'white') : null), finishBlack: g.black.look ?? (me === 'black' ? finishOf(mine, 'black') : null) };
  const canPremove = !!me && g.status === 'active' && g.turn !== me && owned.includes('feature-premove') && g.variant !== 'fog' && !!g.fen;
  const shownFen = unsent && g.fen && fens ? play(g.variant, g.fen, unsent) ?? g.fen : live ? g.fen : fens?.[at] ?? g.fen;
  const Side = ({ c }: { c: Color }) => <span className={`side-chip ${c}`}>{c === 'white' ? 'White' : 'Black'}{c === 'white' ? ' · moves first' : ''}</span>;
  return (
    <>
      <p><a href="#/play">← Play</a></p>
      <div className="play-layout">
        <div>
          <PlayerBar end={<Clock c={other(orientation)} />} taken={shownFen && <Taken variant={g.variant} fen={shownFen} side={other(orientation)} />}><Side c={other(orientation)} /><Who c={other(orientation)} /></PlayerBar>
          <div ref={boardRef}>
          {shownFen ? <AnyBoard three={on3d && g.variant !== 'crazyhouse'} fen={shownFen} orientation={orientation} looks={looks}
            legal={!live || unsent ? [] : canPremove ? premoveOptions(g.variant, g.fen!, me!) : g.legal}
            onMove={me ? uci => (canPremove ? setPremove(uci) : confirmMoves ? setUnsent(uci) : sendMove(uci, g.ply)) : undefined}
            lastMove={unsent ?? (live ? g.lastMove ?? (g.variant === 'fog' && me ? lastOwn(g.moves, me) : null) : at ? g.moves[at - 1] ?? null : null)}
            visible={live && !unsent ? g.visible : null} check={unsent ? null : checked} label={`${v.name} board`} />
            : <p className="notice">This is a fog-of-war game: only the two players can see the board until it ends.</p>}
          </div>
          <PlayerBar end={<Clock c={orientation} />} taken={shownFen && <Taken variant={g.variant} fen={shownFen} side={orientation} />}><Side c={orientation} /><Who c={orientation} /></PlayerBar>
          {unsent && <div className="confirm-move" role="group" aria-label="Confirm your move"><span>Play <b>{fens ? sanMoves(g.variant, g.fen!, [unsent])[0] : unsent}</b>?</span>
            <button className="primary" onClick={() => { const m = unsent; setUnsent(null); sendMove(m, g.ply); }}>Play it</button><button onClick={() => setUnsent(null)}>Choose again</button></div>}
          {fens && <Steps at={at} count={g.ply} go={go} />}
        </div>
        <aside>
          {me ? <p className={`side-banner ${me}`} role="note">You play <b>{me === 'white' ? 'White' : 'Black'}</b>. {me === 'white' ? 'White moves first: you start.' : 'White moves first: your opponent starts.'}</p>
            : <p className="side-banner" role="note">White moves first. White: <b>{g.white.name ?? 'Anonymous'}</b>; Black: <b>{g.black.name ?? (g.black.joined ? 'Anonymous' : 'waiting…')}</b>.</p>}
          <h2>{v.name}</h2>
          <p className="muted">{v.description}{g.clock ? ` ${g.clock.initialMs / 60_000} minutes each, plus ${g.clock.incrementMs / 1000} s a move.` : ' No clock.'}</p>
          {g.rated && <p className="stake">{stakeText(g)}</p>}
          {error && <p className="notice bad" role="alert">{error}</p>}
          <p role="status">{g.status === 'open' ? (me ? 'Waiting for someone to join. Send them the link below.' : 'This game is waiting for a second player.')
            : g.status === 'active' ? (me ? (g.turn === me ? 'Your move.' : 'Their move.') : `${g.turn} to move.`)
            : g.status === 'aborted' ? `Called off: ${g.reason}.` : <><b>{g.result}</b> {g.result === '1/2-1/2' ? `Draw: ${g.reason}.` : `${name(g.result === '1-0' ? 'white' : 'black')} won: ${g.reason}.`}</>}</p>
          {over && <div className="gameover">
            {g.moves.length > 1 && (g.variant === 'standard' || g.variant === 'chess960')
              ? <><a className="button primary lg" href={`#/review/${g.id}`}>Review this game</a><small>{g.you ? 'See your mistakes and the better moves, move by move.' : 'Every move classified and explained.'}</small></>
              : <small>{g.moves.length > 1 ? 'Game review covers ordinary chess and Chess960.' : 'Too short to review.'}</small>}</div>}
          {g.status === 'open' && !me && <p><button className="primary" onClick={join}>Join this game</button></p>}
          {premove && <p className="notice">Premove: <b>{premove}</b>, played when it is your turn. <button onClick={() => setPremove(null)}>Cancel</button></p>}
          {canPremove && !premove && <p className="muted">Premoves are on: make your next move now and it is played the moment it is your turn.</p>}
          {g.rated && me && g.status === 'active' && <p className="muted fairplay-note">Rated game: the site’s engines are off in this browser until it ends. Using an engine or another person’s help is cheating; games are analysed afterwards.</p>}
          {g.drawOffer && g.status === 'active' && me && (g.drawOffer === me ? <p className="muted">You offered a draw.</p>
            : <p className="notice">Your opponent offers a draw. <button onClick={() => act('draw', { action: 'accept' })}>Accept</button> <button onClick={() => act('draw', { action: 'decline' })}>Decline</button></p>)}
          <MoveList moves={fens ? sanMoves(g.variant, g.startFen!, g.moves) : g.moves} at={at} onPick={fens ? go : undefined} />
          <p className="actions">
            {me && g.status === 'open' && <button onClick={() => act('resign', {})}>Cancel the game</button>}
            {me && g.status === 'active' && <>
              <button onClick={() => { if (confirm(g.ply < 2 ? 'Call the game off?' : 'Resign this game?')) act('resign', {}); }}>{g.ply < 2 ? 'Abort' : 'Resign'}</button>
              {g.drawOffer !== me && <button onClick={() => act('draw', { action: 'offer' })}>Offer a draw</button>}</>}
            <button onClick={() => setFlip(f => !f)}>Flip board</button>
            {has3d && g.variant !== 'crazyhouse' && <label className="check"><input type="checkbox" checked={on3d} onChange={e => set3d(e.target.checked)} /> 3D board</label>}
            {g.status === 'finished' && fens && g.ply > 0 && <CopyPgn file={`ucrn-${g.id}.pgn`} text={() => gamePgn({ event: `${g.rated ? 'Rated' : 'Casual'} game`, site: `${location.origin}/#/play/${g.id}`, white: g.white.name ?? 'Anonymous', black: g.black.name ?? 'Anonymous', result: g.result!, reason: g.reason,
              variant: g.variant === 'standard' ? null : v.name, startFen: g.startFen!, san: sanMoves(g.variant, g.startFen!, g.moves) as string[], at: g.updatedAt })} />}
            {over && shownFen && (g.variant === 'standard' || g.variant === 'chess960') && <a className="button" href={`#/analyse?fen=${encodeURIComponent(shownFen)}`}>Analyse this position</a>}
            {over && <a className="button" href="#/play">New game</a>}
            {over && g.you && <ReportOpponent id={g.id} />}
          </p>
          {!over && <Field label="Link to this game" wide><input readOnly value={link} onFocus={e => e.target.select()} /></Field>}
          {!me && g.status !== 'open' && <p className="muted">You are watching.</p>}
        </aside>
      </div>
    </>
  );
}
/** The rated line under a game: the pot and each share, and once it ends what this player won or lost. */
function stakeText(g: OnlineView): string {
  const me = g.you, pot = g.white.stake + g.black.stake;
  const shares = g.status === 'open' ? ` Stake ${g.stake} points: the pot will be ${2 * g.stake}, split by expected score when someone joins.` : pot ? ` Pot ${pot}: White put in ${g.white.stake}, Black ${g.black.stake}.` : '';
  let mine = '';
  if (me && pot && g.status === 'finished') {
    const back = g.result === '1/2-1/2' ? (me === 'white' ? Math.ceil(pot / 2) : Math.floor(pot / 2)) : (g.result === '1-0') === (me === 'white') ? pot : 0;
    const net = back - g[me].stake;
    mine = net >= 0 ? ` You won ${net} points.` : ` You lost ${-net} points.`;
  } else if (me && pot && g.status === 'aborted') mine = ' Your share came back.';
  return `Rated.${shares}${mine}`;
}
const lastOwn = (moves: (string | null)[], me: Color) => { const own = moves.filter((m, i) => m && (i % 2 === 0) === (me === 'white')); return own[own.length - 1] ?? null; };

// ---------------------------------------------------------------- the page

type Tab = 'computer' | 'engines' | 'online';
function EnginesOffNotice() {
  const locked = useRatedLock();
  return locked ? <p className="notice" role="status">You are playing a <a href={`#/play/${locked}`}>rated game</a> in this browser, so the site’s engines are off until it ends.</p> : null;
}
/** Starts the game begun on the home page: the visitor has White and the move is made; the opponent is the first in the list. */
function FirstMove({ move, onStart }: { move: string; onStart: (s: LocalSetup | null) => void }) {
  const [list] = useOpponents();
  useEffect(() => {
    if (!list) return;
    const spec = list[0]!;
    history.replaceState(null, '', '#/play');
    onStart(legalMoves('standard', startFen('standard')).includes(move) ? { variant: 'standard', moves: [move], white: { kind: 'human' }, black: { kind: 'engine', spec, level: usualLevel(spec.kind, spec.levels) } } : null);
  }, [list]);
  return <p className="muted" role="status">Finding an opponent…</p>;
}

/** Carries on a kept game (#/play?resume=ID) against the opponent it was begun with. */
function Resume({ id, onStart, onLeave }: { id: string; onStart: (s: LocalSetup) => void; onLeave: () => void }) {
  const [list] = useOpponents();
  const [g] = useState(() => computerGames().find(x => x.id === id && !x.result));
  const spec = g && list?.find(x => x.id === g.opponent.id), whole = useMemo(() => !!g && !!positionsOf(g), [g]);
  useEffect(() => {
    if (!g || !spec || !whole) return;
    history.replaceState(null, '', '#/play');
    const engine: Seat = { kind: 'engine', spec, level: Math.min(g.opponent.level, spec.levels.length - 1) };
    onStart({ variant: g.variant, moves: g.moves, saved: g.id, white: g.you === 'white' ? { kind: 'human' } : engine, black: g.you === 'black' ? { kind: 'human' } : engine, n960: g.n960 ?? undefined });
  }, [spec]);
  const why = !g ? 'That game is not kept in this browser any more.' : !whole ? 'That game could not be read.' : list && !spec ? `${g.opponent.name} is not available here at the moment, so this game cannot go on. It stays in your list.` : null;
  return why ? <div className="notice" role="status"><p>{why}</p><button onClick={() => { history.replaceState(null, '', '#/play'); onLeave(); }}>Choose an opponent</button></div> : <p className="muted" role="status">Setting up your game…</p>;
}

export function Play({ id }: { id?: string }) {
  const [tab, setTab] = useState<Tab>(() => {
    if (askedOpponent()) return 'computer';
    const t = asked('tab') ?? sessionStorage.getItem('ucrn-play-tab');
    return t === 'engines' || t === 'online' ? t : 'computer';
  });
  const [game, setGame] = useState<LocalSetup | null>(null);
  const [first, setFirst] = useState(() => (id ? null : asked('first')));
  const [resume, setResume] = useState(() => (id ? null : asked('resume')));
  const [n, setN] = useState(0);
  // The same page is already open when a game is picked from its list.
  useEffect(() => { const f = () => { const r = asked('resume'); if (r) { setGame(null); setResume(r); } }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  // A game against the computer has the address of this page, so a link to Play has to leave it itself. Yours are kept.
  useEffect(() => { const f = (e: MouseEvent) => { if ((e.target as Element).closest?.('a[href="#/play"]')) setGame(null); }; addEventListener('click', f); return () => removeEventListener('click', f); }, []);
  const choose = (t: Tab) => { sessionStorage.setItem('ucrn-play-tab', t); setTab(t); };
  const start = (s: LocalSetup) => { setGame(s); setN(x => x + 1); };
  const tabs = useMemo(() => [['computer', 'Against the computer'], ['engines', 'Computer vs computer'], ['online', 'Online']] as const, []);
  if (id) return <><h1 className="sr-only">Online game</h1><OnlineGame key={id} id={id} /></>;
  if (first) return <><h1 className="sr-only">Play</h1><FirstMove move={first} onStart={s => { setFirst(null); if (s) start(s); }} /></>;
  if (resume) return <><h1 className="sr-only">Play</h1><Resume key={resume} id={resume} onStart={s => { setResume(null); start(s); }} onLeave={() => setResume(null)} /></>;
  const again = () => { if (game) start({ ...game, moves: undefined, saved: undefined, white: game.black, black: game.white }); };
  if (game) return <><h1 className="sr-only">Play</h1><LocalGame key={n} setup={game} onExit={() => setGame(null)} onRematch={again} /></>;
  return (
    <>
      <header className="page"><h1>Play</h1></header>
      <div className="tabs" role="tablist">{tabs.map(([t, label]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => choose(t)}>{label}</button>)}</div>
      <div role="tabpanel">
        {tab !== 'online' && <EnginesOffNotice />}
        {tab === 'computer' ? <VsComputer onStart={start} /> : tab === 'engines' ? <EngineVsEngine onStart={start} /> : <Online />}
      </div>
    </>
  );
}

/** After a game, a player can ask for the opponent's play to be looked at. It opens a review; it is not a verdict. */
function ReportOpponent({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState('');
  if (state === 'done') return <p className="notice" role="status">Thank you. The game will be analysed and a person will look at it. Reports are confidential.</p>;
  if (!open) return <button onClick={() => setOpen(true)}>Report for fair play</button>;
  return (
    <form className="form narrow" onSubmit={async e => {
      e.preventDefault(); setState('busy'); setError('');
      try { await api(`/play/games/${id}/report`, { method: 'POST', body: JSON.stringify({ reason }), headers: auth(id) }); setState('done'); }
      catch (x) { setError((x as Error).message); setState('idle'); }
    }}>
      <Field label="What seemed wrong?" hint="For example: perfect moves at a steady pace, or long absences before strong moves." wide>
        <textarea required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></Field>
      {error && <p className="notice bad" role="alert">{error}</p>}
      <p className="actions"><button className="primary" disabled={state === 'busy'}>Send report</button> <button type="button" onClick={() => setOpen(false)}>Cancel</button></p>
    </form>
  );
}
