// Which move a person of a given rating plays. Every legal move is scored by a long and a short engine search and by what the eye
// sees (captures, checks, pieces left hanging, retreats…); a conditional logit fitted to real games turns that into a probability.
// The coefficients are in human-model.ts; docs/HUMAN_MODEL.md says how they were measured and what they do not capture.
import { Chess, normalizeMove } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { NormalMove, Role, Square } from 'chessops/types';
import { opposite, parseUci, squareFile, squareRank } from 'chessops/util';
import { winChance } from './fairplay-model.ts';
import { HUMAN } from './human-model.ts';
import { parseInfo } from './uci.ts';

/** One legal move with its score for the side to move, in centipawns, after a long and a short search of every move. */
export interface ScoredMove { uci: string; deep: number; shallow: number }

export const FEATURES = [
  'loss', 'root loss', 'short loss', 'short root loss', 'best', 'short best', 'loses the game', 'takes', 'takes back', 'check', 'castles', 'promotes',
  'knight', 'bishop', 'rook', 'queen', 'king', 'king, endgame', 'back', 'centre', 'left hanging', 'saves a piece', 'same piece again', 'near the last move', 'far',
  'pawn two squares', 'edge pawn', 'develops', 'less ahead', 'short less ahead', 'mates', 'undoes the last move', 'pawn, endgame',
  'loss in plain sight', 'takes for free',
] as const;

const MATE = 10_000;
const VALUE: Record<Role, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };
const ROLES = ['knight', 'bishop', 'rook', 'queen', 'king'] as const;
const centre = (s: Square) => Math.max(Math.abs(squareFile(s) - 3.5), Math.abs(squareRank(s) - 3.5));
const steps = (a: Square, b: Square) => Math.max(Math.abs(squareFile(a) - squareFile(b)), Math.abs(squareRank(a) - squareRank(b)));

/** What a piece worth `value` on `sq` stands to lose there, in pawns: all of it if nobody defends it, else the difference to the cheapest attacker. */
function atRisk(pos: Chess, sq: Square, value: number, gone?: Square): number {
  const them = opposite(pos.turn), occupied = gone === undefined ? pos.board.occupied : pos.board.occupied.without(gone).with(sq);
  let cheapest = Infinity;
  for (const a of pos.kingAttackers(sq, them, occupied)) cheapest = Math.min(cheapest, VALUE[pos.board.getRole(a)!] || 10);
  if (cheapest === Infinity) return 0;
  let defenders = pos.kingAttackers(sq, pos.turn, occupied);
  if (gone !== undefined) defenders = defenders.without(gone);
  return defenders.isEmpty() ? value : cheapest === 10 ? 0 : Math.max(0, value - cheapest);
}

/** How far ahead a score is once a game is as good as decided: winChance has nothing left to tell a queen up from a mate in two. */
const lead = (cp: number) => { const n = MATE - Math.abs(cp); return Math.sign(cp) * (n < 500 ? 4 + 2 / Math.max(1, n) : Math.asinh(Math.abs(cp) / 200)); };

