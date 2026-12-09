// The sequential test is checked two ways: its arithmetic on cases worked out by hand, and its error rates by simulating
// thousands of matches whose true strength is known. Simulation shows the test behaves as intended under these models of
// chess results; it does not show that real engine matches follow them.
import { describe, expect, it } from 'vitest';
import { countPairs, eloOfScore, llr, MIN_PAIRS, scoreOfElo, sprtBounds, sprtState, type PairCounts, type SprtConfig } from '../src/shared/sprt.ts';

function rng(seed: number) { // mulberry32: small, seeded, and the same on every machine
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe('the arithmetic', () => {
  it('converts between Elo and score', () => {
    expect(scoreOfElo(0)).toBe(0.5);
    expect(scoreOfElo(400)).toBeCloseTo(10 / 11, 12);
    expect(eloOfScore(scoreOfElo(37))!).toBeCloseTo(37, 9);
    expect(eloOfScore(0)).toBeNull();
    expect(eloOfScore(1)).toBeNull();
  });
  it('has the standard Wald bounds', () => {
    const b = sprtBounds(0.05, 0.05);
    expect(b.upper).toBeCloseTo(Math.log(19), 12);
    expect(b.lower).toBeCloseTo(-Math.log(19), 12);
    expect(sprtBounds(0.01, 0.1).upper).toBeCloseTo(Math.log(0.9 / 0.01), 12);
  });
  it('counts pairs by the points they scored', () => {
    expect(countPairs([0, 0.5, 1, 1, 1.5, 2, 2, 2])).toEqual([1, 1, 2, 1, 3]);
    expect(countPairs([])).toEqual([0, 0, 0, 0, 0]);
  });
  it('is zero with nothing seen, and zero for a result exactly between the two hypotheses', () => {
    expect(llr([0, 0, 0, 0, 0], 0, 10)).toBe(0);
    expect(llr([5, 20, 50, 20, 5], -10, 10)).toBeCloseTo(0, 6);
  });
  it('favours "better" when A scores more than between the hypotheses, and "not better" when it scores less', () => {
    const wins: PairCounts = [10, 30, 100, 80, 40], losses: PairCounts = [40, 80, 100, 30, 10];
    expect(llr(wins, 0, 10)).toBeGreaterThan(0);
    expect(llr(losses, 0, 10)).toBeLessThan(0);
    expect(llr(wins, 0, 10)).toBeCloseTo(-llr(losses, -10, 0) * 1, 6); // mirror image: swapping the engines swaps the signs
  });
  it('grows as more of the same evidence arrives', () => {
    const one = llr([10, 30, 100, 80, 40], 0, 10), two = llr([20, 60, 200, 160, 80], 0, 10);
    expect(two).toBeCloseTo(2 * one, 6);
  });
  it('makes no decision before the minimum number of pairs, however lopsided', () => {
    const cfg: SprtConfig = { elo0: 0, elo1: 400, alpha: 0.05, beta: 0.05 };
    expect(MIN_PAIRS).toBe(8);
    expect(sprtState([0, 0, 0, 0, MIN_PAIRS - 1], cfg).verdict).toBe('continue');
    expect(sprtState([0, 0, 0, 0, MIN_PAIRS], cfg).verdict).toBe('h1');
    expect(sprtState([MIN_PAIRS, 0, 0, 0, 0], { ...cfg, elo0: -400, elo1: 0 }).verdict).toBe('h0');
  });
  it('reports where the test stands against its bounds', () => {
    const s = sprtState([2, 3, 4, 3, 2], { elo0: 0, elo1: 10, alpha: 0.05, beta: 0.05 });
    expect(s).toMatchObject({ pairs: 14, verdict: 'continue' });
    expect(s.llr).toBeGreaterThan(s.lower);
    expect(s.llr).toBeLessThan(s.upper);
  });
});

/** Plays pairs one after another against a fixed true strength until the test decides or `maxPairs` is reached. */
function simulate(cfg: SprtConfig, trueElo: number, opts: { draw: number; whiteAdvantage: number; trials: number; maxPairs: number; seed: number }) {
  const random = rng(opts.seed);
  // A game's win, draw and loss probabilities for A, given A's Elo advantage in that game and the draw rate.
  const game = (elo: number) => { const s = scoreOfElo(elo), win = s - opts.draw / 2; return () => { const u = random(); return u < win ? 1 : u < win + opts.draw ? 0.5 : 0; }; };
  const asWhite = game(trueElo + opts.whiteAdvantage), asBlack = game(trueElo - opts.whiteAdvantage);
  const out = { h0: 0, h1: 0, undecided: 0, pairs: 0 };
  for (let t = 0; t < opts.trials; t++) {
    const counts: PairCounts = [0, 0, 0, 0, 0];
    let verdict = 'continue', n = 0;
    while (verdict === 'continue' && n < opts.maxPairs) {
      counts[Math.round((asWhite() + asBlack()) * 2)]!++;
      n++;
      verdict = sprtState(counts, cfg).verdict;
    }
    out.pairs += n;
    if (verdict === 'h0') out.h0++; else if (verdict === 'h1') out.h1++; else out.undecided++;
  }
  return { ...out, meanPairs: out.pairs / opts.trials };
}

describe('error rates, measured by simulation', () => {
  const trials = 400;
  const slack = (p: number) => 3 * Math.sqrt(p * (1 - p) / trials); // three standard errors of the estimate itself
  const configs: SprtConfig[] = [
    { elo0: 0, elo1: 30, alpha: 0.05, beta: 0.05 },
    { elo0: -15, elo1: 15, alpha: 0.05, beta: 0.05 },
    { elo0: 0, elo1: 40, alpha: 0.01, beta: 0.1 },
  ];
  for (const [i, cfg] of configs.entries()) {
    for (const model of [{ draw: 0.6, whiteAdvantage: 0 }, { draw: 0.4, whiteAdvantage: 50 }]) {
      it(`keeps the false-accept rate near alpha and the false-reject rate near beta (elo ${cfg.elo0}..${cfg.elo1}, alpha ${cfg.alpha}, beta ${cfg.beta}, draw rate ${model.draw}, colour advantage ${model.whiteAdvantage})`, () => {
        const opts = { ...model, trials, maxPairs: 4000, seed: 1000 + i };
        const under0 = simulate(cfg, cfg.elo0, opts), under1 = simulate(cfg, cfg.elo1, { ...opts, seed: 2000 + i });
        // Wrongly calling A better when it is only at elo0, and wrongly calling it not better when it really is at elo1.
        expect(under0.h1 / trials).toBeLessThanOrEqual(cfg.alpha + slack(cfg.alpha));
        expect(under1.h0 / trials).toBeLessThanOrEqual(cfg.beta + slack(cfg.beta));
        // And it usually reaches the right decision within the cap.
        expect(under0.h0 / trials).toBeGreaterThan(0.85);
        expect(under1.h1 / trials).toBeGreaterThan(1 - cfg.beta - 0.08);
        console.log(`        elo ${cfg.elo0}..${cfg.elo1} a=${cfg.alpha} b=${cfg.beta} draw ${model.draw} wadv ${model.whiteAdvantage}: false-accept ${(100 * under0.h1 / trials).toFixed(1)}%, false-reject ${(100 * under1.h0 / trials).toFixed(1)}%, mean pairs ${under0.meanPairs.toFixed(0)} (H0) / ${under1.meanPairs.toFixed(0)} (H1), undecided ${under0.undecided + under1.undecided}`);
      }, 120_000);
    }
  }
});

// Audit (2026-12-09): an independent check of the likelihood ratio. For hypotheses close together, the generalised SPRT on the
// pentanomial distribution approaches the normal approximation used by fishtest's "simplified" SPRT:
//   LLR ~ n (s1 - s0) (2 mean - s0 - s1) / (2 variance)
// over pair scores (0, 0.25, 0.5, 0.75, 1). That formula shares no code with fitMean, so agreement checks the implementation.
describe('agreement with the normal approximation (independent formula)', () => {
  const approx = (counts: PairCounts, elo0: number, elo1: number) => {
    const v = [0, 0.25, 0.5, 0.75, 1], n = counts.reduce((a, b) => a + b, 0);
    const mean = counts.reduce((a, c, i) => a + c * v[i]!, 0) / n;
    const variance = counts.reduce((a, c, i) => a + c * (v[i]! - mean) ** 2, 0) / n;
    const s0 = scoreOfElo(elo0), s1 = scoreOfElo(elo1);
    return n * (s1 - s0) * (2 * mean - s0 - s1) / (2 * variance);
  };
  const cases: [PairCounts, number, number][] = [
    [[20, 180, 600, 190, 30], 0, 5],
    [[30, 200, 560, 180, 20], -3, 3],
    [[5, 60, 300, 90, 15], 0, 4],
    [[100, 400, 1000, 450, 120], 0, 2],
  ];
  for (const [counts, e0, e1] of cases) {
    it(`matches within 2% for ${counts.join('/')} and [${e0}, ${e1}]`, () => {
      const exact = llr(counts, e0, e1), simple = approx(counts, e0, e1);
      expect(Math.sign(exact)).toBe(Math.sign(simple));
      expect(Math.abs(exact - simple)).toBeLessThanOrEqual(0.02 * Math.abs(simple) + 1e-3);
    });
  }
});
