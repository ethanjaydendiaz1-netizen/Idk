// Structural checks on a submitted analysis. They show the output is well formed and legal,
// NOT that an engine really computed it. CPU use is bounded: only the lines that are used are replayed.
import { makeFen } from 'chessops/fen';
import { parseBestmove, positionFrom, replay, summarise } from './uci.ts';

export interface AnalysisOutput { bestMove: string | null; completion: string; rawLines: string[] }

export function validateAnalysis(output: AnalysisOutput, job: { fen: string; multipv: number; move?: string }): string | null {
  if (output.completion !== 'complete') return `the search did not complete (${output.completion})`;
  const last = parseBestmove(output.rawLines.at(-1) ?? '');
  if (!last) return 'the output does not end with a bestmove line';
  if (last.bestMove !== output.bestMove) return 'the reported best move differs from the engine output';
  const pos = positionFrom(job.fen);
  const over = !pos.hasDests();
  if (over) return output.bestMove === null ? null : 'a move was reported in a position with no legal moves';
  if (output.bestMove === null) return 'no best move although legal moves exist';
  const fen = makeFen(pos.toSetup());
  if (!replay(fen, [output.bestMove]).complete) return `best move ${output.bestMove} is not legal`;
  // A search restricted to one move must answer with that move, in every line.
  if (job.move && (output.bestMove !== job.move || summarise(output.rawLines).some(l => l.pv[0] !== job.move))) return `the search was not restricted to ${job.move}`;
  const lines = summarise(output.rawLines);
  if (lines.length === 0) return 'no line with a score';
  if (lines.some(l => l.multipv < 1 || l.multipv > job.multipv)) return 'more lines than were requested';
  for (const l of lines) {
    if (l.pv.length === 0) return 'a scored line has no moves';
    if (!replay(fen, l.pv.slice(0, 40)).complete) return `line ${l.multipv} contains an illegal move`;
  }
  return null;
}

/** What two runs of a repeatable build must agree on. Timing fields are excluded. */
export const fingerprint = (o: AnalysisOutput) =>
  JSON.stringify([o.bestMove, summarise(o.rawLines).map(l => [l.multipv, l.score, l.bound, l.depth, l.nodes, l.pv])]);
