// Puzzles from the Lichess puzzle database (CC0): how the site stores them, what counts as solving one, and the solver's rating.
// `ucrn-train puzzles` makes the files in assets/puzzles; docs/PUZZLES.md says how they were chosen.
import { legalMoves, play } from './variants.ts';
import { positionFrom } from './uci.ts';
import { afterGame, NEW_PLAYER, type Rated } from './rating.ts';

export type ThemeGroup = 'Mates' | 'Tactics' | 'Ideas' | 'Phases';
/** A theme's place in this list is its letter in the files, so new ones go at the end. */
export const THEMES: { id: string; name: string; group: ThemeGroup; hint: string }[] = [
  { id: 'mateIn1', name: 'Mate in 1', group: 'Mates', hint: 'Checkmate in one move.' },
  { id: 'mateIn2', name: 'Mate in 2', group: 'Mates', hint: 'Checkmate in two moves.' },
  { id: 'mateIn3', name: 'Mate in 3', group: 'Mates', hint: 'Checkmate in three moves.' },
  { id: 'mateIn4', name: 'Mate in 4', group: 'Mates', hint: 'Checkmate in four moves.' },
  { id: 'backRankMate', name: 'Back-rank mate', group: 'Mates', hint: 'The king is shut in behind its own pawns.' },
  { id: 'smotheredMate', name: 'Smothered mate', group: 'Mates', hint: 'A knight mates a king boxed in by its own pieces.' },
  { id: 'fork', name: 'Fork', group: 'Tactics', hint: 'One piece attacks two things at once.' },
  { id: 'pin', name: 'Pin', group: 'Tactics', hint: 'A piece cannot move without exposing something better behind it.' },
  { id: 'skewer', name: 'Skewer', group: 'Tactics', hint: 'The better piece must move and leaves the one behind it.' },
  { id: 'discoveredAttack', name: 'Discovered attack', group: 'Tactics', hint: 'A piece steps aside and opens a line for another.' },
  { id: 'doubleCheck', name: 'Double check', group: 'Tactics', hint: 'Two pieces give check at once, so the king has to move.' },
  { id: 'hangingPiece', name: 'Hanging piece', group: 'Tactics', hint: 'Something is not defended well enough.' },
  { id: 'trappedPiece', name: 'Trapped piece', group: 'Tactics', hint: 'A piece has nowhere safe to go.' },
  { id: 'capturingDefender', name: 'Remove the defender', group: 'Tactics', hint: 'Take the piece that holds everything together.' },
  { id: 'deflection', name: 'Deflection', group: 'Tactics', hint: 'Drag a defender away from its job.' },
  { id: 'attraction', name: 'Attraction', group: 'Tactics', hint: 'Pull a piece to a square where it can be hit.' },
  { id: 'interference', name: 'Interference', group: 'Tactics', hint: 'Put something between two pieces that need each other.' },
  { id: 'xRayAttack', name: 'X-ray attack', group: 'Tactics', hint: 'A piece works through another one.' },
  { id: 'intermezzo', name: 'In-between move', group: 'Tactics', hint: 'Before the move everyone expects, there is a better one.' },
  { id: 'clearance', name: 'Clearance', group: 'Tactics', hint: 'Get your own piece out of the way, with a threat.' },
  { id: 'sacrifice', name: 'Sacrifice', group: 'Ideas', hint: 'Give something up to get more.' },
  { id: 'quietMove', name: 'Quiet move', group: 'Ideas', hint: 'No check and no capture, and still decisive.' },
  { id: 'defensiveMove', name: 'Defence', group: 'Ideas', hint: 'Find the move that holds.' },
  { id: 'zugzwang', name: 'Zugzwang', group: 'Ideas', hint: 'Your opponent would rather not move at all.' },
  { id: 'exposedKing', name: 'Exposed king', group: 'Ideas', hint: 'The king has little cover.' },
  { id: 'kingsideAttack', name: 'Kingside attack', group: 'Ideas', hint: 'Attack the king where it castled.' },
  { id: 'advancedPawn', name: 'Advanced pawn', group: 'Ideas', hint: 'A pawn is close to promoting.' },
  { id: 'promotion', name: 'Promotion', group: 'Ideas', hint: 'Get a pawn to the last rank.' },
  { id: 'opening', name: 'Opening', group: 'Phases', hint: 'From the first moves of a game.' },
  { id: 'middlegame', name: 'Middlegame', group: 'Phases', hint: 'With most of the pieces still on.' },
  { id: 'endgame', name: 'Endgame', group: 'Phases', hint: 'With few pieces left.' },
  { id: 'pawnEndgame', name: 'Pawn endgame', group: 'Phases', hint: 'Kings and pawns only.' },
  { id: 'rookEndgame', name: 'Rook endgame', group: 'Phases', hint: 'Rooks and pawns only.' },
];
const LETTERS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

