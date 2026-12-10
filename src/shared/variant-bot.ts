// A small bot that plays every variant of the Play page: alpha-beta search over chessops positions with a material evaluation and
// a few variant-specific terms. It is weak on purpose and by necessity (a few thousand nodes, no tuning): Stockfish plays the
// variants it supports (standard and Chess960) on the Play page; this bot covers the rest. In fog of war it searches only what its
// side can see, so it does not cheat.
import { makeFen, parseFen } from 'chessops/fen';
import type { Move, Role } from 'chessops/types';
import { makeUci, squareFile, squareRank } from 'chessops/util';
import { setupPosition, type Position } from 'chessops/variant';
import { fogMoves, fogPlay, fogView, legalMoves, sideToMove, variantOf, type VariantId } from './variants.ts';

export interface BotOptions { /** Search depth in plies (1–4). */ depth: number; /** Random centipawns added to each root move, so weak levels vary. */ noise: number; maxNodes: number; seed?: number }
export const BOT_LEVELS: { name: string; o: BotOptions }[] = [
  { name: 'Beginner', o: { depth: 1, noise: 250, maxNodes: 2_000 } },
  { name: 'Casual', o: { depth: 2, noise: 80, maxNodes: 8_000 } },
  { name: 'Club', o: { depth: 3, noise: 20, maxNodes: 30_000 } },
  { name: 'Sharp', o: { depth: 4, noise: 0, maxNodes: 80_000 } },
];

const VALUE: Record<Role, number> = { pawn: 100, knight: 300, bishop: 320, rook: 500, queen: 900, king: 0 };
const WIN = 100_000;

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function moves(pos: Position): Move[] {
  const out: Move[] = [];
  const ctx = pos.ctx();
  for (const [from, dests] of pos.allDests(ctx)) {
    const piece = pos.board.get(from)!;
    for (const to of dests) {
      if (piece.role === 'pawn' && (squareRank(to) === 0 || squareRank(to) === 7)) {
        out.push({ from, to, promotion: pos.rules === 'antichess' ? 'king' : 'queen' }, { from, to, promotion: 'knight' });
      } else out.push({ from, to });
    }
  }
  if (pos.pockets) {
    const side = pos.pockets[pos.turn];
    for (const role of ['queen', 'rook', 'bishop', 'knight', 'pawn'] as Role[]) if (side[role]) for (const to of pos.dropDests(ctx)) { const m = { role, to }; if (pos.isLegal(m, ctx)) out.push(m); }
  }
  // Captures first, biggest victim first: better pruning.
  const gain = (m: Move) => ('from' in m ? (pos.board.get(m.to) ? VALUE[pos.board.get(m.to)!.role] + 1000 : 0) + (m.promotion ? 800 : 0) : 0);
  return out.sort((a, b) => gain(b) - gain(a));
}

function evaluate(pos: Position): number {
  let score = 0;
  for (const sq of pos.board.occupied) {
    const p = pos.board.get(sq)!;
    let v = VALUE[p.role];
    // Pawns gain a little as they advance; pieces like the centre.
    if (p.role === 'pawn') v += (p.color === 'white' ? squareRank(sq) : 7 - squareRank(sq)) * 6;
    else if (p.role !== 'king') v += 12 - 3 * (Math.abs(3.5 - squareFile(sq)) + Math.abs(3.5 - squareRank(sq)));
    if (pos.rules === 'kingofthehill' && p.role === 'king') v += 90 - 30 * Math.max(Math.abs(3.5 - squareFile(sq)), Math.abs(3.5 - squareRank(sq)));
    if (pos.rules === 'racingkings' && p.role === 'king') v += squareRank(sq) * 120;
    score += p.color === 'white' ? v : -v;
  }
  if (pos.rules === 'antichess') score = -score;
  if (pos.pockets) for (const role of Object.keys(VALUE) as Role[]) score += (pos.pockets.white[role] - pos.pockets.black[role]) * VALUE[role] * 0.8;
  if (pos.remainingChecks) score += (pos.remainingChecks.black - pos.remainingChecks.white) * 260;
  return pos.turn === 'white' ? score : -score;
}

