// A mutable board for ucrn-mini's search: legal move generation, make and unmake, and an incrementally updated hash.
// It replaces chessops inside the search only (chessops still parses positions and checks the line the search returns),
// because cloning a chessops position and asking it for every piece's destinations was about half of the search's time.
//
// It must agree with chessops exactly, not just on the set of legal moves: the search sorts moves with a stable sort, so
// moves of equal score keep the order they were generated in. Moves therefore come out in chessops' order: pieces by
// ascending square, each piece's destinations by ascending square, promotions as queen, knight, rook, bishop. Castling is
// the king moving onto its own rook's square, as in chessops. `tests/mini-board.test.ts` checks perft counts, the move
// order and the hash against chessops.
import type { Chess } from 'chessops/chess';
import type { NormalMove, Role } from 'chessops/types';
import { featureIndex } from './model.ts';

/** A move as one integer: from | to << 6 | promotion << 12, where promotion is a role index (1 knight … 4 queen) or 0. */
export type Move = number;
export const moveFrom = (m: Move) => m & 63;
export const moveTo = (m: Move) => (m >> 6) & 63;
export const movePromotion = (m: Move) => m >> 12;
const ROLE_NAMES: Role[] = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
export const toNormal = (m: Move): NormalMove => {
  const p = m >> 12;
  return p ? { from: m & 63, to: (m >> 6) & 63, promotion: ROLE_NAMES[p]! } : { from: m & 63, to: (m >> 6) & 63 };
};

// Pieces: 0 is empty, otherwise (colour << 3) | (role + 1), colour 0 white and 1 black, role 0 pawn … 5 king.
export const PAWN = 0, KNIGHT = 1, BISHOP = 2, ROOK = 3, QUEEN = 4, KING = 5;
const roleOf = (p: number) => (p & 7) - 1;
const colourOf = (p: number) => p >> 3;
const PROMOTIONS = [QUEEN, KNIGHT, ROOK, BISHOP];

// Zobrist keys from a fixed seed, as two 32-bit halves combined into one safe integer (see `hash`); positionHash in search.ts uses them too.
export const ZA = new Uint32Array(800), ZB = new Uint32Array(800);
{
  let s = 0x9e3779b9;
  const r = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (t ^ (t >>> 14)) >>> 0; };
  for (let i = 0; i < 800; i++) { ZA[i] = r(); ZB[i] = r(); }
}
export const TURN_Z = 768;
export const castleZ = (rookSquare: number) => 769 + (rookSquare & 7) + (rookSquare >= 56 ? 8 : 0);
export const epZ = (square: number) => 785 + (square & 7);

// Attack tables.
const KNIGHT_TO: number[][] = [], KING_TO: number[][] = [];
/** RAYS[d][sq]: squares from sq outward in direction d; 0–3 are rook directions, 4–7 bishop directions. */
const RAYS: number[][][] = [];
{
  const steps = [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]];
  for (let d = 0; d < 8; d++) RAYS.push([]);
  for (let sq = 0; sq < 64; sq++) {
    const f = sq & 7, r = sq >> 3;
    const jumps = (list: number[][]) => list.map(([df, dr]) => [f + df!, r + dr!]).filter(([a, b]) => a! >= 0 && a! < 8 && b! >= 0 && b! < 8).map(([a, b]) => b! * 8 + a!);
    KNIGHT_TO.push(jumps([[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]));
    KING_TO.push(jumps([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]));
    for (let d = 0; d < 8; d++) {
      const ray: number[] = [];
      for (let a = f + steps[d]![0]!, b = r + steps[d]![1]!; a >= 0 && a < 8 && b >= 0 && b < 8; a += steps[d]![0]!, b += steps[d]![1]!) ray.push(b * 8 + a);
      RAYS[d]!.push(ray);
    }
  }
}

const UNDO = 512; // deepest line of made moves
const SAVE = 10; // values saved per made move

