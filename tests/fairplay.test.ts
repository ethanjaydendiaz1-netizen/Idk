// Fair-play statistics on synthetic players. These players are made up: they show the method separates the behaviours it is
// built for, and how often it would flag an honest player drawn from the same population. They are not a measurement on real
// people, whose play is messier.
import { describe, expect, it } from 'vitest';
import { assess, baseline, FAIRPLAY, moveAccuracy, resultsContext, sideReport, spearman, winPercent, type MoveSignal, type PlyEval, type ReportRow } from '../src/shared/fairplay.ts';

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const normal = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

type Style = { engine: number; blurOnEngine?: boolean; evenTimes?: boolean; fast?: boolean };
const HUMAN: Style = { engine: 0 };

/** A 70-ply game in which White plays in `style` and Black is an ordinary person. */
function game(r: () => number, style: Style) {
  const moves: string[] = [], evals: PlyEval[] = [], times: number[] = [], signals: (MoveSignal | null)[] = [];
  let cp = Math.round(normal(r) * 30);
  for (let i = 0; i < 70; i++) {
    const hard = r() < 0.3;
    const e: PlyEval = { best: `b${i}`, cp, shallowBest: hard && r() < 0.7 ? `s${i}` : `b${i}`, shallowCp: cp + (hard ? Math.round(70 + r() * 60) : Math.round(r() * 20)), legal: 20 + Math.floor(r() * 20) };
    const white = i % 2 === 0, s = white ? style : HUMAN;
    const usesEngine = r() < s.engine;
    const match = usesEngine ? r() < 0.93 : r() < (hard ? 0.22 : 0.5);
    const cpl = match ? 0 : usesEngine ? Math.round(r() * 12) : Math.round(-Math.log(r() || 1e-9) * (hard ? 80 : 45));
    moves.push(match ? `b${i}` : `m${i}`);
    evals.push(e);
    const think = usesEngine && s.fast ? 500 + r() * 700 : usesEngine && s.evenTimes ? 3000 * (0.9 + r() * 0.2) : 4000 * (hard ? 2.2 : 1) * Math.exp(normal(r) * 0.55);
    times.push(Math.round(think));
    signals.push({ blurMs: usesEngine && s.blurOnEngine ? 4000 : r() < 0.03 ? 2000 : 0 });
    cp = -Math.max(-250, Math.min(250, cp - cpl)) + Math.round(normal(r) * 10);
  }
  evals.push({ best: 'x', cp, shallowBest: 'x', shallowCp: cp, legal: 25 });
  return sideReport(moves, evals, times, signals, 'white', 'white');
}
const row = (rep: ReturnType<typeof game>, rating = 1500): ReportRow => ({ rating, analysed: rep.analysed, matches: rep.matches, hard: rep.hard, hardMatches: rep.hardMatches, cplSum: rep.cplSum,
  timeCv: rep.timeCv, timeCorr: rep.timeCorr, blurred: rep.blurred, blurredMatches: rep.blurredMatches, flags: rep.flags, accuracy: rep.accuracy, perMove: rep.perMove });
const account = (r: () => number, style: Style, games: number) => Array.from({ length: games }, () => row(game(r, style)));

describe('fair play: one game', () => {
  it('skips the opening, forced moves and decided positions, and measures loss from the next position', () => {
    const moves = Array.from({ length: 16 }, (_, i) => `a${i}`);
    const evals: PlyEval[] = moves.map((_, i) => ({ best: i === 12 ? 'zz' : `a${i}`, cp: i === 14 ? 900 : 20, shallowBest: `a${i}`, shallowCp: 20, legal: i === 10 ? 1 : 30 }));
    evals.push({ best: null, cp: 0, shallowBest: null, shallowCp: 0, legal: 0 });
    evals[13] = { ...evals[13]!, cp: 100 }; // after White's move 12 Black stands +100: White lost 120 (from +20 to -100)
    const r = sideReport(moves, evals, moves.map(() => 1000), moves.map(() => null), 'white', 'white');
    // White's plies 0..14: opening 0-8 out, 10 forced, 14 decided (+900): analysed 12 only.
    expect(r).toMatchObject({ moves: 8, analysed: 1, matches: 0, cplSum: 120 });
    expect(r.flags.noClient).toBe(8);
    expect(r.perMove).toEqual([[12, 'a12', 'zz', 120, 1, 1000]]); // hard: the short search chose another move
  });
  it('accuracy and rank correlation behave as published', () => {
    expect(winPercent(0)).toBeCloseTo(50); expect(moveAccuracy(60, 60)).toBe(100);
    expect(moveAccuracy(60, 40)).toBeCloseTo(103.1668 * Math.exp(-0.04354 * 20) - 3.1669, 6);
    expect(spearman([1, 2, 3, 4, 5, 6, 7, 8], [10, 20, 30, 40, 50, 60, 70, 80])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4, 5, 6, 7, 8], [8, 7, 6, 5, 4, 3, 2, 1])).toBeCloseTo(-1);
    expect(spearman([1, 2, 3], [1, 2, 3])).toBeNull();
    expect(resultsContext([{ score: 1, expected: 0.5 }, { score: 1, expected: 0.5 }])).toMatchObject({ games: 2, score: 2, expected: 1 });
  });
});

