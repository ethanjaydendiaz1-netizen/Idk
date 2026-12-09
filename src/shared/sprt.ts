// A sequential probability ratio test for "is engine A better than engine B by at least elo1, or not by more than elo0?",
// on pairs of games (one opening, both colours). It is the generalised SPRT on the pentanomial distribution of pair scores that
// fishtest uses: the likelihood under each hypothesis is taken at the distribution closest to what was observed that has the
// hypothesised mean score. This is an approximation to the exact SPRT. tests/sprt.test.ts measures its error rates by simulation;
// it does not prove them. It says nothing about engines in general, only about this match under these conditions.

/** A hypothesis is about the Elo difference of A over B, on the logistic scale. */
export interface SprtConfig { elo0: number; elo1: number; alpha: number; beta: number }
/** How many pairs scored 0, 0.5, 1, 1.5 and 2 points for engine A. */
export type PairCounts = [number, number, number, number, number];

/** No decision is allowed below this many pairs: with a handful the fitted distributions mean little. */
export const MIN_PAIRS = 8;
/** A count of zero is replaced by this, so that every outcome has some probability and the fit always exists. */
const REGULARISE = 1e-3;
const VALUES = [0, 0.25, 0.5, 0.75, 1] as const; // the mean game score of a pair

export const scoreOfElo = (elo: number) => 1 / (1 + 10 ** (-elo / 400));
export const eloOfScore = (s: number) => (s > 0 && s < 1 ? -400 * Math.log10(1 / s - 1) : null);

export const sprtBounds = (alpha: number, beta: number) => ({ lower: Math.log(beta / (1 - alpha)), upper: Math.log((1 - beta) / alpha) });

/** The distribution closest to `pdf` (in the sense of maximum likelihood) whose mean is `s`. */
function fitMean(pdf: number[], s: number): number[] {
  // p_i = pdf_i / (1 + t (v_i - s)), with t chosen so the mean is s. f is decreasing in t on the interval where every p_i > 0.
  const f = (t: number) => pdf.reduce((n, p, i) => n + p * (VALUES[i]! - s) / (1 + t * (VALUES[i]! - s)), 0);
  let lo = -1 / (1 - s), hi = 1 / s;
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2;
    if (!Number.isFinite(f(mid))) break;
    if (f(mid) > 0) lo = mid; else hi = mid;
  }
  const t = (lo + hi) / 2;
  return pdf.map((p, i) => p / (1 + t * (VALUES[i]! - s)));
}

/** The log-likelihood ratio of "A is elo1 better" against "A is elo0 better", from the pairs seen so far. */
export function llr(counts: PairCounts, elo0: number, elo1: number): number {
  const n = counts.reduce((a, b) => a + b, 0);
  if (n === 0) return 0;
  const reg = counts.map(c => Math.max(c, REGULARISE));
  const total = reg.reduce((a, b) => a + b, 0);
  const pdf = reg.map(c => c / total);
  const p0 = fitMean(pdf, scoreOfElo(elo0)), p1 = fitMean(pdf, scoreOfElo(elo1));
  return n * pdf.reduce((acc, p, i) => acc + p * Math.log(p1[i]! / p0[i]!), 0);
}

export type Verdict = 'continue' | 'h0' | 'h1';
export interface SprtState { pairs: number; llr: number; lower: number; upper: number; verdict: Verdict; counts: PairCounts }

/** Where the test stands. `h1`: A is better by at least elo1 (accepted). `h0`: A is not better by more than elo0 (accepted). */
export function sprtState(counts: PairCounts, cfg: SprtConfig): SprtState {
  const pairs = counts.reduce((a, b) => a + b, 0);
  const { lower, upper } = sprtBounds(cfg.alpha, cfg.beta);
  const value = llr(counts, cfg.elo0, cfg.elo1);
  const verdict: Verdict = pairs < MIN_PAIRS ? 'continue' : value >= upper ? 'h1' : value <= lower ? 'h0' : 'continue';
  return { pairs, llr: value, lower, upper, verdict, counts };
}

/** Counts from the points each complete pair scored for engine A (0, 0.5, 1, 1.5 or 2). */
export function countPairs(points: number[]): PairCounts {
  const counts: PairCounts = [0, 0, 0, 0, 0];
  for (const p of points) counts[Math.round(p * 2)]!++;
  return counts;
}