export class Board {
  readonly sq = new Uint8Array(64);
  turn = 0;
  ep = -1;
  halfmoves = 0;
  /** Castling rook squares: white a-side, white h-side, black a-side, black h-side; -1 when the right is gone. */
  readonly rook = new Int8Array([-1, -1, -1, -1]);
  /** Squares that must be empty to castle on each side (chessops' castles.path). */
  private readonly path: number[][] = [[], [], [], []];
  readonly king = new Int8Array(2);
  h1 = 0;
  h2 = 0;
  private readonly undo = new Int32Array(UNDO * SAVE);
  /** Per made move: up to two more squares to put back (en passant victim, castling squares), packed; -1 for none. */
  private readonly extra = new Int32Array(UNDO);
  private top = 0;
  private readonly tmp = new Int32Array(32);
  /** pinMark[s] === pinStamp marks our piece on s as pinned to our king (or every piece, when in check); see `generate`. */
  private readonly pinMark = new Int32Array(64);
  private pinStamp = 0;

  static from(pos: Chess): Board {
    const b = new Board();
    for (let s = 0; s < 64; s++) {
      const p = pos.board.get(s);
      if (p) b.sq[s] = ((p.color === 'white' ? 0 : 1) << 3) | (ROLE_NAMES.indexOf(p.role) + 1);
    }
    b.turn = pos.turn === 'white' ? 0 : 1;
    b.ep = pos.epSquare ?? -1;
    b.halfmoves = pos.halfmoves;
    const sides = [['white', 'a'], ['white', 'h'], ['black', 'a'], ['black', 'h']] as const;
    sides.forEach(([c, side], i) => {
      const r = pos.castles.rook[c][side];
      b.rook[i] = r === undefined ? -1 : r;
      b.path[i] = [...pos.castles.path[c][side]];
    });
    for (let s = 0; s < 64; s++) if (b.sq[s] && roleOf(b.sq[s]!) === KING) b.king[colourOf(b.sq[s]!)] = s;
    b.rehash();
    return b;
  }

  /** The hash from scratch; make and unmake keep it up to date incrementally. Same value as positionHash. */
  rehash() {
    let h1 = 0, h2 = 0;
    for (let s = 0; s < 64; s++) {
      const p = this.sq[s]!;
      if (p) { const i = featureIndex(colourOf(p) === 0, roleOf(p), s); h1 ^= ZA[i]!; h2 ^= ZB[i]!; }
    }
    if (this.turn) { h1 ^= ZA[TURN_Z]!; h2 ^= ZB[TURN_Z]!; }
    for (let i = 0; i < 4; i++) if (this.rook[i]! >= 0) { h1 ^= ZA[castleZ(this.rook[i]!)]!; h2 ^= ZB[castleZ(this.rook[i]!)]!; }
    if (this.ep >= 0) { h1 ^= ZA[epZ(this.ep)]!; h2 ^= ZB[epZ(this.ep)]!; }
    this.h1 = h1; this.h2 = h2;
  }

  get hash(): number { return (this.h1 >>> 0) * 2097152 + (this.h2 & 0x1fffff); }

  /** Writes every piece's feature index in ascending square order, as pieceFeatures does, and returns how many. */
  features(out: Int32Array): number {
    let n = 0;
    for (let s = 0; s < 64; s++) {
      const p = this.sq[s]!;
      if (p) out[n++] = featureIndex(colourOf(p) === 0, roleOf(p), s);
    }
    return n;
  }

  /** Is `s` attacked by `by`, on the current board? */
  attacked(s: number, by: number): boolean {
    const sq = this.sq, f = s & 7;
    const pawn = (by << 3) | (PAWN + 1);
    if (by === 0) { if ((f > 0 && s >= 9 && sq[s - 9] === pawn) || (f < 7 && s >= 7 && sq[s - 7] === pawn)) return true; }
    else if ((f > 0 && s < 57 && sq[s + 7] === pawn) || (f < 7 && s < 55 && sq[s + 9] === pawn)) return true;
    const knight = (by << 3) | (KNIGHT + 1), king = (by << 3) | (KING + 1);
    for (const t of KNIGHT_TO[s]!) if (sq[t] === knight) return true;
    for (const t of KING_TO[s]!) if (sq[t] === king) return true;
    const rook = (by << 3) | (ROOK + 1), bishop = (by << 3) | (BISHOP + 1), queen = (by << 3) | (QUEEN + 1);
    for (let d = 0; d < 8; d++) {
      const ray = RAYS[d]![s]!;
      for (let k = 0; k < ray.length; k++) {
        const p = sq[ray[k]!]!;
        if (!p) continue;
        if (p === queen || p === (d < 4 ? rook : bishop)) return true;
        break;
      }
    }
    return false;
  }

