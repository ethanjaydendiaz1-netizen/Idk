// A small built-in opening set: common lines, written as moves from the start position.
// They are here to vary the games. No claim is made that each is exactly balanced; colour pairs cancel that out.
import { GameState, MAX_PLIES } from './game.ts';

export const OPENING_SET = 'ucrn-openings-1';
export const OPENINGS: [name: string, moves: string][] = [
  ['Italian Game', 'e2e4 e7e5 g1f3 b8c6 f1c4 f8c5'],
  ['Ruy Lopez', 'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6'],
  ['Scotch Game', 'e2e4 e7e5 g1f3 b8c6 d2d4 e5d4'],
  ['Petrov Defence', 'e2e4 e7e5 g1f3 g8f6 f3e5 d7d6'],
  ['Vienna Game', 'e2e4 e7e5 b1c3 g8f6 f2f4 d7d5'],
  ['Sicilian, Najdorf', 'e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6'],
  ['Sicilian, Taimanov', 'e2e4 c7c5 g1f3 e7e6 d2d4 c5d4 f3d4 b8c6'],
  ['Sicilian, Alapin', 'e2e4 c7c5 c2c3 g8f6 e4e5 f6d5'],
  ['French, Advance', 'e2e4 e7e6 d2d4 d7d5 e4e5 c7c5'],
  ['French, Winawer', 'e2e4 e7e6 d2d4 d7d5 b1c3 f8b4'],
  ['Caro-Kann, Classical', 'e2e4 c7c6 d2d4 d7d5 b1c3 d5e4 c3e4 c8f5'],
  ['Caro-Kann, Advance', 'e2e4 c7c6 d2d4 d7d5 e4e5 c8f5'],
  ['Scandinavian Defence', 'e2e4 d7d5 e4d5 d8d5 b1c3 d5a5'],
  ['Pirc Defence', 'e2e4 d7d6 d2d4 g8f6 b1c3 g7g6'],
  ["Queen's Gambit Declined", 'd2d4 d7d5 c2c4 e7e6 b1c3 g8f6'],
  ["Queen's Gambit Accepted", 'd2d4 d7d5 c2c4 d5c4 g1f3 g8f6'],
  ['Slav Defence', 'd2d4 d7d5 c2c4 c7c6 g1f3 g8f6'],
  ['Nimzo-Indian Defence', 'd2d4 g8f6 c2c4 e7e6 b1c3 f8b4'],
  ["Queen's Indian Defence", 'd2d4 g8f6 c2c4 e7e6 g1f3 b7b6'],
  ["King's Indian Defence", 'd2d4 g8f6 c2c4 g7g6 b1c3 f8g7 e2e4 d7d6'],
  ['Grunfeld Defence', 'd2d4 g8f6 c2c4 g7g6 b1c3 d7d5'],
  ['Benoni Defence', 'd2d4 g8f6 c2c4 c7c5 d4d5 e7e6'],
  ['Dutch Defence', 'd2d4 f7f5 g2g3 g8f6 f1g2 e7e6'],
  ['London System', 'd2d4 d7d5 g1f3 g8f6 c1f4 c7c5'],
  ['Catalan Opening', 'd2d4 g8f6 c2c4 e7e6 g2g3 d7d5'],
  ['English, Symmetrical', 'c2c4 c7c5 g1f3 g8f6 b1c3 b8c6'],
  ['English, Reversed Sicilian', 'c2c4 e7e5 b1c3 g8f6 g1f3 b8c6'],
  ['Reti Opening', 'g1f3 d7d5 c2c4 e7e6 g2g3 g8f6'],
];
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export interface Opening { name: string; startFen: string; moves: string[] }

/** The opening for each pair, in an order fixed by the seed. Positions given by the researcher replace the built-in set. */
export function openingOrder(positions: string[], seed: number): Opening[] {
  const list: Opening[] = positions.length
    ? positions.map((fen, i) => ({ name: `Position ${i + 1}`, startFen: fen, moves: [] }))
    : OPENINGS.map(([name, moves]) => ({ name, startFen: START_FEN, moves: moves.split(' ') }));
  let state = seed >>> 0;
  const random = () => { // mulberry32: small, seeded and the same everywhere
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [list[i], list[j]] = [list[j]!, list[i]!]; }
  return list;
}

/**
 * An opening followed by `plies` random legal moves, fixed by (seed, pair). Used to make every pair of a match a different game:
 * with deterministic engines (fixed nodes, one thread) a repeated opening is a repeated game, which the statistics count once, so
 * without this a match can never have more distinct pairs than it has openings. Pure, so the server and workers agree.
 * Random moves can unbalance a position; playing each opening with colours swapped cancels that for strength measurement.
 */
export function extendOpening(opening: Opening, seed: number, pair: number, plies: number): Opening {
  if (plies <= 0) return opening;
  let state = (seed ^ Math.imul(pair + 1, 0x9e3779b1)) >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let attempt = 0; attempt < 20; attempt++) {
    const game = new GameState(opening.startFen, MAX_PLIES);
    for (const m of opening.moves) game.play(m);
    const extra: string[] = [];
    for (let i = 0; i < plies && !game.ending(); i++) {
      const legal = game.legalMoves();
      const played = game.play(legal[Math.floor(random() * legal.length)]!);
      if (played) extra.push(played);
    }
    if (!game.ending()) return { name: `${opening.name} +${extra.length}`, startFen: opening.startFen, moves: [...opening.moves, ...extra] };
  }
  return opening;
}
