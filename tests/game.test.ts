import { describe, expect, it } from 'vitest';
import { checkGame, GameState } from '../src/shared/game.ts';
import { openingOrder, OPENINGS, START_FEN } from '../src/shared/openings.ts';
import { eloFromScore, matchStats, points, type GameRow } from '../src/shared/stats.ts';
import { pgn, steps } from '../src/web/pgn.ts';

const play = (startFen: string, moves: string, maxPlies = 400) => checkGame({ startFen, openingMoves: [], maxPlies }, moves.split(' ').filter(Boolean));
const ends = (r: ReturnType<typeof play>) => (r.ok ? `${r.ending.termination} ${r.ending.result}` : r.reason);
const FOOLS = 'f2f3 e7e5 g2g4 d8h4';
const SHUFFLE = 'g1f3 g8f6 f3g1 f6g8';

describe('game rules', () => {
  it('recognises every way a game ends', () => {
    expect(ends(play(START_FEN, FOOLS))).toBe('checkmate 0-1');
    expect(ends(play('6k1/5ppp/8/8/8/8/8/R6K w - - 0 1', 'a1a8'))).toBe('checkmate 1-0');
    expect(ends(play('7k/8/6K1/8/8/8/8/5Q2 w - - 0 1', 'f1f7'))).toBe('stalemate 1/2-1/2');
    expect(ends(play('7k/8/8/8/8/8/1r6/K7 w - - 0 1', 'a1b2'))).toBe('insufficient_material 1/2-1/2');
    expect(ends(play('7k/8/8/8/8/8/8/KR6 w - - 99 80', 'b1b2'))).toBe('fifty_moves 1/2-1/2');
    expect(ends(play(START_FEN, `${SHUFFLE} ${SHUFFLE}`))).toBe('threefold_repetition 1/2-1/2');
    expect(ends(play(START_FEN, 'e2e4 e7e5', 2))).toBe('max_plies 1/2-1/2');
  });
  it('lets checkmate on the hundredth half-move beat the fifty-move rule', () => {
    expect(ends(play('6k1/5ppp/8/8/8/8/8/R6K w - - 99 80', 'a1a8'))).toBe('checkmate 1-0');
  });
  it('rejects illegal, extra and unfinished games', () => {
    expect(ends(play(START_FEN, 'e2e5'))).toBe('move 1 (e2e5) is not legal');
    expect(ends(play(START_FEN, `${FOOLS} a2a3`))).toBe('moves continue after the game had ended (at move 5)');
    expect(ends(play(START_FEN, 'e2e4'))).toBe('the game is not finished');
    expect(checkGame({ startFen: START_FEN, openingMoves: ['e2e5'], maxPlies: 400 }, [])).toEqual({ ok: false, reason: 'the opening is not playable' });
  });
  it('writes castling one way, however it was sent', () => {
    for (const spelling of ['e1g1', 'e1h1']) {
      const g = new GameState('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
      expect(g.play(spelling)).toBe('e1g1');
    }
    expect(new GameState('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1').play('e8a8')).toBe('e8c8');
  });
  it('counts a position as repeated only when the same moves are possible', () => {
    // After f7f5 White may capture en passant, so that moment differs from later visits to the same board.
    const g = new GameState('4k1n1/5p2/8/4P3/8/8/8/4K1N1 b - - 0 1');
    for (const m of 'f7f5 g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8'.split(' ')) expect(g.play(m)).toBe(m);
    expect(g.ending()).toBeNull();
    g.play('g1f3');
    expect(g.ending()?.termination).toBe('threefold_repetition');
  });
});

describe('openings', () => {
  it('are all legal, unfinished and different positions', () => {
    const fens = OPENINGS.map(([name, moves]) => {
      const g = new GameState(START_FEN);
      for (const m of moves.split(' ')) expect(g.play(m), `${name}: ${m}`).toBe(m);
      expect(g.ending(), name).toBeNull();
      return g.fen.split(' ', 4).join(' ');
    });
    expect(new Set(fens).size).toBe(OPENINGS.length);
    expect(new Set(OPENINGS.map(o => o[0])).size).toBe(OPENINGS.length);
  });
  it('are ordered by the seed alone, with custom positions replacing the set', () => {
    const names = (seed: number) => openingOrder([], seed).map(o => o.name);
    expect(names(7)).toEqual(names(7));
    expect(names(7)).not.toEqual(names(8));
    expect([...names(7)].sort()).toEqual(OPENINGS.map(o => o[0]).sort());
    expect(openingOrder(['8/8/8/8/8/8/8/K6k w - - 0 1'], 1)).toMatchObject([{ startFen: '8/8/8/8/8/8/8/K6k w - - 0 1', moves: [] }]);
  });
});

const row = (pairNo: number, whiteSlot: 0 | 1, result: GameRow['result'], movesHash = `${pairNo}-${whiteSlot}`): GameRow => ({ pairNo, whiteSlot, result, movesHash, opening: `o${pairNo % 2}` });
/** n pairs: `wins` of them score 100% for A, the rest 50%. */
const pairs = (n: number, wins: number) => Array.from({ length: n }, (_, i) => [row(i, 0, i < wins ? '1-0' : '1/2-1/2'), row(i, 1, i < wins ? '0-1' : '1/2-1/2')]).flat();

describe('match statistics', () => {
  it('scores from engine A’s side whichever colour it had', () => {
    expect([points(row(0, 0, '1-0')), points(row(0, 1, '1-0')), points(row(0, 0, '0-1')), points(row(0, 1, '0-1')), points(row(0, 1, '1/2-1/2'))]).toEqual([1, 0, 0, 1, 0.5]);
  });
  it('matches a hand-worked example of four games', () => {
    // A: win and draw as White, loss and win as Black. 2.5 of 4.
    const s = matchStats([row(0, 0, '1-0'), row(0, 1, '1-0'), row(1, 0, '1/2-1/2'), row(1, 1, '0-1')]);
    expect(s.all).toEqual({ games: 4, wins: 2, draws: 1, losses: 1, score: 0.625 });
    expect(s.asWhite).toEqual({ games: 2, wins: 1, draws: 1, losses: 0, score: 0.75 });
    expect(s.asBlack).toEqual({ games: 2, wins: 1, draws: 0, losses: 1, score: 0.5 });
    expect(s.pairs).toMatchObject({ complete: 2, distinct: 2, score: 0.625, interval: null });
    expect(s.elo).toBeNull();
    expect(s.openings.map(o => [o.name, o.games, o.score])).toEqual([['o0', 2, 0.5], ['o1', 2, 0.75]]);
  });
  it('gives an interval from 10 pairs and Elo from 20, matching hand arithmetic', () => {
    // Ten pairs, five at 1 and five at 0.5: mean 0.75, sample variance 10*0.0625/9, half-width 1.96*sqrt(var/10).
    const ten = matchStats(pairs(10, 5));
    const half = 1.96 * Math.sqrt((10 * 0.0625) / 9 / 10);
    expect(half).toBeCloseTo(0.16333, 4);
    expect(ten.pairs.interval![0]).toBeCloseTo(0.75 - half, 10);
    expect(ten.pairs.interval![1]).toBeCloseTo(0.75 + half, 10);
    expect(ten.elo).toBeNull();
    const twenty = matchStats(pairs(20, 10));
    expect(twenty.elo!.value).toBeCloseTo(190.85, 2); // -400*log10(1/0.75 - 1)
    expect(twenty.elo!.low!).toBeLessThan(twenty.elo!.value);
    expect(twenty.elo!.high!).toBeGreaterThan(twenty.elo!.value);
    expect(matchStats(pairs(9, 4)).pairs.interval).toBeNull();
    expect(eloFromScore(0.5)).toBeCloseTo(0, 10);
    expect([eloFromScore(0), eloFromScore(1)]).toEqual([null, null]);
  });
  it('claims no spread or Elo when every pair is the same score', () => {
    const s = matchStats(pairs(25, 25));
    expect(s.pairs).toMatchObject({ score: 1, interval: null });
    expect(s.elo).toBeNull();
    expect(s.eloNote).toContain('0% or 100%');
  });
  it('counts a repeated game once, so replaying openings adds no evidence', () => {
    const once = pairs(12, 6);
    const thrice = [0, 1, 2].flatMap(k => once.map(g => ({ ...g, pairNo: g.pairNo + k * 12 })));
    const s = matchStats(thrice);
    expect(s).toMatchObject({ played: 72, duplicates: 48, all: matchStats(once).all });
    expect(s.pairs).toMatchObject({ complete: 36, distinct: 12, interval: matchStats(once).pairs.interval });
  });
  it('handles no games and half-finished pairs', () => {
    expect(matchStats([])).toMatchObject({ played: 0, all: { score: null }, pairs: { complete: 0, score: null } });
    expect(matchStats([row(0, 0, '1-0')]).pairs.complete).toBe(0);
  });
});

describe('PGN', () => {
  const game = { gameNo: 1, pairNo: 0, startFen: START_FEN, moves: FOOLS, result: '0-1', termination: 'checkmate', opening: 'Test "quoted"', openingPlies: 2, playedAt: Date.UTC(2026, 11, 5) };
  it('writes headers and standard notation', () => {
    const text = pgn(game, 'Event', 'localhost', 'One', 'Two');
    expect(text).toContain('[Date "2026.12.05"]\n[Round "1.2"]\n[White "One"]\n[Black "Two"]\n[Result "0-1"]\n[Opening "Test \\"quoted\\""]');
    expect(text).toContain('1. f3 e5 {end of opening} 2. g4 Qh4# {checkmate} 0-1\n');
    expect(text).not.toContain('SetUp');
  });
  it('records a custom start with Black to move, and wraps long games', () => {
    const fen = '4k3/8/8/8/8/8/4P3/4K3 b - - 0 7';
    const text = pgn({ ...game, startFen: fen, moves: 'e8d7 e2e4', openingPlies: 0 }, 'E', 's', 'a', 'b');
    expect(text).toContain(`[SetUp "1"]\n[FEN "${fen}"]`);
    expect(text).toContain('7... Kd7 8. e4');
    const long = pgn({ ...game, moves: `${SHUFFLE} ${SHUFFLE} ${SHUFFLE} ${SHUFFLE}` }, 'E', 's', 'a', 'b');
    expect(Math.max(...long.split('\n\n')[1]!.split('\n').map(l => l.length))).toBeLessThanOrEqual(80);
    expect(steps(START_FEN, 'e2e4 c7c5').map(s => s.san)).toEqual(['e4', 'c5']);
  });
});

describe('random opening moves (extendOpening)', async () => {
  const { extendOpening, OPENINGS, START_FEN } = await import('../src/shared/openings.ts');
  const { GameState } = await import('../src/shared/game.ts');
  const base = { name: OPENINGS[0]![0], startFen: START_FEN, moves: OPENINGS[0]![1].split(' ') };
  it('adds the asked number of legal moves, fixed by seed and pair', () => {
    const a = extendOpening(base, 7, 3, 6);
    expect(a.moves).toHaveLength(base.moves.length + 6);
    expect(extendOpening(base, 7, 3, 6)).toEqual(a);
    expect(extendOpening(base, 7, 4, 6)).not.toEqual(a);
    expect(extendOpening(base, 8, 3, 6)).not.toEqual(a);
    const g = new GameState(START_FEN);
    for (const m of a.moves) expect(g.play(m)).toBe(m); // every move legal and already canonical
    expect(g.ending()).toBeNull();
  });
  it('returns the opening unchanged when asked for none', () => {
    expect(extendOpening(base, 7, 3, 0)).toBe(base);
  });
  it('gives distinct openings for distinct pairs', () => {
    const seen = new Set(Array.from({ length: 200 }, (_, p) => extendOpening(base, 1, p, 4).moves.join(' ')));
    expect(seen.size).toBeGreaterThan(190);
  });
  it('lists legal moves canonically, castling as the king moving two squares', () => {
    const g = new GameState('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    const moves = g.legalMoves();
    expect(moves).toContain('e1g1');
    expect(moves).toContain('e1c1');
    expect(moves).not.toContain('e1h1');
    expect(new GameState('8/P6k/8/8/8/8/8/K7 w - - 0 1').legalMoves().filter(m => m.startsWith('a7a8'))).toEqual(['a7a8b', 'a7a8n', 'a7a8q', 'a7a8r']);
  });
});
