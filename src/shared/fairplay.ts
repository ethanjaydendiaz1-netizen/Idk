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
  defaults: { match: 0.45, hard: 0.3, acpl: 45, acplSd: 25, cv: 0.9, cvSd: 0.35, corr: 0.3, corrSd: 0.3, perfect: 0.03, instant: 0.05 },
  /** Weights of the combined score (root of the weighted sum of squared positive z-scores). */
  weights: { match: 1, hard: 1, acpl: 0.6, cv: 0.4, corr: 0.4, blur: 0.5, streak: 0.6, perfect: 0.5, instant: 0.6, jump: 0.5 } as Record<string, number>,
  /** A near-perfect game: at least this many analysed moves at this accuracy or better. */
  perfectMoves: 20, perfectAccuracy: 97,
  /** A hard position answered with the engine's move within this many milliseconds of server time. */
  instantMs: 1500,
  /** Sudden improvement: the newest games compared with the older ones, when there are this many of each. */
  jumpRecent: 10,
  /** Prior weight (games, moves) shrinking the near-perfect and instant rates toward their defaults. */
  priorGames: 30,
} as const;

/** The engine's view of one position: best move and score for the side to move, at full depth and from a short search. */
export interface PlyEval { best: string | null; cp: number; shallowBest: string | null; shallowCp: number; legal: number }
/** What the player's page reported about one of their moves. All optional; a move with none is recorded as "none sent". */
export interface MoveSignal { blurMs?: number; blurs?: number; foreign?: number; untrusted?: boolean; automation?: boolean; engineTab?: boolean; tamper?: number }
export interface SideFlags { untrusted: number; automation: number; engineTab: number; foreign: number; noClient: number; tamper?: number }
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
      if (sig.tamper) r.flags.tamper = (r.flags.tamper ?? 0) + 1;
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
  /** Optional: the game's accuracy and per-move list, for streaks, near-perfect games and instant answers. */
  accuracy?: number | null; perMove?: SideReport['perMove'];
}
export interface Baseline { match: number; hard: number; acpl: number; acplSd: number; cv: number; cvSd: number; corr: number; corrSd: number; perfect: number; instant: number; moves: number; games: number; defaults: string[] }

/** Per-report figures derived from the per-move list: longest run of engine moves, and fast engine answers on hard positions. */
export function derived(r: ReportRow) {
  let streak = 0, run = 0, hardTimed = 0, instant = 0;
  for (const [, played, best, , hard, ms] of r.perMove ?? []) {
    const match = played === best;
    run = match ? run + 1 : 0; streak = Math.max(streak, run);
    if (hard && ms != null) { hardTimed++; if (match && ms < FAIRPLAY.instantMs) instant++; }
  }
  const perfect = r.analysed >= FAIRPLAY.perfectMoves && (r.accuracy ?? 0) >= FAIRPLAY.perfectAccuracy;
  return { streak, hardTimed, instant, perfect };
}

/** Upper-tail normal quantile: the z with P(Z > z) = p (Acklam's approximation, about 1e-9 relative error). */
export function zOfTail(p: number): number {
  if (p >= 0.5) return 0;
  const q = Math.max(p, 1e-300);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const t = Math.sqrt(-2 * Math.log(q));
  return -(((((c[0]! * t + c[1]!) * t + c[2]!) * t + c[3]!) * t + c[4]!) * t + c[5]!) / ((((d[0]! * t + d[1]!) * t + d[2]!) * t + d[3]!) * t + 1);
}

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
  // Near-perfect games and instant hard answers, shrunk toward the defaults (these need per-move lists).
  const withMoves = use.filter(r => r.perMove);
  const eligible = withMoves.filter(r => r.analysed >= F.perfectMoves), d = withMoves.map(derived);
  const perfectK = eligible.filter(r => derived(r).perfect).length;
  const hardTimed = d.reduce((s, x) => s + x.hardTimed, 0), instantK = d.reduce((s, x) => s + x.instant, 0);
  return {
    match: (k + F.priorMoves * D.match) / (n + F.priorMoves), hard: (hk + F.priorMoves * D.hard) / (hn + F.priorMoves),
    acpl, acplSd, cv: cvm, cvSd, corr, corrSd,
    perfect: (perfectK + F.priorGames * D.perfect) / (eligible.length + F.priorGames),
    instant: (instantK + F.priorMoves * D.instant) / (hardTimed + F.priorMoves),
    moves: n, games: use.length, defaults,
  };
}

