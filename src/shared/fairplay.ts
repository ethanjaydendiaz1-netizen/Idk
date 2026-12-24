// Fair play: whether a player's moves are like those of people with their rating. Two halves, both pure functions:
//
//  - sideReport: one player's numbers in one game, from an engine's evaluation of every position (computed by the owner's
//    analysis run, src/train/commands.ts "fairplay"), the server's move times and what the player's page reported.
//  - assess: an account's evidence over its recent analysed games.
//
// The question asked of every move that counts (not in the opening, not forced, the game not already decided) is how likely a
// person of this rating was to find it here. src/shared/fairplay-model.ts answers it from real games: an obvious recapture says
// nothing, a move few people find says a lot. Two tests add the moves up:
//  - the engine test weighs each move by how much better an engine does there than people do;
//  - the loss test compares the winning chances given away with what people of this rating give away.
// Their average, the engine test counting double, finds an engine used on many moves. One used only when it matters is lost in that average, so the engine test is
// also made on the critical moves alone. The score is the more unusual of the two, allowing for having looked twice: about one
// honest account in 700 is above 3. How far honest people stray from their rating, and how well a newcomer's rating is known,
// are part of that.
//
// Think times, long runs of engine moves and near-perfect games are shown to the reviewer but not scored: on real accounts they
// did not tell closed accounts from others (docs/FAIR_PLAY.md). Results and possible rating manipulation are context too.
// Nothing here closes an account: the score only opens a case for the administrator.
import { expected, measuredWith, MEASURED, winChance } from './fairplay-model.ts';

export const FAIRPLAY = {
  /** Plies from the start that are not analysed (book moves say nothing). */
  openingPlies: 10,
  /** A position already this far ahead or behind, in centipawns, is not analysed. */
  decidedCp: 400,
  /** Evaluations are capped here, so one blunder in a lost position does not swamp the average. */
  capCp: 1000,
  /** Fewer scored moves than this, over all recent games, and no case opens on statistics alone. */
  minMoves: 60,
  /** How much the engine test counts against the loss test in the average. It tells an engine from people better. */
  engineWeight: 2,
  /** Fewer critical moves than this, and they are not tested alone. */
  minCritical: 20,
  /** Games used for an account's assessment, newest first. */
  maxGames: 50,
  /** Opens a case: the score alone, or a lower score with something else that points the same way. */
  reviewScore: 3, supportedScore: 2.5,
  /** From here on the statistics are strong by themselves. Below it they are a reason to look, not a finding. */
  strongScore: 5,
  /** What counts as pointing the same way: play that changed, or that is better after leaving the page. */
  supportZ: 3,
  /** A case cleared by the administrator reopens only when the score rises this much above the cleared score. */
  reopenMargin: 1.5,
  /** A near-perfect game: at least this many analysed moves at this accuracy or better. */
  perfectMoves: 20, perfectAccuracy: 97,
  /** A hard position answered with the engine's move within this many milliseconds of server time. */
  instantMs: 1500,
  /** Sudden change: this many of the newest games compared with the older ones, when each part has enough moves. */
  recentGames: 10, recentMoves: 100,
  /** The site's own rating scale: how far it is likely to differ from the measured one, the most it may, and the most one account can say about it, in standard deviations. */
  shiftSd: 200, maxShift: 500, shiftPull: 1.25,
} as const;

/** The engine's view of one position: best move and score for the side to move, at full depth and from a short search. */
export interface PlyEval { best: string | null; cp: number; /** The second-best move's score, if there is one. */ second?: number | null; shallowBest: string | null; shallowCp: number; legal: number }
/** What the player's page reported about one of their moves. All optional; a move with none is recorded as "none sent". */
export interface MoveSignal { blurMs?: number; blurs?: number; foreign?: number; untrusted?: boolean; automation?: boolean; engineTab?: boolean; tamper?: number }
export interface SideFlags { untrusted: number; automation: number; engineTab: number; foreign: number; noClient: number; tamper?: number }
export interface SideReport {
  moves: number; analysed: number; matches: number; hard: number; hardMatches: number; cplSum: number; accuracy: number | null;
  timeCv: number | null; timeCorr: number | null; blurred: number; blurredMatches: number; flags: SideFlags;
  perMove: PerMove[];
}
/**
 * One analysed move. The last three are the score for the player before the move, how much better the best move is than the next
 * (null when the engine could not say), and the number of legal moves; reports from before they were kept do not have them.
 */
