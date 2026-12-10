// Fair play: how a player's moves and think times compare with people of the same rating. Two halves, both pure functions:
//
//  - sideReport: one player's numbers in one game, from an engine's evaluation of every position (computed by the owner's
//    analysis run, src/train/commands.ts "fairplay"), the server's move times and what the player's page reported.
//  - assess: an account's evidence over its recent analysed games, as z-scores against the other players near its rating.
//
// What is measured, per analysed move (not in the opening, not forced, the game not already decided):
//  - whether it was the engine's first choice ("match"), overall and on "hard" positions, where a short search chose another
//    move or a different score: people find those less often, an engine finds them as often as the easy ones;
//  - centipawns lost, and an accuracy from the change in winning chances;
//  - think time: its spread (people take longer on some moves than others) and its rank correlation with how hard the position
//    was (people think longer when it is hard; a player relaying an engine often takes about the same time on every move);
//  - whether the move followed the page losing focus, and how often those moves matched, compared with the player's other moves.
//
// Results against expectation and possible rating manipulation are shown to the reviewer as context and do not enter the score.
// Nothing here closes an account: the score only opens a case for the administrator. A z-score assumes the baseline describes
// honest players, which needs real games: until there are enough, the defaults below are used and are labelled as such.

export const FAIRPLAY = {
  /** Plies from the start that are not analysed (book moves say nothing). */
  openingPlies: 10,
  /** A position already this far ahead or behind, in centipawns, is not analysed. */
  decidedCp: 400,
  /** Evaluations are capped here, so one blunder in a lost position does not swamp the average. */
  capCp: 1000,
  /** A move is on a hard position when a short search chose another move, or its score differed by this much. */
  hardGapCp: 60,
  /** Fewer analysed moves than this, over all recent games, and no case opens on statistics alone. */
  minMoves: 60,
  /** Games used for an account's assessment, newest first. */
  maxGames: 50,
  /** Moves of one game are not independent; variances are multiplied by this (a design effect). */
  designEffect: 2,
  /** Opens a case: the first-choice z-score alone, or the combined score with a first-choice or hard-position z of 2.5. */
  reviewMatchZ: 3.5, reviewCombined: 4.5, supportingZ: 2.5,
  /** A case cleared by the administrator reopens only when the score rises this much above the cleared score. */
  reopenMargin: 1.5,
  /** Baseline: the band of ratings used, and how many moves of prior the baseline rates are shrunk towards the defaults. */
  band: 200, priorMoves: 200, minBandMoves: 500, minBandGames: 10,
  /** Defaults until the site has its own data. Not measured on this site: placeholders, named as such in every assessment. */
  defaults: { match: 0.45, hard: 0.3, acpl: 45, acplSd: 25, cv: 0.9, cvSd: 0.35, corr: 0.3, corrSd: 0.3 },
  /** Weights of the combined score (root of the weighted sum of squared positive z-scores). */
  weights: { match: 1, hard: 1, acpl: 0.6, cv: 0.4, corr: 0.4, blur: 0.5 } as Record<string, number>,
} as const;

/** The engine's view of one position: best move and score for the side to move, at full depth and from a short search. */
export interface PlyEval { best: string | null; cp: number; shallowBest: string | null; shallowCp: number; legal: number }
/** What the player's page reported about one of their moves. All optional; a move with none is recorded as "none sent". */
export interface MoveSignal { blurMs?: number; blurs?: number; foreign?: number; untrusted?: boolean; automation?: boolean; engineTab?: boolean }
export interface SideFlags { untrusted: number; automation: number; engineTab: number; foreign: number; noClient: number }
export interface SideReport {
  moves: number; analysed: number; matches: number; hard: number; hardMatches: number; cplSum: number; accuracy: number | null;
  timeCv: number | null; timeCorr: number | null; blurred: number; blurredMatches: number; flags: SideFlags;
  perMove: [ply: number, played: string, best: string | null, cpl: number, hard: 0 | 1, ms: number | null][];
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
/** Winning chances (0 to 100) from a score in centipawns, as Lichess computes them. */
export const winPercent = (cp: number) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
/** Accuracy of one move (0 to 100) from the winning chances before and after it (Lichess's published formula). */
export const moveAccuracy = (before: number, after: number) => after >= before ? 100 : clamp(103.1668 * Math.exp(-0.04354 * (before - after)) - 3.1669, 0, 100);

function ranks(xs: number[]): number[] {
  const order = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length);
  for (let i = 0; i < order.length;) {
    let j = i; while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    for (let k = i; k <= j; k++) r[order[k]![1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}
/** Spearman rank correlation, or null if either side has no spread or there are fewer than 8 pairs. */
export function spearman(a: number[], b: number[]): number | null {
  if (a.length < 8 || a.length !== b.length) return null;
  const ra = ranks(a), rb = ranks(b), n = a.length;
  const ma = ra.reduce((s, x) => s + x, 0) / n, mb = rb.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i]! - ma) * (rb[i]! - mb); da += (ra[i]! - ma) ** 2; db += (rb[i]! - mb) ** 2; }
  return da === 0 || db === 0 ? null : num / Math.sqrt(da * db);
}
function cv(xs: number[]): number | null {
  if (xs.length < 8) return null;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  if (m <= 0) return null;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)) / m;
}

