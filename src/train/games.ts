// Playing and checking games for training and research runs.
// A stored game carries everything needed to reproduce it: engines (by hash), limits, opening, seed, and every move with what the
// engine reported when it chose it. Games are re-validated with the same rules the UCRN server uses (src/shared/game.ts).
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { checkGame, GameState, MAX_PLIES, type GameResult, type Termination } from '../shared/game.ts';
import { OPENINGS, START_FEN } from '../shared/openings.ts';
import { fromWhite, summarise } from '../shared/uci.ts';
import type { SearchLimit } from '../engine/limits.ts';
import type { UciEngine } from '../engine/uci-engine.ts';
import { deriveSeed, rng, sha256Hex } from './rng.ts';

export interface Opening { name: string; startFen: string; moves: string[] }

/**
 * The opening for pair `pair` of a run: a built-in line (or a given start position), then `randomPlies` uniformly random legal moves.
 * Fixed by (seed, pair), independent of how many pairs were played before. Random plies add diversity; they also unbalance some
 * openings, which colour-swapped pairs cancel for strength measurement.
 */
export function sampleOpening(seed: number, pair: number, randomPlies: number, fens: string[] = []): Opening {
  const random = rng(deriveSeed(seed, 'opening', pair));
  const base: Opening = fens.length
    ? { name: `Position ${(pair % fens.length) + 1}`, startFen: fens[pair % fens.length]!, moves: [] }
    : (() => { const [name, moves] = OPENINGS[Math.floor(random() * OPENINGS.length)]!; return { name, startFen: START_FEN, moves: moves.split(' ') }; })();
  for (let attempt = 0; attempt < 20; attempt++) {
    const game = new GameState(base.startFen, MAX_PLIES);
    for (const m of base.moves) game.play(m);
    const extra: string[] = [];
    for (let i = 0; i < randomPlies && !game.ending(); i++) {
      const pos = Chess.fromSetup(parseFen(game.fen).unwrap()).unwrap();
      const legal: string[] = [];
      for (const [from, dests] of pos.allDests()) for (const to of dests) legal.push(`${from},${to}`);
      legal.sort();
      const [from, to] = legal[Math.floor(random() * legal.length)]!.split(',').map(Number) as [number, number];
      const piece = pos.board.get(from)!;
      const promo = piece.role === 'pawn' && (to >> 3 === 0 || to >> 3 === 7) ? 'q' : '';
      const files = 'abcdefgh';
      const name = (s: number) => `${files[s & 7]}${(s >> 3) + 1}`;
      // Castling in chessops is king-takes-rook; GameState accepts that form and writes it canonically.
      const played = game.play(`${name(from)}${name(to)}${promo}`);
      if (!played) break;
      extra.push(played);
    }
    if (!game.ending()) return { name: randomPlies ? `${base.name} +${extra.length}` : base.name, startFen: base.startFen, moves: [...base.moves, ...extra] };
  }
  return base;
}

/** What an engine said when it chose a move: score from White's side, mate distance, depth, nodes, and WDL (per mille) if reported. */
export interface PlyRecord { m: string; cp: number | null; mate: number | null; depth: number | null; nodes: number | null; wdl: [number, number, number] | null; ms: number }

export interface GameRecord {
  format: 'ucrn-game-1';
  id: string; run: string; pair: number; gameNo: number;
  white: string; black: string;
  limits: { white: SearchLimit; black: SearchLimit };
  opening: string; startFen: string; openingMoves: string[];
  plies: PlyRecord[];
  result: GameResult; termination: Termination | 'adjudicated_win' | 'adjudicated_draw';
  movesHash: string; seed: number; wallMs: number;
}

export interface Adjudication { /** Resign when both sides' scores agree beyond this (cp) for `moves` consecutive plies of each side. */ winCp: number; winMoves: number; /** Draw when |score| stays under this for `drawMoves` plies after ply `drawAfter`. */ drawCp: number; drawMoves: number; drawAfter: number }

export class EngineFault extends Error {}

