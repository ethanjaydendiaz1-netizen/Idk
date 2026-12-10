// ucrn-mini: a small alpha-beta searcher over chessops, with a pluggable evaluation (see model.ts).
// It exists so that UCRN can train an evaluation and measure the result in real games on CPU-only hardware.
// It is deliberately simple and deterministic under a node limit: the same position, history and limit give the same move.
import { Chess } from 'chessops/chess';
import type { NormalMove, Role, Square } from 'chessops/types';
import { makeUci, squareFile, squareRank } from 'chessops/util';
import { featureIndex, type Evaluator } from './model.ts';

export const MATE = 30_000;
const MATE_BOUND = MATE - 1000;
const VALUE: Record<Role, number> = { pawn: 100, knight: 320, bishop: 330, rook: 500, queen: 900, king: 0 };
const PROMOTIONS: Role[] = ['queen', 'knight', 'rook', 'bishop'];
const MAX_PLY = 96;

// Zobrist keys from a fixed seed, as two 32-bit halves combined into one safe integer.
const Z = (() => {
  let s = 0x9e3779b9;
  const r = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (t ^ (t >>> 14)) >>> 0; };
  const a = new Uint32Array(800), b = new Uint32Array(800);
  for (let i = 0; i < 800; i++) { a[i] = r(); b[i] = r(); }
  return { a, b };
})();
const TURN_Z = 768, CASTLE_Z = 769 /* +square */, EP_Z = 700 /* unused range below 768 is fine: ep uses 768+? */;
void EP_Z;

/**
 * Writes the feature index of every piece into `out`, in ascending square order (the order the chessops iterator gives), and
 * returns how many. Reads the bitboards' 32-bit halves directly: the generic iterator and `board.get` allocated objects at every
 * node, which was a fifth of the search's time. Same order, so evaluation sums are bit-for-bit the same.
 */
export function pieceFeatures(b: Chess['board'], out: Int32Array): number {
  let n = 0;
  for (let half = 0; half < 2; half++) {
    let bits = half ? b.occupied.hi : b.occupied.lo;
    const base = half * 32;
    const pawn = half ? b.pawn.hi : b.pawn.lo, knight = half ? b.knight.hi : b.knight.lo, bishop = half ? b.bishop.hi : b.bishop.lo;
    const rook = half ? b.rook.hi : b.rook.lo, queen = half ? b.queen.hi : b.queen.lo, white = half ? b.white.hi : b.white.lo;
    while (bits !== 0) {
      const low = bits & -bits;
      const i = 31 - Math.clz32(low);
      const role = pawn & low ? 0 : knight & low ? 1 : bishop & low ? 2 : rook & low ? 3 : queen & low ? 4 : 5;
      out[n++] = featureIndex((white & low) !== 0, role, base + i);
      bits ^= low;
    }
  }
  return n;
}

const hashFeats = new Int32Array(32);

export function positionHash(pos: Chess): number {
  let h1 = 0, h2 = 0;
  const n = pieceFeatures(pos.board, hashFeats);
  for (let k = 0; k < n; k++) { const i = hashFeats[k]!; h1 ^= Z.a[i]!; h2 ^= Z.b[i]!; }
  if (pos.turn === 'black') { h1 ^= Z.a[TURN_Z]!; h2 ^= Z.b[TURN_Z]!; }
  for (const sq of pos.castles.castlingRights) { h1 ^= Z.a[CASTLE_Z + (sq & 7) + (sq >= 56 ? 8 : 0)]!; h2 ^= Z.b[CASTLE_Z + (sq & 7) + (sq >= 56 ? 8 : 0)]!; }
  if (pos.epSquare !== undefined) { h1 ^= Z.a[785 + (pos.epSquare & 7)]!; h2 ^= Z.b[785 + (pos.epSquare & 7)]!; }
  return (h1 >>> 0) * 2097152 + (h2 & 0x1fffff);
}

/** UCI text of a move, with castling written king-two-squares (e1g1), as every UCI engine and UCRN's game checker expect. */
export function moveUci(pos: Chess, m: NormalMove): string {
  const piece = pos.board.get(m.from);
  if (piece?.role === 'king' && pos.board[pos.turn].has(m.to)) {
    return makeUci({ from: m.from, to: squareRank(m.from) * 8 + (squareFile(m.to) > squareFile(m.from) ? 6 : 2) });
  }
  return makeUci(m);
}

interface TTEntry { depth: number; score: number; flag: 0 | 1 | 2; move: NormalMove | null }
const EXACT = 0, LOWER = 1, UPPER = 2;

export interface SearchLimits { nodes?: number; depth?: number; movetimeMs?: number }
export interface SearchInfo { depth: number; score: number; nodes: number; ms: number; pv: string[] }
export interface SearchResult { best: string | null; score: number; depth: number; nodes: number; pv: string[] }

class Abort extends Error {}

