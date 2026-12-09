// Plays one game between two loaded engines.
import { GameState, type GameSetup } from '../shared/game.ts';
import type { SearchLimit } from './limits.ts';
import type { UciEngine } from './uci-engine.ts';

export type Played =
  | { completion: 'complete'; moves: string[] }
  | { completion: 'stopped' }
  | { completion: 'error'; error: string };

/** `engines` and `limits` are given as [White, Black]. */
export async function playGame(setup: GameSetup, engines: [UciEngine, UciEngine], limits: [SearchLimit, SearchLimit], o: { signal: AbortSignal; wallTimeoutMs: number; onMove?(fen: string, ply: number): void }): Promise<Played> {
  const game = new GameState(setup.startFen, setup.maxPlies);
  for (const m of setup.openingMoves) if (!game.play(m)) return { completion: 'error', error: 'the opening is not playable' };
  const opening = game.moves.length;
  // Each side starts the game with an empty memory and keeps it until the end.
  for (const engine of engines) await engine.newGame();
  while (!game.ending()) {
    if (o.signal.aborted) return { completion: 'stopped' };
    const side = game.turn === 'white' ? 0 : 1;
    const r = await engines[side].analyse({ fen: setup.startFen, moves: [...game.moves], limit: limits[side], keepState: true }, { signal: o.signal, wallTimeoutMs: o.wallTimeoutMs });
    if (r.completion === 'stopped') return { completion: 'stopped' };
    // A failed or illegal move is never turned into a win: the game is returned and played again.
    if (r.completion !== 'complete') return { completion: 'error', error: r.error ?? `search ended with ${r.completion}` };
    if (!r.bestMove || !game.play(r.bestMove)) return { completion: 'error', error: `the engine gave no legal move (${r.bestMove ?? 'none'})` };
    o.onMove?.(game.fen, game.moves.length);
  }
  return { completion: 'complete', moves: game.moves.slice(opening) };
}