  inCheck(): boolean { return this.attacked(this.king[this.turn]!, this.turn ^ 1); }

  /** Does the side to move have a piece other than pawns and the king (the null-move zugzwang guard)? */
  hasPieces(): boolean {
    for (let s = 0; s < 64; s++) { const p = this.sq[s]!; if (p && colourOf(p) === this.turn) { const r = roleOf(p); if (r !== PAWN && r !== KING) return true; } }
    return false;
  }

  /** Would moving from→to (capturing on `cap`, which may differ from `to` for en passant) leave our king safe? */
  private safe(from: number, to: number, cap: number): boolean {
    const sq = this.sq, piece = sq[from]!, taken = sq[cap]!, there = sq[to]!;
    sq[cap] = 0; sq[from] = 0; sq[to] = piece;
    const k = roleOf(piece) === KING ? to : this.king[this.turn]!;
    const ok = !this.attacked(k, this.turn ^ 1);
    sq[to] = there; sq[cap] = taken; sq[from] = piece;
    return ok;
  }

  /**
   * Legal moves in chessops' order into `out` from `n`, returning the new count. With `capturesOnly`, only captures of a piece,
   * en passant and promotions, and a promotion only to a queen (what the search's quiescence asks chessops' list for).
   */
  generate(out: Int32Array, n: number, capturesOnly: boolean, check?: boolean): number {
    const sq = this.sq, us = this.turn, them = us ^ 1, tmp = this.tmp;
    // Legality without making each move: a move needs the full check (`safe`) only if it is a king move, en passant, made
    // while in check, or made by a piece pinned to the king. Every other move cannot expose the king, so it is legal as
    // generated. This filters exactly the moves `safe` would and keeps the order, so the output is unchanged.
    const kingSq = this.king[us]!, inCheck = check ?? this.attacked(kingSq, them);
    const stamp = ++this.pinStamp, mark = this.pinMark;
    if (!inCheck) {
      const rook = (them << 3) | (ROOK + 1), bishop = (them << 3) | (BISHOP + 1), queen = (them << 3) | (QUEEN + 1);
      for (let d = 0; d < 8; d++) {
        const ray = RAYS[d]![kingSq]!;
        let own = -1;
        for (let k = 0; k < ray.length; k++) {
          const t = ray[k]!, p = sq[t]!;
          if (!p) continue;
          if (colourOf(p) === us) { if (own >= 0) break; own = t; continue; }
          if (own >= 0 && (p === queen || p === (d < 4 ? rook : bishop))) mark[own] = stamp;
          break;
        }
      }
    }
    for (let from = 0; from < 64; from++) {
      const p = sq[from]!;
      if (!p || colourOf(p) !== us) continue;
      const role = roleOf(p);
      let c = 0;
      if (role === PAWN) {
        const fwd = us === 0 ? 8 : -8, f = from & 7;
        const step = from + fwd;
        if (step >= 0 && step < 64) {
          for (let t = step - 1; t <= step + 1; t += 2) {
            if (t < 0 || t >= 64 || Math.abs((t & 7) - f) !== 1) continue;
            const q = sq[t]!;
            if (q && colourOf(q) === them) tmp[c++] = t;
            else if (t === this.ep && !q) tmp[c++] = t;
          }
          if (!sq[step] && (!capturesOnly || step >> 3 === 0 || step >> 3 === 7)) {
            tmp[c++] = step;
            const double = step + fwd;
            if ((us === 0 ? from < 16 : from >= 48) && !sq[double]) tmp[c++] = double;
          }
        }
      } else if (role === KNIGHT || role === KING) {
        for (const t of (role === KNIGHT ? KNIGHT_TO : KING_TO)[from]!) { const q = sq[t]!; if (q ? colourOf(q) === them : !capturesOnly) tmp[c++] = t; }
        if (role === KING && !capturesOnly) c = this.castles(from, tmp, c);
      } else {
        for (let d = role === BISHOP ? 4 : 0, end = role === ROOK ? 4 : 8; d < end; d++) {
          const ray = RAYS[d]![from]!;
          for (let k = 0; k < ray.length; k++) {
            const t = ray[k]!, q = sq[t]!;
            if (!q) { if (!capturesOnly) tmp[c++] = t; continue; }
            if (colourOf(q) === them) tmp[c++] = t;
            break;
          }
        }
      }
      // Ascending destination squares, as chessops iterates them.
      for (let i = 1; i < c; i++) { const v = tmp[i]!; let j = i - 1; while (j >= 0 && tmp[j]! > v) { tmp[j + 1] = tmp[j]!; j--; } tmp[j + 1] = v; }
      const check = inCheck || role === KING || mark[from] === stamp;
      for (let i = 0; i < c; i++) {
        const to = tmp[i]!, q = sq[to]!;
        if (q && colourOf(q) === us) { out[n++] = from | (to << 6); continue; } // castling, already checked
        const ep = role === PAWN && to === this.ep && !q;
        const promo = role === PAWN && (to >> 3 === 0 || to >> 3 === 7);
        if (capturesOnly && !q && !ep && !promo) continue;
        if ((check || ep) && !this.safe(from, to, ep ? to + (us === 0 ? -8 : 8) : to)) continue;
        if (promo) { if (capturesOnly) out[n++] = from | (to << 6) | (QUEEN << 12); else for (const r of PROMOTIONS) out[n++] = from | (to << 6) | (r << 12); }
        else out[n++] = from | (to << 6);
      }
    }
    return n;
  }

