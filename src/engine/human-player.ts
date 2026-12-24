// Plays the way people of a given rating do: an engine scores every legal move twice, and the move is drawn from the chances a
// player with that rating would choose each (src/shared/human.ts).
import { HUMAN_SEARCH, humanMove, scoresByMove, type ScoredMove } from '../shared/human.ts';
import { legalMoves } from '../shared/variants.ts';
import type { UciEngine } from './uci-engine.ts';

export async function scoreMoves(engine: UciEngine, fen: string, legal: string[], signal?: AbortSignal): Promise<ScoredMove[]> {
  const search = async (limit: { type: 'nodes' | 'depth'; value: number }) => {
    const r = await engine.analyse({ fen, limit, multipv: legal.length }, { signal, wallTimeoutMs: 30_000 });
    if (r.completion !== 'complete') throw new Error(`the search did not finish (${r.completion})`);
    return scoresByMove(r.rawLines);
  };
  const deep = await search(HUMAN_SEARCH.deep), shallow = await search(HUMAN_SEARCH.shallow);
  const moves = legal.filter(m => deep.has(m) && shallow.has(m)).map(uci => ({ uci, deep: deep.get(uci)!, shallow: shallow.get(uci)! }));
  if (!moves.length) throw new Error('the engine scored no move');
  return moves;
}

/** One move for a player with this rating. `moves` are the moves of the game so far; the last two say what was just played. */
export async function playHuman(engine: UciEngine, rating: number, fen: string, moves: readonly string[], random: () => number, signal?: AbortSignal): Promise<string> {
  const legal = legalMoves('standard', fen);
  if (!legal.length) throw new Error('there is no legal move');
  if (legal.length === 1) return legal[0]!;
  return humanMove(rating, fen, await scoreMoves(engine, fen, legal, signal), random(), moves.at(-1), moves.at(-2));
}