export type PerMove = [ply: number, played: string, best: string | null, cpl: number, hard: 0 | 1, ms: number | null, cp?: number, gap?: number | null, legal?: number];

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
/** Winning chances (0 to 100) from a score in centipawns, as Lichess computes them. */
export const winPercent = (cp: number) => 100 * winChance(cp);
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
    const hard = e.shallowBest !== e.best;
    const cpl = Math.max(0, before - now);
    r.analysed++; r.cplSum += cpl;
    if (match) r.matches++;
    if (hard) { r.hard++; if (match) r.hardMatches++; }
    acc.push(moveAccuracy(winPercent(before), winPercent(now)));
    const ms = times[i] ?? null;
    if (ms != null) { tms.push(ms); diffs.push(Math.abs(e.cp - e.shallowCp) + (e.shallowBest !== e.best ? 80 : 0) + Math.min(40, e.legal)); }
    if (sig?.blurMs && sig.blurMs >= 1000) { r.blurred++; if (match) r.blurredMatches++; }
    const gap = e.second === undefined ? null : e.second === null ? F.capCp : Math.round(clamp(before - cap(e.second), 0, F.capCp));
    r.perMove.push([i, played, e.best, Math.round(cpl), hard ? 1 : 0, ms, Math.round(before), gap, e.legal]);
  }
  if (acc.length) r.accuracy = Math.round(acc.reduce((s, x) => s + x, 0) / acc.length * 10) / 10;
  r.timeCv = cv(tms); r.timeCorr = spearman(tms, diffs);
  return r;
}

/** The parts of a stored report that the assessment uses. */
export interface ReportRow {
  id?: string; account?: string; rating: number; engine: string; analysed: number; accuracy: number | null;
  timeCv: number | null; timeCorr: number | null; flags: Partial<SideFlags>; perMove: PerMove[];
  /** Plies made after the page had lost focus for a second or more, as the page reported it. */
  awayPlies?: number[];
}

/** Longest run of engine moves, fast engine answers on hard positions, and whether the game was near-perfect. */
export function derived(r: Pick<ReportRow, 'perMove' | 'analysed' | 'accuracy'>) {
  let streak = 0, run = 0, hardTimed = 0, instant = 0;
  for (const [, played, best, , hard, ms] of r.perMove) {
    const match = played === best;
    run = match ? run + 1 : 0; streak = Math.max(streak, run);
    if (hard && ms != null) { hardTimed++; if (match && ms < FAIRPLAY.instantMs) instant++; }
  }
  return { streak, hardTimed, instant, perfect: r.analysed >= FAIRPLAY.perfectMoves && (r.accuracy ?? 0) >= FAIRPLAY.perfectAccuracy };
}

/** Whether a report can be scored: made with the measured engine and limits, by a version that kept each move's difficulty. */
export const scorable = (r: Pick<ReportRow, 'engine' | 'perMove'>) => measuredWith(r.engine) && r.perMove.length > 0 && r.perMove.every(m => m[6] !== undefined && m[7] != null && m[8] !== undefined);

/** Sums over moves for the tests: what happened less what was expected, what the model expects that to vary by, and how it moves with rating. */
interface Sum { d: number; v: number; slope: number }
const zero = (): Sum => ({ d: 0, v: 0, slope: 0 });
const add = (a: Sum, b: Sum): Sum => ({ d: a.d + b.d, v: a.v + b.v, slope: a.slope + b.slope });
interface Tally { moves: number; hits: number; expectedHits: number; hard: number; hardHits: number; expectedHard: number; lost: number; expectedLost: number; critical: number; criticalHits: number; expectedCritical: number; match: Sum; engine: Sum; loss: Sum; crit: Sum }
const empty = (): Tally => ({ moves: 0, hits: 0, expectedHits: 0, hard: 0, hardHits: 0, expectedHard: 0, lost: 0, expectedLost: 0, critical: 0, criticalHits: 0, expectedCritical: 0, match: zero(), engine: zero(), loss: zero(), crit: zero() });