export class Searcher {
  nodes = 0;
  private tt = new Map<number, TTEntry>();
  private killers: (NormalMove | null)[][] = Array.from({ length: MAX_PLY + 1 }, () => [null, null]);
  private history = new Int32Array(64 * 64);
  private path: number[] = []; // hashes of the game so far and the current search line, for repetitions
  private feats = new Int32Array(32);
  private limitNodes = Infinity;
  private deadline = Infinity;
  private stopFlag = false;

  constructor(private evaluate: Evaluator, private ttMax = 1 << 20) {}

  stop() { this.stopFlag = true; }
  clear() { this.tt.clear(); this.history.fill(0); for (const k of this.killers) { k[0] = null; k[1] = null; } }

  /** White-point-of-view evaluation of a quiet position, turned to the side to move. */
  private static(pos: Chess): number {
    const n = pieceFeatures(pos.board, this.feats);
    const white = pos.turn === 'white';
    const s = this.evaluate(this.feats, n, white);
    // Bound the evaluation well inside mate scores, so a strange model can never look like a mate.
    const c = s > 20_000 ? 20_000 : s < -20_000 ? -20_000 : s;
    return white ? c : -c;
  }

  private moves(pos: Chess, capturesOnly: boolean): NormalMove[] {
    const out: NormalMove[] = [];
    const them = pos.board[pos.turn === 'white' ? 'black' : 'white'];
    for (const [from, dests] of pos.allDests()) {
      const role = pos.board.getRole(from)!;
      for (const to of dests) {
        const capture = them.has(to) || (role === 'pawn' && to === pos.epSquare);
        const promo = role === 'pawn' && (to >> 3 === 0 || to >> 3 === 7);
        if (capturesOnly && !capture && !promo) continue;
        if (promo) for (const p of capturesOnly ? ['queen' as Role] : PROMOTIONS) out.push({ from, to, promotion: p });
        else out.push({ from, to });
      }
    }
    return out;
  }

  private order(pos: Chess, moves: NormalMove[], ply: number, ttMove: NormalMove | null): NormalMove[] {
    const them = pos.board[pos.turn === 'white' ? 'black' : 'white'];
    const k = this.killers[ply]!;
    const scored = moves.map(m => {
      let s: number;
      if (ttMove && m.from === ttMove.from && m.to === ttMove.to && m.promotion === ttMove.promotion) s = 1e9;
      else if (them.has(m.to) || m.promotion) {
        const victim = them.has(m.to) ? VALUE[pos.board.getRole(m.to)!] : 0;
        s = 1e7 + victim * 10 - VALUE[pos.board.getRole(m.from)!] / 10 + (m.promotion ? VALUE[m.promotion] : 0);
      } else if (k[0] && k[0].from === m.from && k[0].to === m.to) s = 9e6;
      else if (k[1] && k[1].from === m.from && k[1].to === m.to) s = 8e6;
      else s = this.history[m.from * 64 + m.to]!;
      return { m, s };
    });
    scored.sort((a, b) => b.s - a.s);
    return scored.map(x => x.m);
  }

  private tick() {
    if (++this.nodes >= this.limitNodes || this.stopFlag) throw new Abort();
    if ((this.nodes & 1023) === 0 && Date.now() >= this.deadline) throw new Abort();
  }

  private quiesce(pos: Chess, alpha: number, beta: number, ply: number): number {
    this.tick();
    const inCheck = pos.isCheck();
    if (!inCheck) {
      const stand = this.static(pos);
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;
      if (ply >= MAX_PLY) return stand;
    }
    const moves = this.order(pos, this.moves(pos, !inCheck), ply, null);
    if (inCheck && !moves.length) return -MATE + ply;
    for (const m of moves) {
      const child = pos.clone(); child.play(m);
      const s = -this.quiesce(child, -beta, -alpha, ply + 1);
      if (s >= beta) return s;
      if (s > alpha) alpha = s;
    }
    return alpha;
  }

