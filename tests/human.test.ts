import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { playHuman, scoreMoves } from '../src/engine/human-player.ts';
import type { UciEngine } from '../src/engine/uci-engine.ts';
import { FEATURES, humanChances, humanFeatures, humanMove, scoresByMove, type ScoredMove } from '../src/shared/human.ts';
import { HUMAN } from '../src/shared/human-model.ts';
import { legalMoves, startFen } from '../src/shared/variants.ts';
import { EngineFactory } from '../src/train/engines.ts';

const START = startFen('standard'), RATINGS = [600, 1000, 1400, 1800, 2200];
const flat = (fen: string, best: Record<string, number> = {}): ScoredMove[] => legalMoves('standard', fen).map(uci => ({ uci, deep: best[uci] ?? 0, shallow: best[uci] ?? 0 }));
const feature = (fen: string, uci: string, name: typeof FEATURES[number], last?: string, own?: string) => { const m = flat(fen); return humanFeatures(fen, m, last, own)[m.findIndex(x => x.uci === uci)]![FEATURES.indexOf(name)]!; };

describe('what a person sees in a move', () => {
  it('names one number for every coefficient', () => {
    expect(HUMAN.base).toHaveLength(FEATURES.length);
    expect(HUMAN.byRating).toHaveLength(FEATURES.length);
    for (const x of humanFeatures(START, flat(START))) { expect(x).toHaveLength(FEATURES.length); expect(x.every(Number.isFinite)).toBe(true); }
  });
  it('reads captures, checks, castling, promotion and mate from the board', () => {
    expect(feature('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'e4d5', 'takes', 'd7d5')).toBe(1);
    expect(feature('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'e4d5', 'takes back', 'c6d5')).toBe(1);
    expect(feature('4k3/8/8/8/8/8/8/R3K3 w Q - 0 1', 'a1a8', 'check')).toBe(1);
    expect(feature('4k3/8/8/8/8/8/8/R3K3 w Q - 0 1', legalMoves('standard', '4k3/8/8/8/8/8/8/R3K3 w Q - 0 1').find(m => /^e1[ac]1$/.test(m))!, 'castles')).toBe(1);
    expect(feature('7k/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7a8q', 'promotes')).toBe(1);
    expect(feature('7k/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7a8n', 'promotes')).toBe(-1);
    expect(feature('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', 'e1e8', 'mates')).toBe(1);
  });
  it('sees a piece left hanging and one brought to safety', () => {
    const fen = '4k3/8/2p5/3b4/8/4N3/8/4K3 w - - 0 1'; // d5 is guarded by a pawn
    expect(feature(fen, 'e3d5', 'left hanging')).toBe(0); // it takes a bishop worth as much
    expect(feature('4k3/8/2p5/8/8/4N3/8/4K3 w - - 0 1', 'e3d5', 'left hanging')).toBe(1);
    expect(feature('4k3/8/8/8/3p4/4N3/8/4K3 w - - 0 1', 'e3g2', 'saves a piece')).toBe(1);
  });
  it('knows a move that undoes the last one', () => { expect(feature('4k3/8/8/8/8/8/8/R3K3 w - - 0 1', 'a1b1', 'undoes the last move', 'e7e8', 'b1a1')).toBe(1); });
  it('refuses a move that is not legal', () => { expect(() => humanFeatures(START, [{ uci: 'e2e5', deep: 0, shallow: 0 }])).toThrow('not legal'); });
});

describe('the chance of each move', () => {
  it('adds up to one, at any rating', () => {
    for (const r of [...RATINGS, 0, 5000]) { const p = humanChances(r, START, flat(START, { e2e4: 30, d2d4: 30 })); expect(p.reduce((a, b) => a + b)).toBeCloseTo(1, 9); expect(Math.min(...p)).toBeGreaterThan(0); }
    expect(humanChances(100, START, flat(START))).toEqual(humanChances(HUMAN.lowest, START, flat(START)));
  });
  it('loses less to a blunder as the rating rises', () => {
    // The queen on d1 can be put where a pawn takes it.
    const fen = 'rnbqkbnr/ppp2ppp/4p3/3p4/3P4/4P3/PPP2PPP/RNBQKBNR w KQkq - 0 3', m = flat(fen, Object.fromEntries(legalMoves('standard', fen).map(u => [u, u === 'd1g4' ? -30 : u === 'd1h5' ? -40 : 20])));
    const bad = { ...Object.fromEntries(m.map(x => [x.uci, x.deep])), f1a6: -350 }, moves = flat(fen, bad), at = moves.findIndex(x => x.uci === 'f1a6');
    const p = RATINGS.map(r => humanChances(r, fen, moves)[at]!);
    for (let i = 1; i < p.length; i++) expect(p[i]).toBeLessThan(p[i - 1]!);
  });
  it('draws moves as often as it says', () => {
    const m = flat(START, { e2e4: 40, g1f3: 25 }), p = humanChances(1500, START, m), n = 4000, seen = new Map<string, number>();
    for (let i = 0; i < n; i++) { const u = humanMove(1500, START, m, (i + 0.5) / n); seen.set(u, (seen.get(u) ?? 0) + 1); }
    m.forEach((x, i) => expect(Math.abs((seen.get(x.uci) ?? 0) / n - p[i]!)).toBeLessThan(0.001));
    expect(m.map(x => x.uci)).toContain(humanMove(1500, START, m, 0.999999999999));
  });
  it('takes the latest score of a move, whatever its line number', () => {
    const s = scoresByMove(['info depth 1 multipv 1 score cp 10 pv e2e4', 'info depth 2 multipv 1 score cp 30 pv d2d4 d7d5', 'info depth 2 multipv 2 score mate 3 pv e2e4', 'info depth 2 multipv 3 score mate -2 pv f2f3', 'readyok']);
    expect([...s]).toEqual([['e2e4', 9997], ['d2d4', 30], ['f2f3', -9998]]);
  });
});

describe('with the engine the site ships', () => {
  const f = new EngineFactory();
  let e: UciEngine;
  beforeAll(async () => { e = await f.start('shipped:stockfish-19-lite-single'); }, 60_000);
  afterAll(() => { e?.dispose(); f.dispose(); });
  it('scores every legal move, also when there are very many', async () => {
    for (const fen of [START, 'R6R/3Q4/1Q4Q1/4Q3/2Q4Q/Q4Q2/pp1Q4/kBNN1KB1 w - - 0 1']) { const legal = legalMoves('standard', fen), s = await scoreMoves(e, fen, legal); expect(s.map(x => x.uci).sort()).toEqual([...legal].sort()); }
  }, 60_000);
  it('plays legal moves at every strength, and mates in one when it is strong', async () => {
    for (const r of RATINGS) expect(legalMoves('standard', START)).toContain(await playHuman(e, r, START, [], Math.random));
    const fen = '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', m = await scoreMoves(e, fen, legalMoves('standard', fen)), p = humanChances(2200, fen, m);
    expect(p[m.findIndex(x => x.uci === 'e1e8')]).toBeGreaterThan(0.8);
  }, 60_000);
  it('plays the only move without asking, and refuses when there is none', async () => {
    expect(await playHuman(e, 1000, '7k/8/8/8/8/8/1q6/K7 w - - 0 1', [], () => 0)).toBe('a1b2');
    await expect(playHuman(e, 1000, 'k7/8/8/8/8/8/1q6/K1b5 w - - 0 1', [], () => 0)).rejects.toThrow('no legal move');
  });
});