/** Best move for the side to move, in UCI as legalMoves() spells it, or null if there is none. */
export function botMove(id: VariantId, fen: string, o: BotOptions): { move: string; score: number; nodes: number } | null {
  if (id === 'fog') return fogBot(fen, o);
  const v = variantOf(id);
  const setup = parseFen(fen);
  if (!v?.rules || setup.isErr) return null;
  const root = setupPosition(v.rules, setup.value);
  if (root.isErr) return null;
  const legal = legalMoves(id, fen);
  if (!legal.length) return null;
  let nodes = 0;
  const search = (pos: Position, depth: number, alpha: number, beta: number, ply: number): number => {
    nodes++;
    const outcome = pos.outcome();
    if (outcome) return outcome.winner === undefined ? 0 : outcome.winner === pos.turn ? WIN - ply : -WIN + ply;
    if (depth === 0 || nodes >= o.maxNodes) return evaluate(pos);
    let best = -Infinity;
    for (const m of moves(pos)) {
      const next = pos.clone(); next.play(m);
      const s = -search(next, depth - 1, -beta, -alpha, ply + 1);
      if (s > best) best = s;
      if (s > alpha) alpha = s;
      if (alpha >= beta) break;
    }
    return best === -Infinity ? evaluate(pos) : best;
  };
  const random = rng(o.seed ?? Date.now());
  let bestMove = legal[0]!, bestScore = -Infinity;
  const rootMoves = moves(root.value);
  for (const m of rootMoves) {
    const next = root.value.clone(); next.play(m);
    const s = -search(next, Math.max(0, o.depth - 1), -Infinity, Infinity, 1) + (o.noise ? (random() * 2 - 1) * o.noise : 0);
    if (s > bestScore) { bestScore = s; bestMove = spell(id, root.value, m, legal); }
  }
  return { move: bestMove, score: Math.round(bestScore), nodes };
}

/** chessops writes castling as king-takes-rook; legalMoves() writes it king-to-square outside Chess960. */
function spell(id: VariantId, pos: Position, m: Move, legal: string[]): string {
  const uci = makeUci(m);
  if (legal.includes(uci)) return uci;
  if ('from' in m && pos.board.get(m.from)?.role === 'king') {
    const to = m.to > m.from ? m.from + 2 : m.from - 2;
    const alt = makeUci({ from: m.from, to });
    if (legal.includes(alt)) return alt;
  }
  return legal.find(l => l.startsWith(uci.slice(0, 4))) ?? legal[0]!;
}

/** Fog of war: searches the board as this side sees it; hidden enemy pieces simply are not there. */
function fogBot(fen: string, o: BotOptions): { move: string; score: number; nodes: number } | null {
  const me = sideToMove(fen);
  const seen = fogView(fen, me).fen;
  const legal = fogMoves(fen);
  if (!legal.length) return null;
  let nodes = 0;
  const material = (f: string) => {
    const s = parseFen(f).unwrap();
    let score = 0;
    for (const sq of s.board.occupied) { const p = s.board.get(sq)!; const v = p.role === 'king' ? WIN / 10 : VALUE[p.role]; score += p.color === me ? v : -v; }
    return score;
  };
  const search = (f: string, depth: number, maximise: boolean): number => {
    nodes++;
    if (depth === 0 || nodes >= o.maxNodes) return material(f);
    const ms = fogMoves(f);
    if (!ms.length) return material(f);
    let best = maximise ? -Infinity : Infinity;
    for (const m of ms) { const s = search(fogPlay(f, m)!, depth - 1, !maximise); best = maximise ? Math.max(best, s) : Math.min(best, s); }
    return best;
  };
  const random = rng(o.seed ?? Date.now());
  let bestMove = legal[0]!, bestScore = -Infinity;
  for (const m of fogMoves(seen)) {
    if (!legal.includes(m)) continue;
    const s = search(fogPlay(seen, m)!, Math.min(2, Math.max(0, o.depth - 1)), false) + (o.noise ? (random() * 2 - 1) * o.noise : 0);
    if (s > bestScore) { bestScore = s; bestMove = m; }
  }
  return { move: bestMove, score: Math.round(bestScore), nodes };
}

export const fenAfter = (fen: string) => makeFen(parseFen(fen).unwrap());
