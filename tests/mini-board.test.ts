// The student engine's own move generator must agree with chessops: the same legal moves in the same order (the search's
// stable sort depends on it), the same position after each move, and the same hash as positionHash.
import { describe, expect, it } from 'vitest';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { NormalMove, Role } from 'chessops/types';
import { Board, toNormal } from '../src/mini/board.ts';
import { positionHash } from '../src/mini/search.ts';

const PROMOTIONS: Role[] = ['queen', 'knight', 'rook', 'bishop'];
/** chessops' legal moves in its own order, which the board's generator must reproduce. */
function chessopsMoves(pos: Chess, capturesOnly: boolean): NormalMove[] {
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
const key = (m: NormalMove) => `${m.from}-${m.to}-${m.promotion ?? ''}`;
const setup = (fen: string) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();

function perft(b: Board, depth: number, buf: Int32Array, at = 0): number {
  const n = b.generate(buf, at, false) - at;
  if (depth === 1) return n;
  let total = 0;
  for (let i = 0; i < n; i++) { b.make(buf[at + i]!); total += perft(b, depth - 1, buf, at + n); b.unmake(); }
  return total;
}

// Standard perft positions and counts (chessprogramming.org "Perft Results").
const PERFT: [string, number, number][] = [
  ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 4, 197281],
  ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 3, 97862],
  ['8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 5, 674624],
  ['r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 4, 422333],
  ['rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 3, 62379],
  ['r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', 3, 89890],
];

describe('student engine move generator', () => {
  it.each(PERFT)('perft %s to depth %i is %i', (fen, depth, nodes) => {
    expect(perft(Board.from(setup(fen)), depth, new Int32Array(4096))).toBe(nodes);
  });

  it('gives chessops\' moves in chessops\' order, the same position after each, and the same hash, over random games', () => {
    let seed = 12345;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    const buf = new Int32Array(256);
    let checked = 0;
    for (const start of PERFT.map(p => p[0])) for (let game = 0; game < 25; game++) {
      const pos = setup(start), b = Board.from(pos);
      for (let ply = 0; ply < 120; ply++) {
        expect(b.hash).toBe(positionHash(pos));
        expect(b.inCheck()).toBe(pos.isCheck());
        expect(b.halfmoves).toBe(pos.halfmoves);
        for (const caps of [true, false]) {
          const n = b.generate(buf, 0, caps);
          expect([...buf.subarray(0, n)].map(m => key(toNormal(m)))).toEqual(chessopsMoves(pos, caps).map(key));
        }
        const n = b.generate(buf, 0, false);
        if (!n || pos.halfmoves >= 100) break;
        const m = buf[rnd(n)]!;
        // Unmaking restores everything: play, undo, compare, then play for real.
        const before = [...b.sq].join(), h = b.hash;
        b.make(m); b.unmake();
        expect([...b.sq].join()).toBe(before); expect(b.hash).toBe(h);
        b.make(m); pos.play(toNormal(m));
        expect([...b.sq].join()).toBe([...Board.from(pos).sq].join());
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5000);
  });

  it('passes a move and takes it back for the null-move search', () => {
    const pos = setup('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2'), b = Board.from(pos);
    const h = b.hash;
    b.makeNull();
    const passed = pos.clone(); passed.turn = 'black'; passed.epSquare = undefined;
    expect(b.hash).toBe(positionHash(passed));
    b.unmakeNull();
    expect(b.hash).toBe(h); expect(b.ep).toBe(43); expect(b.turn).toBe(0);
  });
});
