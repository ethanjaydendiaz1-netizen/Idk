// ucrn-mini: a small alpha-beta searcher over its own board (board.ts), with a pluggable evaluation (see model.ts).
// It exists so that UCRN can train an evaluation and measure the result in real games on CPU-only hardware.
// It is deliberately simple and deterministic under a node limit: the same position, history and limit give the same move.
import { Chess } from 'chessops/chess';
import type { NormalMove, Square } from 'chessops/types';
import { makeUci, squareFile, squareRank } from 'chessops/util';
import { Board, castleZ, epZ, toNormal, TURN_Z, ZA, ZB, type Move } from './board.ts';
import { featureIndex, type Evaluator } from './model.ts';

export const MATE = 30_000;
export const MATE_BOUND = MATE - 1000;
const MAX_PLY = 96;

// Zobrist keys: one table, in board.ts, shared by the incremental hash and positionHash.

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
  for (let k = 0; k < n; k++) { const i = hashFeats[k]!; h1 ^= ZA[i]!; h2 ^= ZB[i]!; }
  if (pos.turn === 'black') { h1 ^= ZA[TURN_Z]!; h2 ^= ZB[TURN_Z]!; }
  for (const sq of pos.castles.castlingRights) { h1 ^= ZA[castleZ(sq)]!; h2 ^= ZB[castleZ(sq)]!; }
  if (pos.epSquare !== undefined) { h1 ^= ZA[epZ(pos.epSquare)]!; h2 ^= ZB[epZ(pos.epSquare)]!; }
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

interface TTEntry { depth: number; score: number; flag: 0 | 1 | 2; move: Move }
const EXACT = 0, LOWER = 1, UPPER = 2;

export interface SearchLimits { nodes?: number; depth?: number; movetimeMs?: number }
export interface SearchInfo { depth: number; score: number; nodes: number; ms: number; pv: string[] }
export interface SearchResult { best: string | null; score: number; depth: number; nodes: number; pv: string[] }

class Abort extends Error {}

const VALUES = [100, 320, 330, 500, 900, 0];
const PLIES = 128; // move buffers; quiescence in check can run past MAX_PLY
const PER_PLY = 256;

/**
 * Alpha-beta over the engine's own mutable board (board.ts): moves are made and taken back in place, and the hash is kept up
 * to date incrementally. The board generates moves in chessops' order and the ordering below is the same stable sort as
 * before, so the search visits the same nodes and returns the same results as the chessops version did.
 */
export class Searcher {
  nodes = 0;
  private tt = new Map<number, TTEntry>();
  private killers = new Int32Array((PLIES + 1) * 2).fill(-1);
  private history = new Int32Array(64 * 64);
  private path: number[] = []; // hashes of the game so far and the current search line, for repetitions
  private feats = new Int32Array(32);
  private buf = new Int32Array(PLIES * PER_PLY);
  private score = new Float64Array(PLIES * PER_PLY);
  private limitNodes = Infinity;
  private deadline = Infinity;
  /** Depth 1 always finishes, so every search reports a score and a move however small its limit. */
  private firstIteration = false;
  private stopFlag = false;
  private b!: Board;

  constructor(private evaluate: Evaluator, private ttMax = 1 << 20) {}

  stop() { this.stopFlag = true; }
  clear() { this.tt.clear(); this.history.fill(0); this.killers.fill(-1); }

  /** White-point-of-view evaluation of a quiet position, turned to the side to move. */
  private static(): number {
    const n = this.b.features(this.feats);
    const white = this.b.turn === 0;
    const s = this.evaluate(this.feats, n, white);
    // Bound the evaluation well inside mate scores, so a strange model can never look like a mate.
    const c = s > 20_000 ? 20_000 : s < -20_000 ? -20_000 : s;
    return white ? c : -c;
  }

  /** Generates and orders the moves at `ply` into that ply's buffer; returns how many. */
  private ordered(ply: number, capturesOnly: boolean, ttMove: Move, inCheck?: boolean): number {
    const b = this.b, buf = this.buf, sc = this.score, at = ply * PER_PLY;
    const n = b.generate(buf, at, capturesOnly, inCheck) - at;
    const k0 = this.killers[ply * 2]!, k1 = this.killers[ply * 2 + 1]!;
    for (let i = 0; i < n; i++) {
      const m = buf[at + i]!, from = m & 63, to = (m >> 6) & 63, promo = m >> 12;
      let s: number;
      if (m === ttMove) s = 1e9;
      else if (b.enemyAt(to) || promo) {
        const victim = b.enemyAt(to) ? VALUES[b.roleAt(to)]! : 0;
        s = 1e7 + victim * 10 - VALUES[b.roleAt(from)]! / 10 + (promo ? VALUES[promo]! : 0);
      } else if (k0 >= 0 && (k0 & 4095) === (m & 4095)) s = 9e6;
      else if (k1 >= 0 && (k1 & 4095) === (m & 4095)) s = 8e6;
      else s = this.history[from * 64 + to]!;
      sc[at + i] = s;
    }
    // Stable insertion sort, highest first: equal scores keep generation order, as Array.prototype.sort did.
    for (let i = 1; i < n; i++) {
      const m = buf[at + i]!, s = sc[at + i]!;
      let j = i - 1;
      while (j >= 0 && sc[at + j]! < s) { buf[at + j + 1] = buf[at + j]!; sc[at + j + 1] = sc[at + j]!; j--; }
      buf[at + j + 1] = m; sc[at + j + 1] = s;
    }
    return n;
  }