/**
 * One player's numbers for one game. evals[i] is the position before ply i, for i = 0 .. moves.length (the last is the final
 * position; its `legal` is 0 if the game ended there, with cp set from the rules: mated -capCp, otherwise 0). `firstSide` is the
 * side to move in the start position.
 */
export function sideReport(moves: string[], evals: PlyEval[], times: (number | null)[], signals: (MoveSignal | null)[], side: 'white' | 'black', firstSide: 'white' | 'black'): SideReport {
  if (evals.length !== moves.length + 1) throw new Error(`need ${moves.length + 1} evaluations, got ${evals.length}`);
  const F = FAIRPLAY, cap = (x: number) => clamp(x, -F.capCp, F.capCp);
  const r: SideReport = { moves: 0, analysed: 0, matches: 0, hard: 0, hardMatches: 0, cplSum: 0, accuracy: null, timeCv: null, timeCorr: null, blurred: 0, blurredMatches: 0,
    flags: { untrusted: 0, automation: 0, engineTab: 0, foreign: 0, noClient: 0 }, perMove: [] };
  const acc: number[] = [], tms: number[] = [], diffs: number[] = [];
  const mine = (ply: number) => (ply % 2 === 0) === (side === firstSide);
  for (let i = 0; i < moves.length; i++) {
    if (!mine(i)) continue;
    r.moves++;
    const sig = signals[i] ?? null;
    if (!sig) r.flags.noClient++;
    else {
      if (sig.untrusted) r.flags.untrusted++;
      if (sig.automation) r.flags.automation++;
      if (sig.engineTab) r.flags.engineTab++;
      if (sig.foreign) r.flags.foreign += sig.foreign;
    }
    const e = evals[i]!, after = evals[i + 1]!;
    const before = cap(e.cp), now = cap(-after.cp); // the next position is scored for the opponent
    if (i < F.openingPlies || e.legal <= 1 || Math.abs(before) > F.decidedCp || e.best === null) continue;
    const played = moves[i]!, match = played === e.best;
    const hard = e.shallowBest !== e.best || Math.abs(e.cp - e.shallowCp) >= F.hardGapCp;
    const cpl = Math.max(0, before - now);
    r.analysed++; r.cplSum += cpl;
    if (match) r.matches++;
    if (hard) { r.hard++; if (match) r.hardMatches++; }
    acc.push(moveAccuracy(winPercent(before), winPercent(now)));
    const ms = times[i] ?? null;
    if (ms != null) { tms.push(ms); diffs.push(Math.abs(e.cp - e.shallowCp) + (e.shallowBest !== e.best ? 80 : 0) + Math.min(40, e.legal)); }
    if (sig?.blurMs && sig.blurMs >= 1000) { r.blurred++; if (match) r.blurredMatches++; }
    r.perMove.push([i, played, e.best, Math.round(cpl), hard ? 1 : 0, ms]);
  }
  if (acc.length) r.accuracy = Math.round(acc.reduce((s, x) => s + x, 0) / acc.length * 10) / 10;
  r.timeCv = cv(tms); r.timeCorr = spearman(tms, diffs);
  return r;
}

/** The parts of a stored report that the assessment uses. */
export interface ReportRow {
  rating: number; analysed: number; matches: number; hard: number; hardMatches: number; cplSum: number;
  timeCv: number | null; timeCorr: number | null; blurred: number; blurredMatches: number; flags: Partial<SideFlags>;
}
export interface Baseline { match: number; hard: number; acpl: number; acplSd: number; cv: number; cvSd: number; corr: number; corrSd: number; moves: number; games: number; defaults: string[] }