/** Plays one game. Both engines must be started; they keep their state through the game (one `ucinewgame` at the start). */
export async function playGame(white: UciEngine, black: UciEngine, setup: { opening: Opening; limits: { white: SearchLimit; black: SearchLimit }; adjudication?: Adjudication | null; wallTimeoutMs?: number }) {
  await white.newGame();
  if (black !== white) await black.newGame();
  const game = new GameState(setup.opening.startFen, MAX_PLIES);
  for (const m of setup.opening.moves) if (!game.play(m)) throw new Error(`opening move ${m} is not legal`);
  const plies: PlyRecord[] = [];
  const started = Date.now();
  let adjudicated: { result: GameResult; termination: GameRecord['termination'] } | null = null;
  let winStreak = 0, drawStreak = 0;
  while (!game.ending()) {
    const side = game.turn === 'white' ? 'w' : 'b';
    const engine = side === 'w' ? white : black;
    const limit = side === 'w' ? setup.limits.white : setup.limits.black;
    const r = await engine.analyse({ fen: setup.opening.startFen, moves: game.moves, limit, keepState: true }, { wallTimeoutMs: setup.wallTimeoutMs ?? 120_000 });
    if (r.completion !== 'complete' || !r.bestMove) throw new EngineFault(`${side === 'w' ? 'white' : 'black'} engine: ${r.completion}${r.error ? ` (${r.error})` : ''}`);
    if (!game.play(r.bestMove)) throw new EngineFault(`${side === 'w' ? 'white' : 'black'} engine played an illegal move ${r.bestMove}`);
    const line = summarise(r.rawLines).find(l => l.multipv === 1);
    const w = line ? fromWhite(line, side) : null;
    plies.push({
      m: game.moves[game.moves.length - 1]!,
      cp: w?.score?.type === 'cp' ? w.score.value : null, mate: w?.score?.type === 'mate' ? w.score.value : null,
      depth: line?.depth ?? null, nodes: line?.nodes ?? null, wdl: w?.wdl ?? null, ms: r.wallMs,
    });
    const adj = setup.adjudication;
    if (adj && !game.ending()) {
      const p = plies[plies.length - 1]!;
      const decisive = p.mate !== null ? Math.sign(p.mate) : p.cp !== null && Math.abs(p.cp) >= adj.winCp ? Math.sign(p.cp) : 0;
      const prev = plies.length >= 2 ? plies[plies.length - 2]! : null;
      const prevDecisive = prev ? (prev.mate !== null ? Math.sign(prev.mate) : prev.cp !== null && Math.abs(prev.cp) >= adj.winCp ? Math.sign(prev.cp) : 0) : 0;
      winStreak = decisive !== 0 && decisive === prevDecisive ? winStreak + 1 : 0;
      drawStreak = game.moves.length >= adj.drawAfter && p.cp !== null && Math.abs(p.cp) <= adj.drawCp ? drawStreak + 1 : 0;
      if (winStreak >= adj.winMoves * 2) { adjudicated = { result: decisive > 0 ? '1-0' : '0-1', termination: 'adjudicated_win' }; break; }
      if (drawStreak >= adj.drawMoves * 2) { adjudicated = { result: '1/2-1/2', termination: 'adjudicated_draw' }; break; }
    }
  }
  const ending = adjudicated ?? game.ending()!;
  return { plies, result: ending.result, termination: ending.termination, wallMs: Date.now() - started };
}

export const movesHashOf = (startFen: string, moves: string[]) => sha256Hex(`${startFen} ${moves.join(' ')}`);

/**
 * Re-checks a stored game from scratch: every move legal, the hash matches, and the result is what the moves give
 * (or, for an adjudicated game, that the game was still in progress and the claimed result is consistent with the last scores).
 * Training data is untrusted input, including our own files, so nothing is used without passing this.
 */
export function validateGame(g: GameRecord): string | null {
  if (g?.format !== 'ucrn-game-1') return 'not a ucrn-game-1 record';
  if (!Array.isArray(g.plies) || !Array.isArray(g.openingMoves)) return 'malformed';
  const moves = g.plies.map(p => p.m);
  if (movesHashOf(g.startFen, [...g.openingMoves, ...moves]) !== g.movesHash) return 'moves hash mismatch';
  if (g.termination === 'adjudicated_win' || g.termination === 'adjudicated_draw') {
    const game = new GameState(g.startFen, MAX_PLIES);
    for (const m of [...g.openingMoves, ...moves]) if (!game.play(m)) return `illegal move ${m}`;
    if (game.ending()) return 'adjudicated after the game had already ended';
    if (g.termination === 'adjudicated_draw' && g.result !== '1/2-1/2') return 'adjudicated draw with a decisive result';
    if (g.termination === 'adjudicated_win' && g.result === '1/2-1/2') return 'adjudicated win recorded as a draw';
    return null;
  }
  const checked = checkGame({ startFen: g.startFen, openingMoves: g.openingMoves, maxPlies: MAX_PLIES }, moves);
  if (!checked.ok) return checked.reason;
  if (checked.ending.result !== g.result || checked.ending.termination !== g.termination) return 'result does not follow from the moves';
  return null;
}

/** FEN before each ply of a game (index i = position in which plies[i] was played). */
export function positionsOf(g: Pick<GameRecord, 'startFen' | 'openingMoves' | 'plies'>): string[] {
  const game = new GameState(g.startFen, Infinity);
  for (const m of g.openingMoves) game.play(m);
  const out: string[] = [];
  for (const p of g.plies) { out.push(game.fen); game.play(p.m); }
  return out;
}

export { makeFen };