  private search(pos: Chess, depth: number, alpha: number, beta: number, ply: number, pv: NormalMove[], allowNull: boolean): number {
    pv.length = 0;
    const hash = positionHash(pos);
    if (ply > 0) {
      if (pos.halfmoves >= 100) return 0;
      // Any earlier occurrence since the last irreversible move counts as a draw inside the search.
      for (let i = this.path.length - 2, n = 0; i >= 0 && n < pos.halfmoves; i -= 2, n += 2) if (this.path[i] === hash) return 0;
    }
    const inCheck = pos.isCheck();
    if (inCheck) depth++;
    if (depth <= 0) return this.quiesce(pos, alpha, beta, ply);
    this.tick();
    if (ply >= MAX_PLY) return this.static(pos);

    const entry = this.tt.get(hash);
    if (entry && ply > 0 && entry.depth >= depth) {
      const s = entry.score;
      if (entry.flag === EXACT || (entry.flag === LOWER && s >= beta) || (entry.flag === UPPER && s <= alpha)) return s;
    }

    // Null move: if passing still holds beta, this line is good enough. Not in check, not in pawn-only endings (zugzwang).
    if (allowNull && !inCheck && depth >= 3 && ply > 0 && beta < MATE_BOUND) {
      const us = pos.board[pos.turn];
      if (us.diff(pos.board.pawn).diff(pos.board.king).nonEmpty() && this.static(pos) >= beta) {
        const child = pos.clone();
        child.turn = child.turn === 'white' ? 'black' : 'white';
        child.epSquare = undefined;
        this.path.push(hash);
        const s = -this.search(child, depth - 3, -beta, -beta + 1, ply + 1, [], false);
        this.path.pop();
        if (s >= beta) return s >= MATE_BOUND ? beta : s;
      }
    }

    const moves = this.order(pos, this.moves(pos, false), ply, entry?.move ?? null);
    if (!moves.length) return inCheck ? -MATE + ply : 0;

    const alpha0 = alpha;
    let best = -Infinity, bestMove: NormalMove | null = null;
    const childPv: NormalMove[] = [];
    this.path.push(hash);
    const them = pos.board[pos.turn === 'white' ? 'black' : 'white'];
    try {
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i]!;
        const child = pos.clone(); child.play(m);
        const quiet = !them.has(m.to) && !m.promotion;
        let s: number;
        if (i === 0) s = -this.search(child, depth - 1, -beta, -alpha, ply + 1, childPv, true);
        else {
          // Late quiet moves get a shallower null-window look first; a surprise is searched again in full.
          const r = quiet && !inCheck && depth >= 3 && i >= 4 ? 1 : 0;
          s = -this.search(child, depth - 1 - r, -alpha - 1, -alpha, ply + 1, childPv, true);
          if (s > alpha && (r || s < beta)) s = -this.search(child, depth - 1, -beta, -alpha, ply + 1, childPv, true);
        }
        if (s > best) {
          best = s; bestMove = m;
          if (s > alpha) {
            alpha = s;
            pv.length = 0; pv.push(m, ...childPv);
            if (s >= beta) {
              if (quiet) {
                const k = this.killers[ply]!;
                if (!(k[0] && k[0].from === m.from && k[0].to === m.to)) { k[1] = k[0]!; k[0] = m; }
                this.history[m.from * 64 + m.to]! += depth * depth;
              }
              break;
            }
          }
        }
      }
    } finally { this.path.pop(); }

    if (this.tt.size >= this.ttMax) this.tt.clear();
    this.tt.set(hash, { depth, score: best, flag: best >= beta ? LOWER : best <= alpha0 ? UPPER : EXACT, move: bestMove });
    return best;
  }

  /**
   * Iterative deepening from `pos`, whose history (earlier positions' hashes, oldest first) is `history`.
   * Returns the deepest completed iteration's move; if even depth 1 was cut short, the first legal move by ordering.
   */
  go(pos: Chess, history: number[], limits: SearchLimits, onInfo?: (i: SearchInfo) => void): SearchResult {
    this.nodes = 0;
    this.stopFlag = false;
    this.limitNodes = limits.nodes ?? Infinity;
    const started = Date.now();
    this.deadline = limits.movetimeMs ? started + limits.movetimeMs : Infinity;
    this.path = [...history];
    const maxDepth = Math.min(limits.depth ?? 64, 64);
    let result: SearchResult = { best: null, score: 0, depth: 0, nodes: 0, pv: [] };
    const root = this.moves(pos, false);
    if (!root.length) return result;
    result.best = moveUci(pos, this.order(pos, root, 0, null)[0]!);
    for (let depth = 1; depth <= maxDepth; depth++) {
      const pv: NormalMove[] = [];
      try {
        const score = this.search(pos, depth, -Infinity, Infinity, 0, pv, false);
        // Turn the line into UCI, playing it out so castling is written correctly at each step.
        const line: string[] = [];
        const walk = pos.clone();
        for (const m of pv) { if (!walk.isLegal(m)) break; line.push(moveUci(walk, m)); walk.play(m); }
        if (!line.length) break;
        result = { best: line[0]!, score, depth, nodes: this.nodes, pv: line };
        onInfo?.({ depth, score, nodes: this.nodes, ms: Date.now() - started, pv: line });
        if (Math.abs(score) >= MATE_BOUND) break;
      } catch (e) {
        if (e instanceof Abort) break;
        throw e;
      }
    }
    result.nodes = this.nodes;
    return result;
  }
}

/** UCI score text for a side-to-move score. */
export function uciScore(score: number): string {
  if (Math.abs(score) >= MATE_BOUND) {
    const plies = MATE - Math.abs(score);
    const moves = Math.ceil(plies / 2);
    return `mate ${score > 0 ? moves : -moves}`;
  }
  return `cp ${Math.round(score)}`;
}

export const squareIndex = (s: Square) => s;