function meanSd(xs: number[]): [number, number] | null {
  if (xs.length < 2) return null;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return [m, Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1))];
}

/**
 * What honest play looks like near a rating, from other accounts' reports (the caller leaves out the account being assessed and
 * closed accounts). Uses the band of ratings around it if it has enough moves, else every report, and shrinks rates towards the
 * defaults by priorMoves. Spreads come from per-game values; with too few games the defaults are used and named.
 */
export function baseline(rows: ReportRow[], rating: number): Baseline {
  const F = FAIRPLAY, D = F.defaults;
  const near = rows.filter(r => Math.abs(r.rating - rating) <= F.band);
  const use = near.reduce((s, r) => s + r.analysed, 0) >= F.minBandMoves ? near : rows;
  const n = use.reduce((s, r) => s + r.analysed, 0), k = use.reduce((s, r) => s + r.matches, 0);
  const hn = use.reduce((s, r) => s + r.hard, 0), hk = use.reduce((s, r) => s + r.hardMatches, 0);
  const defaults: string[] = [];
  if (n < F.minBandMoves) defaults.push('first-choice rates');
  const per = (f: (r: ReportRow) => number | null) => use.filter(r => r.analysed > 0).map(f).filter((x): x is number => x !== null);
  const spread = (name: string, xs: number[], m: number, sd: number): [number, number] => {
    const s = xs.length >= F.minBandGames ? meanSd(xs) : null;
    if (!s || s[1] <= 0) { defaults.push(name); return [m, sd]; }
    return s;
  };
  const [acpl, acplSd] = spread('centipawn loss', per(r => r.cplSum / r.analysed), D.acpl, D.acplSd);
  const [cvm, cvSd] = spread('time spread', per(r => r.timeCv), D.cv, D.cvSd);
  const [corr, corrSd] = spread('time and difficulty', per(r => r.timeCorr), D.corr, D.corrSd);
  return {
    match: (k + F.priorMoves * D.match) / (n + F.priorMoves), hard: (hk + F.priorMoves * D.hard) / (hn + F.priorMoves),
    acpl, acplSd, cv: cvm, cvSd, corr, corrSd, moves: n, games: use.length, defaults,
  };
}

export interface Assessment {
  games: number; analysed: number; matchRate: number | null; expectedMatch: number; hardRate: number | null; expectedHard: number;
  acpl: number | null; z: Record<'match' | 'hard' | 'acpl' | 'cv' | 'corr' | 'blur', number | null>;
  combined: number; flags: SideFlags; reasons: string[]; review: boolean; baseline: Baseline;
}

/** Binomial z-score of k successes in n against rate p, with the design effect. */
const zRate = (k: number, n: number, p: number) => n > 0 ? (k - n * p) / Math.sqrt(n * p * (1 - p) * FAIRPLAY.designEffect) : null;
/** z-score of a mean of per-game values being lower than the baseline mean. */
const zLow = (xs: number[], m: number, sd: number) => xs.length ? (m - xs.reduce((s, x) => s + x, 0) / xs.length) / (sd / Math.sqrt(xs.length)) : null;

