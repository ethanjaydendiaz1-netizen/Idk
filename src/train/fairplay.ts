// The owner's fair-play analysis: every position of a rated game searched twice (deep and short) by a UCI engine on the owner's
// computer, turned into one report per player (src/shared/fairplay.ts sideReport). Standard chess only: other modes get a report
// of the page's signals with no analysed moves, because the engines here do not play them.
import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parseUci } from 'chessops/util';
import type { SearchLimit } from '../engine/limits.ts';
import type { UciEngine } from '../engine/uci-engine.ts';
import { FAIRPLAY, sideReport, type MoveSignal, type PlyEval, type SideReport } from '../shared/fairplay.ts';
import { summarise } from '../shared/uci.ts';

export interface PendingGame {
  id: string; variant: string; startFen: string; moves: string[]; times: (number | null)[]; signals: (MoveSignal | null)[];
  white: { account: string; rating: number | null }; black: { account: string; rating: number | null };
}

/** Score for the side to move, in centipawns; a mate counts as far beyond the cap. */
function scoreOf(rawLines: string[]): number | null {
  const l = summarise(rawLines).find(x => x.multipv === 1);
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

/** Analyses one game with an engine and returns both players' reports. */
export async function analyseGame(engine: UciEngine, g: PendingGame, deep: SearchLimit, shallow: SearchLimit): Promise<{ white: SideReport; black: SideReport; analysed: boolean }> {
  const firstSide = g.startFen.split(' ')[1] === 'b' ? 'black' : 'white';
  const signals = g.moves.map((_, i) => g.signals[i] ?? null);
  const times = g.moves.map((_, i) => g.times[i] ?? null);
  if (g.variant !== 'standard') {
    const none: PlyEval[] = Array.from({ length: g.moves.length + 1 }, () => ({ best: null, cp: 0, shallowBest: null, shallowCp: 0, legal: 0 }));
    return { white: sideReport(g.moves, none, times, signals, 'white', firstSide), black: sideReport(g.moves, none, times, signals, 'black', firstSide), analysed: false };
  }
  const ps = positions(g.startFen, g.moves);
  await engine.newGame();
  const evals: PlyEval[] = [];
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    if (p.legal === 0) { evals.push({ best: null, cp: p.mated ? -FAIRPLAY.capCp : 0, shallowBest: null, shallowCp: 0, legal: 0 }); continue; }
    // Positions before a player's opening moves are not analysed, so they are not searched either (the next move's eval is needed).
    if (i < FAIRPLAY.openingPlies) { evals.push({ best: null, cp: 0, shallowBest: null, shallowCp: 0, legal: p.legal }); continue; }
    const d = await engine.analyse({ fen: p.fen, limit: deep }, { wallTimeoutMs: 120_000 });
    const s = await engine.analyse({ fen: p.fen, limit: shallow }, { wallTimeoutMs: 60_000 });
    if (d.completion !== 'complete' || s.completion !== 'complete') throw new Error(`search ${d.completion}/${s.completion} at ply ${i} of ${g.id}`);
    const cp = scoreOf(d.rawLines);
    // A very short search can end before its first depth reports a score; then only its move is compared.
    const scp = scoreOf(s.rawLines) ?? cp;
    if (cp === null) throw new Error(`no score at ply ${i} of ${g.id}`);
    evals.push({ best: d.bestMove, cp, shallowBest: s.bestMove, shallowCp: scp, legal: p.legal });
  }
  return { white: sideReport(g.moves, evals, times, signals, 'white', firstSide), black: sideReport(g.moves, evals, times, signals, 'black', firstSide), analysed: true };
}