  /** Castling destinations (the rook's square) for the king on `king`, under chessops' conditions. */
  private castles(king: number, out: Int32Array, c: number): number {
    const us = this.turn, them = us ^ 1, sq = this.sq;
    if (this.attacked(king, them)) return c;
    for (let side = 0; side < 2; side++) {
      const rook = this.rook[us * 2 + side]!;
      if (rook < 0) continue;
      if (this.path[us * 2 + side]!.some(s => sq[s] !== 0)) continue;
      const back = king & 56, kingTo = back + (side ? 6 : 2), rookTo = back + (side ? 5 : 3);
      const kp = sq[king]!, rp = sq[rook]!;
      sq[king] = 0;
      let ok = true;
      for (let s = Math.min(king, kingTo) + 1; s < Math.max(king, kingTo); s++) if (this.attacked(s, them)) { ok = false; break; }
      if (ok) {
        const atTo = sq[rookTo]!;
        sq[rook] = 0; sq[rookTo] = rp;
        ok = !this.attacked(kingTo, them);
        sq[rookTo] = atTo; sq[rook] = rp;
      }
      sq[king] = kp;
      if (ok) out[c++] = rook;
    }
    return c;
  }

  private put(s: number, p: number) {
    const i = featureIndex(colourOf(p) === 0, roleOf(p), s);
    this.sq[s] = p; this.h1 ^= ZA[i]!; this.h2 ^= ZB[i]!;
  }
  private lift(s: number): number {
    const p = this.sq[s]!;
    if (p) { const i = featureIndex(colourOf(p) === 0, roleOf(p), s); this.h1 ^= ZA[i]!; this.h2 ^= ZB[i]!; this.sq[s] = 0; }
    return p;
  }
  private dropRight(i: number) {
    const r = this.rook[i]!;
    if (r < 0) return;
    this.h1 ^= ZA[castleZ(r)]!; this.h2 ^= ZB[castleZ(r)]!;
    this.rook[i] = -1;
  }
  private dropRook(s: number) { for (let i = 0; i < 4; i++) if (this.rook[i] === s) this.dropRight(i); }
  private setEp(s: number) {
    if (this.ep >= 0) { this.h1 ^= ZA[epZ(this.ep)]!; this.h2 ^= ZB[epZ(this.ep)]!; }
    this.ep = s;
    if (s >= 0) { this.h1 ^= ZA[epZ(s)]!; this.h2 ^= ZB[epZ(s)]!; }
  }

  private save() {
    if (this.top >= UNDO) throw new Error('line too deep');
    const u = this.undo, o = this.top++ * SAVE;
    u[o] = this.ep; u[o + 1] = this.halfmoves; u[o + 2] = this.h1; u[o + 3] = this.h2;
    u[o + 4] = this.rook[0]!; u[o + 5] = this.rook[1]!; u[o + 6] = this.rook[2]!; u[o + 7] = this.rook[3]!;
    u[o + 8] = this.king[0]! | (this.king[1]! << 8);
    return o;
  }