/** An account's evidence over its recent reports (newest first, at most maxGames used) against a baseline. */
export function assess(reports: ReportRow[], base: Baseline): Assessment {
  const F = FAIRPLAY;
  const rs = reports.slice(0, F.maxGames).filter(r => r.analysed > 0 || Object.values(r.flags).some(Boolean));
  const sum = (f: (r: ReportRow) => number) => rs.reduce((s, r) => s + f(r), 0);
  const n = sum(r => r.analysed), k = sum(r => r.matches), hn = sum(r => r.hard), hk = sum(r => r.hardMatches);
  const flags: SideFlags = { untrusted: 0, automation: 0, engineTab: 0, foreign: 0, noClient: 0 };
  for (const r of rs) for (const key of Object.keys(flags) as (keyof SideFlags)[]) flags[key] += r.flags[key] ?? 0;
  const analysed = rs.filter(r => r.analysed > 0);
  const z: Assessment['z'] = {
    match: zRate(k, n, base.match), hard: zRate(hk, hn, base.hard),
    acpl: zLow(analysed.map(r => r.cplSum / r.analysed), base.acpl, base.acplSd),
    cv: zLow(rs.map(r => r.timeCv).filter((x): x is number => x !== null), base.cv, base.cvSd),
    corr: zLow(rs.map(r => r.timeCorr).filter((x): x is number => x !== null), base.corr, base.corrSd),
    blur: null,
  };
  // Moves after losing focus against the player's own other moves: a two-proportion z-score.
  const bn = sum(r => r.blurred), bk = sum(r => r.blurredMatches), on = n - bn, ok = k - bk;
  if (bn >= 5 && on >= 5) {
    const p = (bk + ok) / (bn + on), se = Math.sqrt(p * (1 - p) * (1 / bn + 1 / on) * F.designEffect);
    z.blur = se > 0 ? (bk / bn - ok / on) / se : null;
  }
  for (const key of Object.keys(z) as (keyof typeof z)[]) if (z[key] !== null) z[key] = Math.round(z[key]! * 100) / 100;
  const pos = (x: number | null) => Math.max(0, x ?? 0);
  const wsum = Object.values(F.weights).reduce((s, w) => s + w, 0);
  const combined = Math.round(Math.sqrt(Object.entries(F.weights).reduce((s, [key, w]) => s + w * pos(z[key as keyof typeof z]) ** 2, 0) * (Object.keys(F.weights).length / wsum)) * 100) / 100;

  const reasons: string[] = [];
  const enough = n >= F.minMoves;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  if (z.match !== null && z.match >= 2) reasons.push(`Engine first choice in ${pct(k / n)} of ${n} analysed moves; players near ${Math.round(rs[0]?.rating ?? 0)} average ${pct(base.match)} (z ${z.match}).`);
  if (z.hard !== null && z.hard >= 2) reasons.push(`On hard positions, first choice in ${pct(hk / hn)} of ${hn}; expected ${pct(base.hard)} (z ${z.hard}).`);
  if (z.acpl !== null && z.acpl >= 2) reasons.push(`Average centipawn loss ${Math.round(sum(r => r.cplSum) / Math.max(1, n))}, against ${Math.round(base.acpl)} near this rating (z ${z.acpl}).`);
  if (z.cv !== null && z.cv >= 2) reasons.push(`Think times unusually even from move to move (z ${z.cv}).`);
  if (z.corr !== null && z.corr >= 2) reasons.push(`Think time does not follow how hard the position was (z ${z.corr}).`);
  if (z.blur !== null && z.blur >= 2) reasons.push(`Moves made after the page lost focus matched the engine more often than the player's other moves (z ${z.blur}).`);
  if (flags.automation) reasons.push(`The page reported browser automation on ${flags.automation} move${flags.automation === 1 ? '' : 's'}.`);
  if (flags.untrusted) reasons.push(`The page reported ${flags.untrusted} move${flags.untrusted === 1 ? '' : 's'} made by a script, not a person's click or key.`);
  if (flags.engineTab) reasons.push(`The site's own engines were running in another tab during ${flags.engineTab} move${flags.engineTab === 1 ? '' : 's'}.`);
  if (base.defaults.length) reasons.push(`Baseline uses default values for: ${base.defaults.join(', ')} (not enough games on this site yet).`);
  const statistical = enough && ((z.match ?? 0) >= F.reviewMatchZ || (combined >= F.reviewCombined && Math.max(z.match ?? 0, z.hard ?? 0) >= F.supportingZ));
  const review = statistical || flags.automation > 0 || flags.untrusted >= 3;
  return { games: rs.length, analysed: n, matchRate: n ? k / n : null, expectedMatch: base.match, hardRate: hn ? hk / hn : null, expectedHard: base.hard,
    acpl: n ? sum(r => r.cplSum) / n : null, z, combined, flags, reasons, review, baseline: base };
}

/** Results against expectation, for context only: z of the score over the expected score of the games played. */
export function resultsContext(games: { score: number; expected: number }[]) {
  if (!games.length) return null;
  const s = games.reduce((a, g) => a + g.score, 0), e = games.reduce((a, g) => a + g.expected, 0);
  const v = games.reduce((a, g) => a + g.expected * (1 - g.expected), 0);
  return { games: games.length, score: s, expected: Math.round(e * 10) / 10, z: v > 0 ? Math.round((s - e) / Math.sqrt(v) * 100) / 100 : null };
}