/** One row of features for each move. `last` is the opponent's last move and `own` the player's one before, when there were any. */
export function humanFeatures(fen: string, moves: ScoredMove[], last?: string, own?: string): number[][] {
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap(), us = pos.turn;
  const deep = moves.map(m => winChance(m.deep)), shallow = moves.map(m => winChance(m.shallow));
  const bestDeep = Math.max(...deep), bestShallow = Math.max(...shallow);
  const leads = moves.map(m => lead(m.deep)), shortLeads = moves.map(m => lead(m.shallow)), bestLead = Math.max(...leads), bestShort = Math.max(...shortLeads);
  const lastTo = last ? (parseUci(last) as NormalMove | undefined)?.to : undefined, mine = own ? parseUci(own) as NormalMove | undefined : undefined, ownTo = mine?.to;
  const heavy = pos.board.queen.size() * 9 + pos.board.rook.size() * 5 + (pos.board.knight.size() + pos.board.bishop.size()) * 3, endgame = heavy <= 26 ? 1 : 0;
  return moves.map((m, i) => {
    const raw = parseUci(m.uci), mv = raw && 'from' in raw ? normalizeMove(pos, raw) as NormalMove : undefined;
    if (!mv || !pos.isLegal(mv)) throw new Error(`${m.uci} is not legal here`);
    const { from, to } = mv, role = pos.board.getRole(from)!, castles = role === 'king' && pos.board[us].has(to);
    const passant = role === 'pawn' && to === pos.epSquare, target = castles ? undefined : passant ? 'pawn' : pos.board.getRole(to);
    const taken = target ? VALUE[target] : 0, value = VALUE[role], up = us === 'white' ? 1 : -1, rise = (squareRank(to) - squareRank(from)) * up;
    const after = pos.clone(); after.play(mv);
    const loss = bestDeep - deep[i]!, short = bestShallow - shallow[i]!, home = us === 'white' ? 0 : 7;
    // What stands to be lost where the piece lands, less what it takes: below zero, it takes something for nothing.
    const net = castles || role === 'king' ? -taken : atRisk(pos, to, value, from) - taken;
    return [
      loss, Math.sqrt(loss), short, Math.sqrt(short), loss === 0 ? 1 : 0, short === 0 ? 1 : 0, m.deep < -2000 && bestDeep > 0.05 ? 1 : 0,
      Math.sqrt(taken), taken && to === lastTo ? 1 : 0, after.isCheck() ? 1 : 0, castles ? 1 : 0, mv.promotion ? (mv.promotion === 'queen' ? 1 : -1) : 0,
      ...ROLES.map(r => (role === r && !castles ? 1 : 0)), role === 'king' && !castles ? endgame : 0,
      !castles && rise < 0 ? 1 : 0, castles ? 0 : centre(from) - centre(to),
      Math.max(0, net) / 3, castles || role === 'king' ? 0 : atRisk(pos, from, value) / 3,
      from === ownTo ? 1 : 0, lastTo === undefined ? 0 : 1 / Math.max(1, steps(to, lastTo)), castles ? 0 : steps(from, to) / 7,
      role === 'pawn' && Math.abs(rise) === 2 ? 1 : 0, role === 'pawn' && (squareFile(from) === 0 || squareFile(from) === 7) ? 1 : 0,
      (role === 'knight' || role === 'bishop') && squareRank(from) === home ? 1 : 0,
      bestLead - leads[i]!, bestShort - shortLeads[i]!, after.isCheckmate() ? 1 : 0, from === ownTo && to === mine!.from ? 1 : 0, role === 'pawn' ? endgame : 0,
      Math.sqrt(Math.min(loss, short)), Math.sqrt(Math.max(0, -net)),
    ];
  });
}

/**
 * The latest score of every move in a search of all of them. Lines are matched by their first move, not by number: a search that
 * stops inside a depth repeats some moves under new numbers and leaves others under their old ones.
 */
export function scoresByMove(rawLines: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const raw of rawLines) {
    const l = parseInfo(raw);
    if (!l?.score || !l.pv[0]) continue;
    out.set(l.pv[0], l.score.type === 'cp' ? l.score.value : l.score.value > 0 ? MATE - l.score.value : -MATE - l.score.value);
  }
  return out;
}

/** The chance of each move from a player with this rating. */
export function humanChances(rating: number, fen: string, moves: ScoredMove[], last?: string, own?: string): number[] {
  const r = (Math.max(HUMAN.lowest, Math.min(HUMAN.highest, rating)) - HUMAN.centre) / HUMAN.scale;
  const u = humanFeatures(fen, moves, last, own).map(x => x.reduce((s, v, i) => s + v * (HUMAN.base[i]! + r * HUMAN.byRating[i]!), 0)), top = Math.max(...u);
  const e = u.map(v => Math.exp(v - top)), sum = e.reduce((a, b) => a + b, 0);
  return e.map(v => v / sum);
}

/** The searches the model was measured with: every legal move, scored after this many nodes and after this depth. */
export const HUMAN_SEARCH = { deep: { type: 'nodes', value: 30_000 }, shallow: { type: 'depth', value: 2 } } as const;

/** Draws one move by those chances. `random` is a number from 0 up to 1. */
export function humanMove(rating: number, fen: string, moves: ScoredMove[], random: number, last?: string, own?: string): string {
  const p = humanChances(rating, fen, moves, last, own);
  let left = random;
  for (let i = 0; i < p.length; i++) { left -= p[i]!; if (left < 0) return moves[i]!.uci; }
  return moves[p.indexOf(Math.max(...p))]!.uci;
}