  /** Plays a legal move (from generate). As chessops' play: en passant square after any double step, castling rights, halfmoves. */
  make(m: Move) {
    const o = this.save();
    const from = m & 63, to = (m >> 6) & 63, promo = m >> 12;
    const us = this.turn, prevEp = this.ep;
    const piece = this.sq[from]!, role = roleOf(piece), there = this.sq[to]!;
    // Squares changed, to put back on unmake: [from, piece], [to, there], and the third (en passant or rook) below.
    let s3 = -1, p3 = 0, s4 = -1, p4 = 0;
    this.setEp(-1);
    this.halfmoves++;
    if (role === KING && there && colourOf(there) === us) {
      // Castling: king onto its own rook.
      const back = from & 56, side = to > from ? 1 : 0;
      const kingTo = back + (side ? 6 : 2), rookTo = back + (side ? 5 : 3);
      s3 = kingTo; p3 = this.sq[kingTo]!; s4 = rookTo; p4 = this.sq[rookTo]!;
      this.lift(from); this.lift(to);
      this.put(kingTo, piece); this.put(rookTo, there);
      this.king[us] = kingTo;
      this.dropRight(us * 2); this.dropRight(us * 2 + 1);
    } else {
      this.lift(from);
      let captured = there;
      if (role === PAWN) {
        this.halfmoves = 0;
        if (to === prevEp && !there) { s3 = to + (us === 0 ? -8 : 8); p3 = this.lift(s3); captured = p3; }
        if (Math.abs(to - from) === 16 && from >= 8 && from <= 55) this.setEp((from + to) >> 1);
      } else if (role === ROOK) this.dropRook(from);
      else if (role === KING) { this.dropRight(us * 2); this.dropRight(us * 2 + 1); this.king[us] = to; }
      if (there) this.lift(to);
      this.put(to, promo ? (us << 3) | (promo + 1) : piece);
      if (captured) { this.halfmoves = 0; if (roleOf(captured) === ROOK) this.dropRook(to); }
    }
    this.turn ^= 1;
    this.h1 ^= ZA[TURN_Z]!; this.h2 ^= ZB[TURN_Z]!;
    const u = this.undo;
    u[o + 9] = from | (piece << 6) | (to << 10) | (there << 16);
    this.extra[this.top - 1] = s3 < 0 && s4 < 0 ? -1 : ((s3 + 1) | (p3 << 7) | ((s4 + 1) << 11) | (p4 << 18));
  }

  unmake() {
    const o = --this.top * SAVE, u = this.undo;
    const w = u[o + 9]!, from = w & 63, piece = (w >> 6) & 15, to = (w >> 10) & 63, there = (w >> 16) & 15;
    const x = this.extra[this.top]!;
    if (x >= 0) {
      const s3 = (x & 127) - 1, p3 = (x >> 7) & 15, s4 = ((x >> 11) & 127) - 1, p4 = (x >> 18) & 15;
      if (s3 >= 0) this.sq[s3] = p3;
      if (s4 >= 0) this.sq[s4] = p4;
    }
    this.sq[to] = there; this.sq[from] = piece;
    this.turn ^= 1;
    this.ep = u[o]!; this.halfmoves = u[o + 1]!; this.h1 = u[o + 2]!; this.h2 = u[o + 3]!;
    this.rook[0] = u[o + 4]!; this.rook[1] = u[o + 5]!; this.rook[2] = u[o + 6]!; this.rook[3] = u[o + 7]!;
    this.king[0] = u[o + 8]! & 255; this.king[1] = u[o + 8]! >> 8;
  }

  /** Passes the move, as the search's null move: the other side to move and no en passant square. */
  makeNull() {
    const o = this.save();
    this.undo[o + 9] = -1;
    this.extra[this.top - 1] = -1;
    this.setEp(-1);
    this.turn ^= 1;
    this.h1 ^= ZA[TURN_Z]!; this.h2 ^= ZB[TURN_Z]!;
  }
  unmakeNull() {
    const o = --this.top * SAVE, u = this.undo;
    this.turn ^= 1;
    this.ep = u[o]!; this.h1 = u[o + 2]!; this.h2 = u[o + 3]!;
  }

  /** The role on a square, or -1. */
  roleAt(s: number): number { const p = this.sq[s]!; return p ? roleOf(p) : -1; }
  /** Is there a piece of the side not to move on `s`? */
  enemyAt(s: number): boolean { const p = this.sq[s]!; return p !== 0 && colourOf(p) !== this.turn; }
}