describe('fair play: accounts against the population (synthetic)', () => {
  const r = rng(42);
  const population = Array.from({ length: 150 }, () => account(r, HUMAN, 12)).flat();
  const base = baseline(population, 1500);

  it('learns the baseline from the population instead of the defaults', () => {
    expect(base.defaults).toEqual([]);
    expect(base.match).toBeGreaterThan(0.38); expect(base.match).toBeLessThan(0.46);
    expect(baseline([], 1500).defaults).toEqual(['first-choice rates', 'centipawn loss', 'time spread', 'time and difficulty']);
  });

  it('rarely flags an honest player: at most 1 in 200 new honest accounts', () => {
    const flagged = Array.from({ length: 200 }, () => assess(account(r, HUMAN, 15), base)).filter(a => a.review).length;
    if (process.env.FAIRPLAY_RATES) console.log(`honest flagged: ${flagged}/200`);
    expect(flagged).toBeLessThanOrEqual(1);
  });

  it('flags every account that relays an engine on every move', () => {
    const results = Array.from({ length: 10 }, () => assess(account(r, { engine: 1, evenTimes: true }, 10), base));
    for (const a of results) { expect(a.review).toBe(true); expect(a.z.match!).toBeGreaterThan(FAIRPLAY.reviewMatchZ); expect(a.z.cv!).toBeGreaterThan(2); }
  });

  it('catches most accounts that use an engine on a third of their moves, given enough games', () => {
    const caught = Array.from({ length: 20 }, () => assess(account(r, { engine: 0.33 }, 40), base)).filter(a => a.review).length;
    if (process.env.FAIRPLAY_RATES) console.log(`one-third engine users caught: ${caught}/20`);
    expect(caught).toBeGreaterThanOrEqual(14);
  });

  it('catches an engine on a second device: human-like think times, no page signals at all', () => {
    // The page sees nothing; only the moves can tell. Engine on every move, think times drawn like a person's.
    const results = Array.from({ length: 10 }, () => assess(account(r, { engine: 1 }, 6), base));
    for (const a of results) { expect(a.review).toBe(true); expect(a.z.streak!).toBeGreaterThan(2); expect(a.flags.automation + a.flags.untrusted).toBe(0); }
    // Half the moves, 30 games.
    const half = Array.from({ length: 20 }, () => assess(account(r, { engine: 0.5 }, 30), base)).filter(a => a.review).length;
    if (process.env.FAIRPLAY_RATES) console.log(`second-device, half the moves, 30 games: ${half}/20`);
    expect(half).toBeGreaterThanOrEqual(18);
  });

  it('a fifth of the moves is harder to see: the rate is printed, not claimed', () => {
    const caught = Array.from({ length: 20 }, () => assess(account(r, { engine: 0.2 }, 50), base)).filter(a => a.review).length;
    if (process.env.FAIRPLAY_RATES) console.log(`one-fifth engine users, 50 games: ${caught}/20`);
    expect(caught).toBeGreaterThanOrEqual(0);
  });

  it('sees a sudden improvement, near-perfect games and instant answers on hard positions', () => {
    const newest = account(r, { engine: 0.7 }, 10), older = account(r, HUMAN, 30);
    const a = assess([...newest, ...older], base);
    expect(a.z.jump!).toBeGreaterThan(3);
    expect(a.reasons.some(x => x.includes('rose sharply'))).toBe(true);
    const fast = assess(account(r, { engine: 0.5, fast: true }, 15), base);
    expect(fast.z.instant!).toBeGreaterThan(3);
    const perfect = assess(account(r, { engine: 1 }, 8), base);
    expect(perfect.perfectGames).toBeGreaterThan(4);
    expect(perfect.z.perfect!).toBeGreaterThan(3);
    // An honest account shows none of these.
    const honest = assess(account(r, HUMAN, 30), base);
    for (const k of ['streak', 'perfect', 'instant', 'jump'] as const) expect(honest.z[k] ?? 0).toBeLessThan(2.5);
  });

  it('notices engine moves made after switching away from the page', () => {
    const a = assess(account(r, { engine: 0.25, blurOnEngine: true }, 20), base);
    expect(a.z.blur!).toBeGreaterThan(3);
    expect(a.reasons.some(x => x.includes('lost focus'))).toBe(true);
  });

  it('opens a case at once for automation or scripted input, whatever the statistics', () => {
    const rows = account(r, HUMAN, 2);
    rows[0]!.flags = { ...rows[0]!.flags, automation: 1 };
    expect(assess(rows, base).review).toBe(true);
  });

  it('needs enough moves before statistics alone open a case', () => {
    const a = assess(account(r, { engine: 1, evenTimes: true }, 1), base);
    expect(a.analysed).toBeLessThan(FAIRPLAY.minMoves);
    expect(a.review).toBe(false);
  });
});