  private tick() {
    ++this.nodes;
    if (this.firstIteration) return;
    if (this.nodes >= this.limitNodes || this.stopFlag) throw new Abort();
    if ((this.nodes & 1023) === 0 && Date.now() >= this.deadline) throw new Abort();
  }

  private quiesce(alpha: number, beta: number, ply: number): number {
    this.tick();
    const b = this.b;
    const inCheck = b.inCheck();
    if (!inCheck) {
      const stand = this.static();
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;
      if (ply >= MAX_PLY) return stand;
    }
    if (ply >= PLIES - 1) return this.static();
    const n = this.ordered(ply, !inCheck, -1, inCheck);
    if (inCheck && !n) return -MATE + ply;
    const at = ply * PER_PLY;
    for (let i = 0; i < n; i++) {
      b.make(this.buf[at + i]!);
      const s = -this.quiesce(-beta, -alpha, ply + 1);
      b.unmake();
      if (s >= beta) return s;
      if (s > alpha) alpha = s;
    }
    return alpha;
  }

  private search(depth: number, alpha: number, beta: number, ply: number, pv: Move[], allowNull: boolean): number {
    pv.length = 0;
    const b = this.b;
    const hash = b.hash;
    if (ply > 0) {
      if (b.halfmoves >= 100) return 0;
      // Any earlier occurrence since the last irreversible move counts as a draw inside the search.
      for (let i = this.path.length - 2, n = 0; i >= 0 && n < b.halfmoves; i -= 2, n += 2) if (this.path[i] === hash) return 0;
    }
    const inCheck = b.inCheck();
    if (inCheck) depth++;
    if (depth <= 0) return this.quiesce(alpha, beta, ply);
    this.tick();
    if (ply >= MAX_PLY) return this.static();

    const entry = this.tt.get(hash);
    if (entry && ply > 0 && entry.depth >= depth) {
      const s = entry.score;
      if (entry.flag === EXACT || (entry.flag === LOWER && s >= beta) || (entry.flag === UPPER && s <= alpha)) return s;
    }

    // Null move: if passing still holds beta, this line is good enough. Not in check, not in pawn-only endings (zugzwang).
    if (allowNull && !inCheck && depth >= 3 && ply > 0 && beta < MATE_BOUND) {
      if (b.hasPieces() && this.static() >= beta) {
        b.makeNull();
        this.path.push(hash);
        let s: number;
        try { s = -this.search(depth - 3, -beta, -beta + 1, ply + 1, [], false); }
        finally { this.path.pop(); b.unmakeNull(); }
        if (s >= beta) return s >= MATE_BOUND ? beta : s;
      }
    }

    const n = this.ordered(ply, false, entry ? entry.move : -1, inCheck);
    if (!n) return inCheck ? -MATE + ply : 0;
    const at = ply * PER_PLY;

    const alpha0 = alpha;
    let best = -Infinity, bestMove: Move = -1;
    const childPv: Move[] = [];
    this.path.push(hash);
    try {
      for (let i = 0; i < n; i++) {
        const m = this.buf[at + i]!;
        const quiet = !b.enemyAt((m >> 6) & 63) && !(m >> 12);
        b.make(m);
        let s: number;
        try {
          if (i === 0) s = -this.search(depth - 1, -beta, -alpha, ply + 1, childPv, true);
          else {
            // Late quiet moves get a shallower null-window look first; a surprise is searched again in full.
            const r = quiet && !inCheck && depth >= 3 && i >= 4 ? 1 : 0;
            s = -this.search(depth - 1 - r, -alpha - 1, -alpha, ply + 1, childPv, true);
            if (s > alpha && (r || s < beta)) s = -this.search(depth - 1, -beta, -alpha, ply + 1, childPv, true);
          }
        } finally { b.unmake(); }
        if (s > best) {
          best = s; bestMove = m;
          if (s > alpha) {
            alpha = s;
            pv.length = 0; pv.push(m, ...childPv);
            if (s >= beta) {
              if (quiet) {
                const k = this.killers, o = ply * 2;
                if (!(k[o]! >= 0 && (k[o]! & 4095) === (m & 4095))) { k[o + 1] = k[o]!; k[o] = m; }
                this.history[(m & 63) * 64 + ((m >> 6) & 63)]! += depth * depth;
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
    this.b = Board.from(pos);
    if (!this.ordered(0, false, -1)) return result;
    result.best = moveUci(pos, toNormal(this.buf[0]!));
    for (let depth = 1; depth <= maxDepth; depth++) {
      const pv: Move[] = [];
      this.firstIteration = depth === 1;
      try {
        const score = this.search(depth, -Infinity, Infinity, 0, pv, false);
        // Turn the line into UCI, playing it out so castling is written correctly at each step.
        const line: string[] = [];
        const walk = pos.clone();
        for (const m of pv.map(toNormal)) { if (!walk.isLegal(m)) break; line.push(moveUci(walk, m)); walk.play(m); }
        if (!line.length) break;
        result = { best: line[0]!, score, depth, nodes: this.nodes, pv: line };
        onInfo?.({ depth, score, nodes: this.nodes, ms: Date.now() - started, pv: line });
        if (Math.abs(score) >= MATE_BOUND) break;
      } catch (e) {
        if (e instanceof Abort) break;
        throw e;
      } finally {
        this.firstIteration = false;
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