function count(t: Tally, m: PerMove, rating: number) {
  const [, played, best, cpl, hard] = m, cp = m[6]!, hit = played === best ? 1 : 0;
  const x = expected(rating, { cp, gap: m[7]!, hard: hard === 1, legal: m[8]! }), p = x.match, pq = p * (1 - p);
  const lost = Math.max(0, winChance(cp) - winChance(cp - cpl)), w = (x.engine - p) / pq;
  t.moves++; t.hits += hit; t.expectedHits += p; t.lost += lost; t.expectedLost += x.loss;
  if (hard) { t.hard++; t.hardHits += hit; t.expectedHard += p; }
  t.match = add(t.match, { d: hit - p, v: pq, slope: x.perPoint.match });
  const engine = { d: w * (hit - p), v: w * w * pq, slope: w * x.perPoint.match };
  t.engine = add(t.engine, engine);
  if (p <= MEASURED.critical.chance && m[7]! >= MEASURED.critical.gap) { t.critical++; t.criticalHits += hit; t.expectedCritical += p; t.crit = add(t.crit, engine); }
  t.loss = add(t.loss, { d: x.loss - lost, v: x.loss, slope: x.perPoint.loss });
}
const merge = (ts: Tally[]): Tally => ts.reduce((a, b) => ({ moves: a.moves + b.moves, hits: a.hits + b.hits, expectedHits: a.expectedHits + b.expectedHits, hard: a.hard + b.hard, hardHits: a.hardHits + b.hardHits,
  expectedHard: a.expectedHard + b.expectedHard, lost: a.lost + b.lost, expectedLost: a.expectedLost + b.expectedLost,
  critical: a.critical + b.critical, criticalHits: a.criticalHits + b.criticalHits, expectedCritical: a.expectedCritical + b.expectedCritical, match: add(a.match, b.match), engine: add(a.engine, b.engine), loss: add(a.loss, b.loss), crit: add(a.crit, b.crit) }), empty());

/** Standard score of a sum: its spread among honest accounts, and how well this player's rating is known. */
const zOf = (s: Sum, [phi, tau2]: readonly [number, number], deviation: number) => s.v > 0 ? s.d / Math.sqrt(phi * s.v + tau2 * s.v ** 2 + (deviation * s.slope) ** 2) : 0;
function scores(t: Tally, deviation: number) {
  const S = MEASURED.spread, W = FAIRPLAY.engineWeight, match = zOf(t.match, S.match, deviation), engine = zOf(t.engine, S.engine, deviation), loss = zOf(t.loss, S.loss, deviation);
  return { match, engine, loss, average: (W * engine + loss) / Math.sqrt(W * W + 1 + 2 * W * MEASURED.correlation), critical: t.critical >= FAIRPLAY.minCritical ? zOf(t.crit, S.critical, deviation) : null };
}
/** The more unusual of the two views of an account, allowing for having looked twice. Nothing unusual is 0. */
const scoreOf = (s: { average: number; critical: number | null }) => s.critical === null ? Math.max(0, s.average) : zOfTail(2 * tail(Math.max(s.average, s.critical)));
/** Whether two sets of moves by one player are of one standard, each compared with what was expected of it. */
function difference(a: Sum, b: Sum): number | null {
  return a.v > 0 && b.v > 0 ? (a.d / a.v - b.d / b.v) / Math.sqrt(MEASURED.spread.engine[0] * (1 / a.v + 1 / b.v)) : null;
}

/** Upper tail of the standard normal distribution, P(Z > z) (Abramowitz and Stegun 26.2.17, relative error small enough for a score). */
export function tail(z: number): number {
  if (z < 0) return 1 - tail(-z);
  const t = 1 / (1 + 0.2316419 * z);
  return Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
}
/** Upper-tail normal quantile: the z with P(Z > z) = p (the tail branch of Acklam's approximation; accurate to about 1e-4 up to p = 0.5). */
export function zOfTail(p: number): number {
  if (p >= 0.5) return 0;
  const q = Math.max(p, 1e-300);
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const t = Math.sqrt(-2 * Math.log(q));
  return -(((((c[0]! * t + c[1]!) * t + c[2]!) * t + c[3]!) * t + c[4]!) * t + c[5]!) / ((((d[0]! * t + d[1]!) * t + d[2]!) * t + d[3]!) * t + 1);
}

/** How this site's ratings compare with the measured scale: the rating points to add to them, and the accounts that say so. */
export interface SiteScale { shift: number; accounts: number }
/**
 * Estimated from other accounts' reports. Every account counts once and with a limited pull, however far from the rest it is: a
 * few engine users must not be able to move the scale that everyone, they included, is judged by.
 */
export function siteScale(rows: ReportRow[]): SiteScale {
  const F = FAIRPLAY, by = new Map<string, ReportRow[]>();
  for (const r of rows) if (scorable(r)) { const k = r.account ?? ''; by.set(k, [...by.get(k) ?? [], r]); }
  let shift = 0;
  for (let step = 0; step < 8; step++) {
    let d = -shift / F.shiftSd ** 2, info = 1 / F.shiftSd ** 2;
    for (const rs of by.values()) {
      const t = empty();
      for (const r of rs) for (const m of r.perMove) count(t, m, r.rating + shift);
      const [phi, tau2] = MEASURED.spread.match, sd = Math.sqrt(phi * t.match.v + tau2 * t.match.v ** 2), pull = t.match.slope / sd;
      d += pull * clamp(t.match.d / sd, -F.shiftPull, F.shiftPull); info += pull * pull;
    }
    const next = clamp(shift + d / info, -F.maxShift, F.maxShift), done = Math.abs(next - shift) < 0.5;
    shift = next;
    if (done) break;
  }
  return { shift: Math.round(shift), accounts: by.size };
}