export interface Puzzle {
  /** The id at Lichess: lichess.org/training/ID. */
  id: string;
  /** The position before the opponent's move that starts the puzzle. */
  fen: string;
  /** The opponent's move, then yours, then theirs…, ending with yours. */
  moves: string[];
  rating: number; deviation: number; themes: string[];
}

/** Puzzles are in one file for each 100 rating points, so a page loads only the ones near the solver. */
export const BAND = 100, LOWEST = 500, HIGHEST = 2700;
export const BANDS = Array.from({ length: (HIGHEST - LOWEST) / BAND + 1 }, (_, i) => LOWEST + i * BAND);
export const bandOf = (rating: number) => Math.min(HIGHEST, Math.max(LOWEST, Math.floor(rating / BAND) * BAND));

export const puzzleLine = (p: Puzzle) => [p.id, p.fen.split(' ').slice(0, 4).join(' '), p.moves.join(' '), p.rating, p.deviation, p.themes.map(t => LETTERS[THEMES.findIndex(x => x.id === t)]!).join('')].join('|');
export function parsePuzzle(line: string): Puzzle {
  const [id, fen, moves, rating, deviation, themes] = line.split('|');
  if (!id || !fen || !moves || !(Number(rating) > 0) || !(Number(deviation) > 0)) throw new Error(`not a puzzle: ${line.slice(0, 60)}`);
  return { id, fen: `${fen} 0 1`, moves: moves.split(' '), rating: Number(rating), deviation: Number(deviation), themes: [...(themes ?? '')].map(c => THEMES[LETTERS.indexOf(c)]?.id).filter(t => t !== undefined) };
}

/** Why a puzzle cannot be used, or null if its moves are legal, it ends on the solver's move, and a mate theme ends in mate. */
export function puzzleFault(p: Puzzle): string | null {
  if (p.moves.length < 2 || p.moves.length % 2) return 'length';
  let fen = p.fen;
  for (const m of p.moves) { const next = legalMoves('standard', fen).includes(m) ? play('standard', fen, m) : null; if (!next) return 'illegal move'; fen = next; }
  const mate = p.themes.find(t => t.startsWith('mateIn'));
  return mate && (!positionFrom(fen).isCheckmate() || p.moves.length !== 2 * Number(mate.slice(6))) ? 'not the mate it says' : null;
}

/** The position after the first `n` moves. */
export function puzzleAt(p: Puzzle, n: number): string {
  let fen = p.fen;
  for (const m of p.moves.slice(0, n)) fen = play('standard', fen, m)!;
  return fen;
}

/** Whether `uci` is right at this step (1, 3, 5…): the stored move, or any other move that mates at once. */
export function isRight(p: Puzzle, step: number, uci: string): 'yes' | 'mate' | 'no' {
  if (p.moves[step] === uci) return 'yes';
  const after = play('standard', puzzleAt(p, step), uci);
  return after && positionFrom(after).isCheckmate() ? 'mate' : 'no';
}

/** The solver's rating after one puzzle: a Glicko-2 game against the puzzle, won if it was solved without a mistake or a hint. */
export const afterPuzzle = (me: Rated, p: Puzzle, solved: boolean, now: number): Rated =>
  afterGame(me, { rating: p.rating, deviation: Math.max(45, p.deviation), volatility: NEW_PLAYER.volatility, at: null }, solved ? 1 : 0, now);

/** The puzzle everyone gets on one day (UTC): the same for every visitor, without asking the server. */
export function dailyIndex(day: string, count: number): number {
  const n = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
  // A step that shares no factor with the count visits every puzzle before one comes back.
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  let step = Math.floor(count * 0.618);
  while (gcd(step, count) !== 1) step++;
  return (n * step) % count;
}
/** The daily puzzle comes from this band: hard enough to think about, not so hard that most people fail. */
export const DAILY_BAND = 1400;
