// Game review: the opening book is legal, exchanges are counted right, and moves get the class and explanation they should.
import { describe, expect, it } from 'vitest';
import { parseFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { parseSquare } from 'chessops/util';
import { BOOK_LINES, BOOK_START, bookDepth, sanLine } from '../src/shared/book.ts';
import { legalMoves, play } from '../src/shared/variants.ts';
import { reviewGame, see, terminalEval, type PositionEval } from '../src/shared/review.ts';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const board = (fen: string) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap().board;
const ev = (cp: number, best: string | null, mate: number | null = null, extra: Partial<PositionEval> = {}): PositionEval => ({ cp, mate, best, ...extra });

describe('opening book', () => {
  it('has only legal lines, and names the longest line a game follows', () => {
    for (const [name, san] of BOOK_LINES) expect(() => sanLine(san), name).not.toThrow();
    expect(BOOK_LINES.length).toBeGreaterThan(200);
    const closed = sanLine('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Na5 Bc2 c5 d4 Qc7 Nbd2');
    expect(bookDepth(closed)).toEqual({ plies: 22, name: 'Ruy Lopez, Closed, Chigorin' });
    expect(bookDepth(sanLine('e4 e5 Nf3 Nc6 Bb5 a6'))).toEqual({ plies: 6, name: 'Ruy Lopez' });
    // Castling as games and engines write it (king to destination), and with legal moves from the rules the site plays by.
    expect(sanLine('e4 e5 Nf3 Nc6 Bc4 Bc5 O-O').slice(-1)).toEqual(['e1g1']);
    const game = 'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6a5 b3c2 c7c5 d2d4 d8c7 b1d2'.split(' ');
    let fen = BOOK_START;
    for (const m of game) { expect(legalMoves('standard', fen)).toContain(m); fen = play('standard', fen, m)!; }
    expect(bookDepth(game)).toEqual({ plies: 22, name: 'Ruy Lopez, Closed, Chigorin' });
    expect(bookDepth(sanLine('d4 Nf6 c4 e6 Nc3 Bb4 e3')).name).toBe('Nimzo-Indian Defence');
    expect(bookDepth(sanLine('h4 e5'))).toEqual({ plies: 0, name: null });
    // Another start position is never book.
    expect(bookDepth(['e2e4'], 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w Qkq - 0 1').plies).toBe(0);
  });
});

describe('static exchange', () => {
  it('counts what a capture sequence wins, stopping when going on would lose', () => {
    // A knight on e5 attacked by a pawn: the pawn wins it outright.
    expect(see(board('4k3/8/3p4/4N3/8/8/8/4K3 b - - 0 1'), parseSquare('e5')!, 'black')).toBe(300);
    // Defended by a pawn: pawn takes knight, pawn takes back: +300 −100.
    expect(see(board('4k3/8/3p4/4N3/3P4/8/8/4K3 b - - 0 1'), parseSquare('e5')!, 'black')).toBe(200);
    // A defended pawn attacked by a queen: taking would lose the queen, so nothing is won.
    expect(see(board('4k3/8/8/3q4/8/8/3P4/4K3 b - - 0 1'), parseSquare('d2')!, 'black')).toBe(0);
    // An X-ray: the rook behind the rook joins in, so the knight falls (R×N, R×R, R×R).
    expect(see(board('3r3k/3r4/8/8/8/8/3N4/3R3K b - - 0 1'), parseSquare('d2')!, 'black')).toBe(300);
    // With the white king also guarding, going on would cost a rook: nothing is won.
    expect(see(board('3r3k/3r4/8/8/8/8/3N4/3RK3 b - - 0 1'), parseSquare('d2')!, 'black')).toBe(0);
  });
});

describe('move classes', () => {
  it('book, excellent, best, blunder into mate, and the mate itself', () => {
    const moves = sanLine('e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#');
    const evals = [ev(30, 'e2e4'), ev(-30, 'e7e5'), ev(30, 'g1f3'), ev(-25, 'g8f6'), ev(30, 'd1h5'), ev(-40, 'g7g6'), ev(0, 'h5f7', 1)];
    const p = Chess.fromSetup(parseFen(START).unwrap()).unwrap();
    expect(terminalEval(p)).toBeNull();
    evals.push({ cp: -10_000, mate: 0, best: null });
    const r = reviewGame(START, moves, evals);
    expect(r.moves.map(m => m.cls)).toEqual(['book', 'book', 'book', 'excellent', 'best', 'blunder', 'best']);
    expect(r.opening).toBe("Bishop's Opening");
    expect(r.moves[5]!.explain.join(' ')).toMatch(/Allows White to mate in 1/);
    expect(r.moves[5]!.explain.join(' ')).toMatch(/g6 was better/);
    expect(r.moves[6]!.explain).toEqual(expect.arrayContaining(['Takes the pawn on f7.', 'Checkmate.']));
    expect(r.moves[6]!.san).toBe('Qxf7#');
    expect(r.black.counts.blunder).toBe(1);
    expect(r.white.counts.book).toBe(2);
    expect(r.graph).toHaveLength(8);
    expect(r.graph.at(-1)).toBe(1000);
  });

  it('a queen sacrifice that works is brilliant (Legal’s mate)', () => {
    const moves = sanLine('e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1 Bxf7+ Ke7 Nd5#');
    const evals: PositionEval[] = [ev(30, 'e2e4'), ev(-30, 'e7e5'), ev(30, 'g1f3'), ev(-30, 'b8c6'), ev(40, 'd2d4'), ev(-60, 'g8f6'), ev(80, 'h2h3'),
      ev(-120, 'b8c6'), ev(300, 'f3e5'), ev(-200, 'g4e6'), ev(0, 'c4f7', 2), ev(0, 'e8e7', -1), ev(0, 'c3d5', 1), { cp: -10_000, mate: 0, best: null }];
    const r = reviewGame(START, moves, evals);
    const nxe5 = r.moves[8]!;
    expect(nxe5.san).toBe('Nxe5');
    expect(nxe5.cls).toBe('brilliant');
    expect(nxe5.explain.join(' ')).toMatch(/Offers the (queen on d1|knight on e5)/);
    expect(r.moves[9]!.cls).toBe('blunder'); // Bxd1 allows mate in 2
    expect(r.moves[11]!.cls).toBe('forced'); // Ke7 is the only legal move
    expect(r.white.counts.brilliant).toBe(1);
  });

  it('missing a mate is a miss; failing to punish a blunder is a miss; the only good move is great', () => {
    // White has mate in 1 (Qxf7#) but plays Qe2: still better, but the mate is gone.
    const moves = sanLine('e4 e5 Bc4 Nc6 Qh5 Nf6 Qe2');
    const evals = [ev(30, 'e2e4'), ev(-30, 'e7e5'), ev(30, 'g1f3'), ev(-25, 'g8f6'), ev(30, 'd1h5'), ev(-40, 'g7g6'), ev(0, 'h5f7', 1), ev(-20, 'f8c5')];
    const r = reviewGame(START, moves, evals);
    expect(r.moves[6]!.cls).toBe('miss');
    expect(r.moves[6]!.explain.join(' ')).toMatch(/Missed mate in 1 starting with Qxf7#/);

    // Great: with two lines, the best move is far better than the next.
    const g = reviewGame(START, sanLine('e4 e5 Nf3'), [ev(30, 'e2e4'), ev(-30, 'e7e5'), ev(40, 'g1f3', null, { second: { move: 'b1c3', cp: -300, mate: null } }), ev(-40, 'b8c6')], { twoLines: true });
    expect(g.moves[2]!.cls).toBe('book'); // still book: theory comes first
    const g2 = reviewGame(START, sanLine('a3 e5 Nf3'), [ev(0, 'e2e4'), ev(10, 'e7e5'), ev(40, 'g1f3', null, { second: { move: 'b1c3', cp: -300, mate: null } }), ev(-40, 'b8c6')], { twoLines: true });
    expect(g2.moves[2]!.cls).toBe('great');
    expect(g2.moves[2]!.explain.join(' ')).toMatch(/next best, .+, is much worse/);
    // Without a second line there is no "great".
    expect(reviewGame(START, sanLine('a3 e5 Nf3'), [ev(0, 'e2e4'), ev(10, 'e7e5'), ev(40, 'g1f3', null, { second: { move: 'b1c3', cp: -300, mate: null } }), ev(-40, 'b8c6')]).moves[2]!.cls).toBe('best');
  });

  it('thresholds: excellent, good, inaccuracy, mistake by winning chances given away', () => {
    const cls = (after: number) => reviewGame(START, sanLine('a3'), [ev(0, 'e2e4'), ev(-after, null)]).moves[0]!.cls;
    expect(cls(-10)).toBe('excellent'); // −0.1 pawns: about 1% of a game
    expect(cls(-40)).toBe('good');
    expect(cls(-90)).toBe('inaccuracy');
    expect(cls(-200)).toBe('mistake');
    expect(cls(-600)).toBe('blunder');
  });

  it('accuracy is 100 for a perfect side and lower for a blunder; it rejects a wrong number of evaluations', () => {
    const r = reviewGame(START, sanLine('a3 e5'), [ev(0, 'a2a3'), ev(0, 'e7e5'), ev(0, 'g1f3')]);
    expect(r.white.accuracy).toBe(100);
    expect(() => reviewGame(START, sanLine('a3'), [ev(0, null)])).toThrow(/need 2/);
  });
});

import { clampSettings, REVIEW_CAPS, REVIEW_DEFAULTS, wallTimeout } from '../src/shared/review-settings.ts';
describe('review settings', () => {
  const threaded = { threaded: true, cores: 8, student: false };
  it('keeps values inside the caps, the build and the device', () => {
    const s = clampSettings({ engine: 'bld_x', threads: 64, hashMb: 4096, limit: { type: 'nodes', value: 1e9 }, lines: 9 }, REVIEW_CAPS.standard, threaded);
    expect(s).toEqual({ engine: 'bld_x', threads: 2, hashMb: 64, limit: { type: 'nodes', value: 1_000_000 }, lines: 2 });
    const d = clampSettings({ threads: 64, hashMb: 4096, limit: { type: 'depth', value: 99 }, lines: 9 }, REVIEW_CAPS.deep, threaded);
    expect(d).toMatchObject({ threads: 8, hashMb: 512, limit: { type: 'depth', value: 40 }, lines: 5 });
  });
  it('a single-thread build or the student engine gets one thread; the student engine one line', () => {
    expect(clampSettings({ threads: 4 }, REVIEW_CAPS.deep, { threaded: false, cores: 8, student: false }).threads).toBe(1);
    expect(clampSettings({ threads: 8 }, REVIEW_CAPS.deep, { threaded: true, cores: 4, student: false }).threads).toBe(8);
    expect(clampSettings({ threads: 4, lines: 3, hashMb: 512 }, REVIEW_CAPS.deep, { threaded: true, cores: 8, student: true })).toMatchObject({ threads: 1, lines: 1, hashMb: REVIEW_DEFAULTS.hashMb });
  });
  it('hash snaps to a step: 16, 32, 64, 128, 256 or 512 MB', () => {
    const h = (v: number, caps = REVIEW_CAPS.deep) => clampSettings({ hashMb: v }, caps, threaded).hashMb;
    expect([h(1), h(16), h(48), h(100), h(256), h(300), h(512), h(4096), h(4096, REVIEW_CAPS.standard)]).toEqual([16, 16, 32, 64, 256, 256, 512, 512, 64]);
  });
  it('repairs bad or missing values', () => {
    expect(clampSettings(null, REVIEW_CAPS.standard, threaded)).toEqual(REVIEW_DEFAULTS);
    const s = clampSettings({ limit: { type: 'movetime', value: NaN }, threads: -3, engine: 7 as any }, REVIEW_CAPS.standard, threaded);
    expect(s).toMatchObject({ engine: 'auto', threads: 1, limit: { type: 'movetime', value: 500 } });
    expect(clampSettings({ limit: { type: 'bogus' as any, value: 5 } }, REVIEW_CAPS.standard, threaded).limit.type).toBe('nodes');
    expect(wallTimeout({ ...REVIEW_DEFAULTS, limit: { type: 'movetime', value: 2000 } })).toBe(16_000);
  });
});

describe('PGN import for review', async () => {
  const { importPgn } = await import('../src/shared/pgn-import.ts');
  const { replay } = await import('../src/shared/uci.ts');
  it('reads headers and moves, writes castling king to destination, and replays legally', () => {
    const r = importPgn('[Event "Club"]\n[White "Ann"]\n[Black "Bo"]\n[Result "0-1"]\n\n1. e4 {a comment} e5 2. Nf3 Nc6 (2... d6) 3. Bc4 Nf6 4. O-O Nxe4 5. Re1 d5 0-1');
    if (!('game' in r)) throw new Error(r.error);
    expect(r.game).toMatchObject({ white: 'Ann', black: 'Bo', result: '0-1', chess960: false });
    expect(r.game.moves).toEqual(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1g1', 'f6e4', 'f1e1', 'd7d5']);
    expect(replay(r.game.startFen, r.game.moves).complete).toBe(true);
  });
  it('starts from a FEN header, and treats ? names and * results as unknown', () => {
    const r = importPgn('[White "?"]\n[Result "*"]\n[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n\n1. e4 Kd7 *');
    if (!('game' in r)) throw new Error(r.error);
    expect(r.game).toMatchObject({ startFen: '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', moves: ['e2e4', 'e8d7'], white: 'White', result: null });
  });
  it('names the first illegal move, and refuses variants review does not cover, empty games and huge pastes', () => {
    expect(importPgn('1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf8+')).toEqual({ error: 'Move 4. Qxf8+ is not legal in that position.' });
    expect(importPgn('1. e4 e5 2. Nf3 Nf3')).toEqual({ error: 'Move 2... Nf3 is not legal in that position.' });
    expect('error' in importPgn('[Variant "Atomic"]\n\n1. e4 e5')).toBe(true);
    expect(importPgn('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 20"]\n\n20... Kd7 21. Qe2')).toEqual({ error: 'Move 21. Qe2 is not legal in that position.' });
    const c960 = importPgn('[Variant "Chess 960"]\n[SetUp "1"]\n[FEN "rnbqrkb1/pppppppp/8/8/8/8/PPPPPPPP/RNBQRK1R w HEhe - 0 1"]\n\n1. O-O e5');
    if (!('game' in c960)) throw new Error(c960.error);
    expect(c960.game).toMatchObject({ chess960: true, moves: ['f1h1', 'e7e5'] });
    expect('error' in importPgn('[White "A"]\n\n*')).toBe(true);
    expect('error' in importPgn('   ')).toBe(true);
    expect('error' in importPgn('1. e4 '.repeat(30_000))).toBe(true);
  });
});