export interface GameScore { id: string | null; moves: number; hits: number; expected: number; score: number }
export interface Assessment {
  /** Reports used, how many of those could be scored, and the moves that counted in them. */
  games: number; scored: number; moves: number;
  /** The rating the play was judged against, on the measured scale, and how uncertain it is. */
  rating: number; deviation: number; scale: SiteScale;
  hits: number; expectedHits: number; hard: number; hardHits: number; expectedHard: number;
  /** Moves few people of this rating find that are clearly better than the next best. */
  critical: number; criticalHits: number; expectedCritical: number;
  /** Winning chances lost per move, in points out of 100: the player's, and what is expected. */
  lost: number | null; expectedLost: number | null;
  z: { match: number; engine: number; loss: number; average: number; critical: number | null; change: number | null; away: number | null };
  score: number;
  /** The most unusual game, after allowing for how many were played. */
  best: (GameScore & { corrected: number }) | null;
  byGame: GameScore[];
  signs: { timeCv: number | null; timeCorr: number | null; streak: number; perfectGames: number; hardTimed: number; instant: number };
  flags: SideFlags; reasons: string[]; review: boolean;
}

const round = (x: number, digits = 2) => { const k = 10 ** digits; return Math.round(x * k) / k; };
const mean = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

/**
 * An account's evidence over its recent reports (newest first, at most maxGames used). `who` is the player's rating now: play is
 * judged against that or the rating at the time, whichever is higher, so an honest player on the way up is not held to an old one.
 */