export interface Assessment {
  games: number; analysed: number; matchRate: number | null; expectedMatch: number; hardRate: number | null; expectedHard: number;
  acpl: number | null; z: Record<'match' | 'hard' | 'acpl' | 'cv' | 'corr' | 'blur' | 'streak' | 'perfect' | 'instant' | 'jump', number | null>;
  streak: number; perfectGames: number; instant: number;
  combined: number; flags: SideFlags; reasons: string[]; review: boolean; baseline: Baseline;
}

/** Binomial z-score of k successes in n against rate p, with the design effect. */
const zRate = (k: number, n: number, p: number) => n > 0 ? (k - n * p) / Math.sqrt(n * p * (1 - p) * FAIRPLAY.designEffect) : null;
/** z-score of a mean of per-game values being lower than the baseline mean. */
const analysedRs = (rs: ReportRow[]) => ({ n: rs.reduce((s, r) => s + r.analysed, 0), k: rs.reduce((s, r) => s + r.matches, 0) });
const zLow = (xs: number[], m: number, sd: number) => xs.length ? (m - xs.reduce((s, x) => s + x, 0) / xs.length) / (sd / Math.sqrt(xs.length)) : null;

/** An account's evidence over its recent reports (newest first, at most maxGames used) against a baseline. */
export function assess(reports: ReportRow[], base: Baseline): Assessment {
  const F = FAIRPLAY;
  const rs = reports.slice(0, F.maxGames).filter(r => r.analysed > 0 || Object.values(r.flags).some(Boolean));
  const sum = (f: (r: ReportRow) => number) => rs.reduce((s, r) => s + f(r), 0);
  const n = sum(r => r.analysed), k = sum(r => r.matches), hn = sum(r => r.hard), hk = sum(r => r.hardMatches);
  const flags: SideFlags = { untrusted: 0, automation: 0, engineTab: 0, foreign: 0, noClient: 0, tamper: 0 };
  for (const r of rs) for (const key of Object.keys(flags) as (keyof SideFlags)[]) flags[key] += r.flags[key] ?? 0;
  const analysed = rs.filter(r => r.analysed > 0);
  const z: Assessment['z'] = {
    match: zRate(k, n, base.match), hard: zRate(hk, hn, base.hard),
    acpl: zLow(analysed.map(r => r.cplSum / r.analysed), base.acpl, base.acplSd),
    cv: zLow(rs.map(r => r.timeCv).filter((x): x is number => x !== null), base.cv, base.cvSd),
    corr: zLow(rs.map(r => r.timeCorr).filter((x): x is number => x !== null), base.corr, base.corrSd),
    blur: null, streak: null, perfect: null, instant: null, jump: null,
  };
  // Longest run of engine moves in one game: how unlikely, for a player who matches at the baseline rate (raised by a quarter,
  // since moves in one game hang together), to have a run that long in that many moves; corrected for the number of games.
  const withMoves = rs.filter(r => r.perMove && r.perMove.length);
  const der = withMoves.map(r => ({ r, d: derived(r) }));
  const pr = Math.min(0.9, base.match * 1.25);
  let minP = 1, streak = 0;
  for (const { r, d } of der) {
    streak = Math.max(streak, d.streak);
    if (d.streak < 6) continue;
    const mu = pr ** d.streak * (1 + Math.max(0, r.perMove!.length - d.streak) * (1 - pr));
    minP = Math.min(minP, 1 - Math.exp(-mu));
  }
  if (der.length) z.streak = zOfTail(Math.min(1, minP * der.length));
  // Near-perfect games, against how often players near this rating have one.
  const eligible = der.filter(x => x.r.analysed >= F.perfectMoves), perfectGames = eligible.filter(x => x.d.perfect).length;
  if (eligible.length >= 3) z.perfect = zRate(perfectGames, eligible.length, base.perfect);
  // Engine moves found within 1.5 s on hard positions: people rarely solve those at once; a relay from another device with
  // pre-moves, or a script, does.
  const hardTimed = der.reduce((s, x) => s + x.d.hardTimed, 0), instant = der.reduce((s, x) => s + x.d.instant, 0);
  if (hardTimed >= 10) z.instant = zRate(instant, hardTimed, base.instant);
  // Sudden improvement: the newest games against the account's own older ones (a borrowed or newly assisted account).
  const recent = analysedRs(rs.slice(0, F.jumpRecent)), older = analysedRs(rs.slice(F.jumpRecent));
  if (recent.n >= 100 && older.n >= 100) {
    const p = (recent.k + older.k) / (recent.n + older.n), se = Math.sqrt(p * (1 - p) * (1 / recent.n + 1 / older.n) * F.designEffect);
    z.jump = se > 0 ? (recent.k / recent.n - older.k / older.n) / se : null;
  }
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
  if (z.streak !== null && z.streak >= 2) reasons.push(`A run of ${streak} engine first choices in a row in one game, unlikely at this level (z ${z.streak}).`);
  if (z.perfect !== null && z.perfect >= 2) reasons.push(`${perfectGames} near-perfect game${perfectGames === 1 ? '' : 's'} (accuracy ${F.perfectAccuracy}+ over ${F.perfectMoves}+ moves); players near this rating have one in ${Math.round(1 / base.perfect)} (z ${z.perfect}).`);
  if (z.instant !== null && z.instant >= 2) reasons.push(`${instant} hard positions answered with the engine’s move in under ${F.instantMs / 1000} s (z ${z.instant}).`);
  if (z.jump !== null && z.jump >= 2) reasons.push(`Engine first choices rose sharply in the last ${F.jumpRecent} games compared with the account’s earlier games (z ${z.jump}).`);
  if (flags.automation) reasons.push(`The page reported browser automation on ${flags.automation} move${flags.automation === 1 ? '' : 's'}.`);
  if (flags.untrusted) reasons.push(`The page reported ${flags.untrusted} move${flags.untrusted === 1 ? '' : 's'} made by a script, not a person's click or key.`);
  if (flags.tamper) reasons.push(`The page reported a modified page (patched browser functions, a userscript manager or a script the site did not serve) on ${flags.tamper} move${flags.tamper === 1 ? '' : 's'}.`);
  if (flags.engineTab) reasons.push(`The site's own engines were running in another tab during ${flags.engineTab} move${flags.engineTab === 1 ? '' : 's'}.`);
  if (base.defaults.length) reasons.push(`Baseline uses default values for: ${base.defaults.join(', ')} (not enough games on this site yet).`);
  const statistical = enough && ((z.match ?? 0) >= F.reviewMatchZ || (combined >= F.reviewCombined && Math.max(z.match ?? 0, z.hard ?? 0) >= F.supportingZ));
  // A modified page alone is not enough (some ordinary extensions wrap functions); with supporting statistics it opens a case.
  const tampered = (flags.tamper ?? 0) >= 3 && Math.max(z.match ?? 0, z.hard ?? 0) >= 2;
  const review = statistical || flags.automation > 0 || flags.untrusted >= 3 || tampered;
  return { games: rs.length, analysed: n, matchRate: n ? k / n : null, expectedMatch: base.match, hardRate: hn ? hk / hn : null, expectedHard: base.hard,
    acpl: n ? sum(r => r.cplSum) / n : null, z, combined, flags, reasons, review, baseline: base, streak, perfectGames, instant };
}

/** Results against expectation, for context only: z of the score over the expected score of the games played. */
export function resultsContext(games: { score: number; expected: number }[]) {
  if (!games.length) return null;
  const s = games.reduce((a, g) => a + g.score, 0), e = games.reduce((a, g) => a + g.expected, 0);
  const v = games.reduce((a, g) => a + g.expected * (1 - g.expected), 0);
  return { games: games.length, score: s, expected: Math.round(e * 10) / 10, z: v > 0 ? Math.round((s - e) / Math.sqrt(v) * 100) / 100 : null };
}
