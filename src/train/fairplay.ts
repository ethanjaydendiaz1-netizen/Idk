// The owner's fair-play analysis: every position of a rated game searched twice (deep and short) by a UCI engine on the owner's
// computer, turned into one report per player (src/shared/fairplay.ts sideReport). Standard chess only: other modes get a report
// of the page's signals with no analysed moves, because the engines here do not play them.
import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSquare, parseUci } from 'chessops/util';
import type { SearchLimit } from '../engine/limits.ts';
import type { UciEngine } from '../engine/uci-engine.ts';
import { FAIRPLAY, sideReport, type MoveSignal, type PlyEval, type SideReport } from '../shared/fairplay.ts';
import { summarise } from '../shared/uci.ts';

export interface PendingGame {
  id: string; variant: string; startFen: string; moves: string[]; times: (number | null)[]; signals: (MoveSignal | null)[];
  white: { account: string; rating: number | null }; black: { account: string; rating: number | null };
}

/** Score of a line for the side to move, in centipawns; a mate counts as far beyond the cap. */
function scoreOf(rawLines: string[], line = 1): number | null {
  const l = summarise(rawLines).find(x => x.multipv === line);
  if (!l?.score) return null;
  return l.score.type === 'cp' ? l.score.value : l.score.value > 0 ? 10 * FAIRPLAY.capCp : -10 * FAIRPLAY.capCp;
}

/** Every position of the game, from the start, with legal-move counts and how the game stood at the end. */
export function positions(startFen: string, moves: string[]) {
  const pos = Chess.fromSetup(parseFen(startFen).unwrap()).unwrap();
  const out: { fen: string; legal: number; mated: boolean }[] = [];
  const count = () => { let n = 0; for (const [, to] of pos.allDests()) n += to.size(); return n; };
  out.push({ fen: makeFen(pos.toSetup()), legal: count(), mated: pos.isCheckmate() });
  for (const m of moves) {
    const raw = parseUci(m);
    const mv = raw && 'from' in raw ? normalizeMove(pos, raw) : raw;
    if (!mv || !pos.isLegal(mv)) throw new Error(`illegal move ${m}`);
    pos.play(mv);
    out.push({ fen: makeFen(pos.toSetup()), legal: count(), mated: pos.isCheckmate() });
  }
  return out;
}

/**
 * The engine's view of every position of a standard game: a long search with two lines (how much better the best move is than the
 * next one says how easy it was to find) and a short one. Positions before a player's opening moves are not searched.
 */
export async function evaluateGame(engine: UciEngine, startFen: string, moves: string[], deep: SearchLimit, shallow: SearchLimit): Promise<PlyEval[]> {
  const ps = positions(startFen, moves), evals: PlyEval[] = [];
  const blank = (cp: number, legal: number): PlyEval => ({ best: null, cp, second: null, shallowBest: null, shallowCp: 0, legal });
  await engine.newGame();
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    if (p.legal === 0) { evals.push(blank(p.mated ? -FAIRPLAY.capCp : 0, 0)); continue; }
    if (i < FAIRPLAY.openingPlies) { evals.push(blank(0, p.legal)); continue; }
    const d = await engine.analyse({ fen: p.fen, limit: deep, ...(p.legal > 1 && engine.options.some(o => o.name === 'MultiPV') ? { multipv: 2 } : {}) }, { wallTimeoutMs: 120_000 });
    const s = await engine.analyse({ fen: p.fen, limit: shallow }, { wallTimeoutMs: 60_000 });
    if (d.completion !== 'complete' || s.completion !== 'complete') throw new Error(`search ${d.completion}/${s.completion} at ply ${i}`);
    const cp = scoreOf(d.rawLines);
    if (cp === null) throw new Error(`no score at ply ${i}`);
    // A very short search can end before its first depth reports a score; then only its move is compared.
    evals.push({ best: d.bestMove, cp, second: scoreOf(d.rawLines, 2), shallowBest: s.bestMove, shallowCp: scoreOf(s.rawLines) ?? cp, legal: p.legal });
  }
  return evals;
}

/** Castling written as the king taking its rook (e1h1), in the form engines answer with (e1g1). */
export function plainCastling(startFen: string, moves: string[]): string[] {
  const pos = Chess.fromSetup(parseFen(startFen).unwrap()).unwrap();
  return moves.map(m => {
    const raw = parseUci(m), mv = raw && 'from' in raw ? normalizeMove(pos, raw) : raw;
    if (!mv) return m;
    const castles = 'from' in mv && pos.board.king.has(mv.from) && pos.board[pos.turn].has(mv.to);
    pos.play(mv);
    return castles && 'from' in mv ? `${makeSquare(mv.from)}${mv.to > mv.from ? 'g' : 'c'}${makeSquare(mv.from)[1]}` : m;
  });
}

/** Analyses one game with an engine and returns both players' reports. */
export async function analyseGame(engine: UciEngine, g: PendingGame, deep: SearchLimit, shallow: SearchLimit): Promise<{ white: SideReport; black: SideReport; analysed: boolean }> {
  const firstSide = g.startFen.split(' ')[1] === 'b' ? 'black' : 'white';
  const signals = g.moves.map((_, i) => g.signals[i] ?? null), times = g.moves.map((_, i) => g.times[i] ?? null);
  const analysed = g.variant === 'standard';
  let evals: PlyEval[];
  if (analysed) {
    try { evals = await evaluateGame(engine, g.startFen, g.moves, deep, shallow); } catch (e) { throw new Error(`${g.id}: ${(e as Error).message}`); }
    // The report names the moves as they were stored, so a castling the engine writes differently is compared in one form.
    const plain = plainCastling(g.startFen, g.moves);
    evals = evals.map((e, i) => (i < g.moves.length && plain[i] !== g.moves[i] && e.best === plain[i] ? { ...e, best: g.moves[i]! } : e));
  } else evals = Array.from({ length: g.moves.length + 1 }, () => ({ best: null, cp: 0, second: null, shallowBest: null, shallowCp: 0, legal: 0 }));
  return { white: sideReport(g.moves, evals, times, signals, 'white', firstSide), black: sideReport(g.moves, evals, times, signals, 'black', firstSide), analysed };
}