export function assess(reports: ReportRow[], who: { rating: number; deviation: number }, scale: SiteScale): Assessment {
  const F = FAIRPLAY;
  const rs = reports.slice(0, F.maxGames).filter(r => r.analysed > 0 || Object.values(r.flags).some(Boolean));
  const flags: SideFlags = { untrusted: 0, automation: 0, engineTab: 0, foreign: 0, noClient: 0, tamper: 0 };
  for (const r of rs) for (const key of Object.keys(flags) as (keyof SideFlags)[]) flags[key]! += r.flags[key] ?? 0;
  const use = rs.filter(scorable);
  const tallies = use.map(r => { const t = empty(); for (const m of r.perMove) count(t, m, Math.max(r.rating, who.rating) + scale.shift); return t; });
  const all = merge(tallies), s = scores(all, who.deviation);

  // Each game alone, and the chance of a game this unusual among as many as were played.
  const byGame: GameScore[] = tallies.map((t, i) => ({ id: use[i]!.id ?? null, moves: t.moves, hits: t.hits, expected: round(t.expectedHits, 1), score: round(scores(t, who.deviation).average) }));
  const eligible = byGame.filter(g => g.moves >= F.perfectMoves), top = eligible.reduce<GameScore | null>((a, g) => (!a || g.score > a.score ? g : a), null);
  const best = top && { ...top, corrected: round(zOfTail(Math.min(1, tail(top.score) * eligible.length))) };

  // Has the standard of play changed? The newest games against the account's own older ones, difficulty allowed for.
  const recent = merge(tallies.slice(0, F.recentGames)), older = merge(tallies.slice(F.recentGames));
  const change = recent.moves >= F.recentMoves && older.moves >= F.recentMoves ? difference(recent.engine, older.engine) : null;
  // Is it better on moves made after leaving the page? The page reports that itself, so silence proves nothing.
  const away = empty(), here = empty();
  use.forEach(r => { for (const m of r.perMove) count(r.awayPlies?.includes(m[0]) ? away : here, m, Math.max(r.rating, who.rating) + scale.shift); });
  const left = away.moves >= 10 && here.moves >= 10 ? difference(away.engine, here.engine) : null;

  const d = rs.map(derived), signs = { timeCv: mean(rs.map(r => r.timeCv)), timeCorr: mean(rs.map(r => r.timeCorr)), streak: Math.max(0, ...d.map(x => x.streak)), perfectGames: d.filter(x => x.perfect).length,
    hardTimed: d.reduce((n, x) => n + x.hardTimed, 0), instant: d.reduce((n, x) => n + x.instant, 0) };
  const score = round(scoreOf(s)), n = all.moves, enough = n >= F.minMoves;
  const pct = (x: number) => `${Math.round(x * 100)}%`, plural = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`;
  const rating = Math.round(Math.max(who.rating, use[0]?.rating ?? 0));
  const statistical = enough && score >= F.reviewScore, oneGame = !!best && best.corrected >= F.reviewScore;
  const supported = enough && score >= F.supportedScore && ((change ?? 0) >= F.supportZ || (left ?? 0) >= F.supportZ || (flags.tamper ?? 0) >= 3);

  const reasons: string[] = [];
  if (n && s.engine >= 2) reasons.push(`Played the engine’s first choice ${all.hits} times in ${n} moves. Someone rated ${rating} would be expected to in these positions about ${Math.round(all.expectedHits)} times (${pct(all.hits / n)} against ${pct(all.expectedHits / n)}).`);
  if ((s.critical ?? 0) >= 2) reasons.push(`Found ${all.criticalHits} of ${all.critical} critical moves, the ones few people find and that clearly matter; about ${Math.round(all.expectedCritical)} expected.`);
  if (n && s.loss >= 2) reasons.push(`Gave away ${round(100 * all.lost / n, 1)} points of winning chances a move, against ${round(100 * all.expectedLost / n, 1)} expected.`);
  if (best && best.corrected >= 2.5) reasons.push(`One game stands out: ${best.hits} engine moves in ${best.moves}, about ${Math.round(best.expected)} expected, even allowing for ${plural(eligible.length, 'game')} played.`);
  if (change !== null && change >= F.supportZ) reasons.push(`The last ${F.recentGames} games are much closer to an engine than this account’s earlier ones.`);
  if (left !== null && left >= F.supportZ) reasons.push('Moves made after leaving the page are much closer to an engine than the player’s other moves.');
  if (flags.automation) reasons.push(`The page reported browser automation on ${plural(flags.automation, 'move')}.`);
  if (flags.untrusted) reasons.push(`The page reported ${plural(flags.untrusted, 'move')} made by a script, not a person’s click or key.`);
  if (flags.tamper) reasons.push(`The page reported a modified page (patched browser functions, a userscript manager or a script the site did not serve) on ${plural(flags.tamper, 'move')}.`);
  if (flags.engineTab) reasons.push(`The site’s own engines were running in another tab during ${plural(flags.engineTab, 'move')}.`);
  const other = rs.filter(r => r.analysed > 0).length - use.length;
  if (other > 0) reasons.push(`${plural(other, 'game')} not scored: analysed with another engine or other limits than the ones the scoring was measured with.`);

  return { games: rs.length, scored: use.length, moves: n, rating: rating + scale.shift, deviation: Math.round(who.deviation), scale,
    hits: all.hits, expectedHits: round(all.expectedHits, 1), hard: all.hard, hardHits: all.hardHits, expectedHard: round(all.expectedHard, 1),
    critical: all.critical, criticalHits: all.criticalHits, expectedCritical: round(all.expectedCritical, 1),
    lost: n ? round(100 * all.lost / n) : null, expectedLost: n ? round(100 * all.expectedLost / n) : null,
    z: { match: round(s.match), engine: round(s.engine), loss: round(s.loss), average: round(s.average), critical: s.critical === null ? null : round(s.critical), change: change === null ? null : round(change), away: left === null ? null : round(left) },
    score, best, byGame, signs, flags, reasons,
    // A modified page alone is not enough (some ordinary extensions wrap functions); automation and scripted moves are.
    review: statistical || oneGame || supported || flags.automation > 0 || flags.untrusted >= 3 };
}

/** One move for a reviewer: the chance that someone of this rating finds the engine's move there, or null if it cannot be said. */
export const chanceOf = (m: PerMove, rating: number) => m[6] === undefined || m[7] == null || m[8] === undefined ? null : round(expected(rating, { cp: m[6], gap: m[7], hard: m[4] === 1, legal: m[8] }).match);

/** Results against expectation, for context only: z of the score over the expected score of the games played. */
export function resultsContext(games: { score: number; expected: number }[]) {
  if (!games.length) return null;
  const s = games.reduce((a, g) => a + g.score, 0), e = games.reduce((a, g) => a + g.expected, 0);
  const v = games.reduce((a, g) => a + g.expected * (1 - g.expected), 0);
  return { games: games.length, score: s, expected: Math.round(e * 10) / 10, z: v > 0 ? Math.round((s - e) / Math.sqrt(v) * 100) / 100 : null };
}
