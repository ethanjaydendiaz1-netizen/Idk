// The fair-play scoring on made-up players. Honest ones find the engine's move as often as the model says people of their rating
// do, so these tests show that the sums are right and what the scoring can and cannot tell apart. How it does on real games is
// measured in docs/FAIR_PLAY.md.
import { describe, expect, it } from 'vitest';
import type { UciEngine } from '../src/engine/uci-engine.ts';
import { assess, chanceOf, derived, FAIRPLAY, moveAccuracy, resultsContext, scorable, sideReport, siteScale, spearman, tail, winPercent, zOfTail, type PerMove, type PlyEval, type ReportRow } from '../src/shared/fairplay.ts';
import { describeEngine, expected, MEASURED, measuredWith, winChance } from '../src/shared/fairplay-model.ts';
import { START_FEN } from '../src/shared/openings.ts';
import { evaluateGame, plainCastling } from '../src/train/fairplay.ts';

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const normal = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const ENGINE = describeEngine(MEASURED.engine, '(test, sha256 0)', MEASURED.deep, MEASURED.shallow);
const KNOWN = { rating: 1500, deviation: 60 }, NO_SHIFT = { shift: 0, accounts: 0 };

interface Style { engine?: number; /** Asks the engine only where few people find the move and it matters. */ critical?: boolean; away?: boolean; rating?: number; skill?: number }
/** One player's 24 counted moves in one game. `skill` is what they really play like; `rating` what the site says. */
function game(r: () => number, { engine = 0, critical = false, away = false, rating = 1500, skill = rating }: Style): ReportRow {
  const perMove: PerMove[] = [], awayPlies: number[] = [];
  let lossSum = 0;
  for (let i = 0; i < 24; i++) {
    const hard = r() < 0.35, gap = Math.round(Math.exp(r() * (hard ? 4.2 : 5.5)) - 1), cp = Math.round(Math.max(-350, Math.min(350, normal(r) * 120))), legal = 15 + Math.floor(r() * 30), ply = 10 + 2 * i;
    const x = expected(skill, { cp, gap, hard, legal }), aided = (!critical || (gap >= 40 && expected(rating, { cp, gap, hard, legal }).match < 0.35)) && r() < engine, hit = r() < (aided ? x.engine : x.match);
    const lost = hit ? 0 : -Math.log(r() || 1e-9) * (aided ? 0.025 : x.loss / (1 - x.match)), after = Math.max(0.001, winChance(cp) - lost);
    const cpl = Math.max(0, Math.round(cp - Math.log(after / (1 - after)) / 0.00368208));
    perMove.push([ply, hit ? 'e2e4' : 'a2a3', 'e2e4', cpl, hard ? 1 : 0, 4000, cp, gap, legal]); lossSum += moveAccuracy(100 * winChance(cp), 100 * after);
    if (away ? aided : r() < 0.05) awayPlies.push(ply);
  }
  return { rating, engine: ENGINE, analysed: perMove.length, accuracy: lossSum / perMove.length, timeCv: 0.9, timeCorr: 0.2, flags: {}, perMove, awayPlies };
}
const account = (r: () => number, games: number, style: Style = {}) => Array.from({ length: games }, () => game(r, style));

describe('fair play: one game', () => {
  it('skips the opening, forced moves and decided positions, and measures loss from the next position', () => {
    const moves = Array.from({ length: 16 }, (_, i) => `a${i}`);
    const evals: PlyEval[] = moves.map((_, i) => ({ best: i === 12 ? 'zz' : `a${i}`, cp: i === 14 ? 900 : 20, second: -40, shallowBest: `a${i}`, shallowCp: 20, legal: i === 10 ? 1 : 30 }));
    evals.push({ best: null, cp: 0, shallowBest: null, shallowCp: 0, legal: 0 });
    evals[13] = { ...evals[13]!, cp: 100 }; // after White's move 12 Black stands +100: White lost 120 (from +20 to -100)
    const r = sideReport(moves, evals, moves.map(() => 1000), moves.map(() => null), 'white', 'white');
    // White's plies 0..14: opening 0-8 out, 10 forced, 14 decided (+900): analysed 12 only.
    expect(r).toMatchObject({ moves: 8, analysed: 1, matches: 0, cplSum: 120 });
    expect(r.flags.noClient).toBe(8);
    // Hard, since the short search chose another move; the best move was 60 better than the next.
    expect(r.perMove).toEqual([[12, 'a12', 'zz', 120, 1, 1000, 20, 60, 30]]);
  });

  it('notes when the engine could not say how much better the best move was', () => {
    const moves = Array.from({ length: 12 }, () => 'a');
    const at = (second: number | null | undefined) => sideReport(moves, [...moves, 'end'].map(() => ({ best: 'a', cp: 20, second, shallowBest: 'a', shallowCp: 20, legal: 30 })), moves.map(() => null), moves.map(() => null), 'white', 'white').perMove[0]!;
    expect(at(undefined)[7]).toBeNull();         // one line only: unknown, so the game cannot be scored
    expect(at(null)[7]).toBe(FAIRPLAY.capCp);    // no second line although two were asked for: nothing else was playable
    expect(at(-5000)[7]).toBe(FAIRPLAY.capCp);   // capped
    expect(scorable({ engine: ENGINE, perMove: [at(undefined)] })).toBe(false);
    expect(scorable({ engine: ENGINE, perMove: [at(null)] })).toBe(true);
  });

  it('accuracy, rank correlation and the normal distribution behave as published', () => {
    expect(winPercent(0)).toBeCloseTo(50); expect(moveAccuracy(60, 60)).toBe(100);
    expect(moveAccuracy(60, 40)).toBeCloseTo(103.1668 * Math.exp(-0.04354 * 20) - 3.1669, 6);
    expect(spearman([1, 2, 3, 4, 5, 6, 7, 8], [10, 20, 30, 40, 50, 60, 70, 80])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4, 5, 6, 7, 8], [8, 7, 6, 5, 4, 3, 2, 1])).toBeCloseTo(-1);
    expect(spearman([1, 2, 3], [1, 2, 3])).toBeNull();
    expect(resultsContext([{ score: 1, expected: 0.5 }, { score: 1, expected: 0.5 }])).toMatchObject({ games: 2, score: 2, expected: 1 });
    expect(tail(0)).toBeCloseTo(0.5, 6); expect(tail(1.96)).toBeCloseTo(0.025, 4); expect(tail(-1)).toBeCloseTo(0.8413, 4); expect(tail(3)).toBeCloseTo(0.00135, 5);
    for (const z of [2, 3, 4, 5]) expect(zOfTail(tail(z))).toBeCloseTo(z, 2);
  });

  it('counts the signs that are shown but not scored', () => {
    const m = (hit: boolean, hard: 0 | 1, ms: number): PerMove => [10, hit ? 'a' : 'b', 'a', 0, hard, ms];
    expect(derived({ analysed: 5, accuracy: 99, perMove: [m(true, 1, 500), m(true, 0, 500), m(true, 1, 9000), m(false, 1, 100), m(true, 0, 1)] })).toEqual({ streak: 3, hardTimed: 3, instant: 1, perfect: false });
    expect(derived({ analysed: 20, accuracy: 97, perMove: [] }).perfect).toBe(true);
  });

  it('asks the engine for two long lines and one short one, and writes castling as engines do', async () => {
    const moves = 'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1h1 f8e7 f1e1 b7b5'.split(' ');
    expect(plainCastling(START_FEN, moves)[8]).toBe('e1g1');
    expect(plainCastling(START_FEN, moves).filter((m, i) => m !== moves[i])).toEqual(['e1g1']);
    const asked: { multipv?: number; nodes: number }[] = [];
    const engine = { options: [{ name: 'MultiPV' }], newGame: async () => {}, analyse: async (q: { limit: { value: number }; multipv?: number }) => { asked.push({ nodes: q.limit.value, multipv: q.multipv });
      return { completion: 'complete', bestMove: q.multipv ? 'a2a3' : 'h2h3', rawLines: q.multipv ? ['info depth 5 multipv 1 score cp 30 nodes 9 pv a2a3', 'info depth 5 multipv 2 score mate -3 nodes 9 pv b2b3'] : [] }; } } as unknown as UciEngine;
    const evals = await evaluateGame(engine, START_FEN, moves, { type: 'nodes', value: 100 }, { type: 'nodes', value: 10 });
    expect(evals).toHaveLength(13);
    expect(asked).toEqual([1, 2, 3].flatMap(() => [{ nodes: 100, multipv: 2 }, { nodes: 10, multipv: undefined }])); // plies 10, 11 and the end; the opening is not searched
    expect(evals[10]).toEqual({ best: 'a2a3', cp: 30, second: -10 * FAIRPLAY.capCp, shallowBest: 'h2h3', shallowCp: 30, legal: 25 });
    expect(evals[0]).toMatchObject({ best: null, legal: 20 });
  });
});

describe('fair play: what is expected of a player', () => {
  const plain = { cp: 0, gap: 40, hard: false, legal: 30 };
  it('follows rating and difficulty the way real players do', () => {
    const p = (rating: number, m = {}) => expected(rating, { ...plain, ...m });
    expect(p(2400).match).toBeGreaterThan(p(1200).match); expect(p(2400).loss).toBeLessThan(p(1200).loss);
    expect(p(1500, { gap: 400 }).match).toBeGreaterThan(p(1500, { gap: 10 }).match + 0.3); // one good move is easier to find than one of several
    expect(p(1500, { hard: true }).match).toBeLessThan(p(1500).match);
    expect(p(1500, { hard: true }).engine).toBeGreaterThan(p(1500, { hard: true }).match + 0.15); // where an engine and a person differ most
    // The slopes used for an uncertain rating are the model's own.
    const h = 1, a = p(1500 + h), b = p(1500 - h), at = p(1500).perPoint;
    expect(at.match).toBeCloseTo((a.match - b.match) / (2 * h), 7); expect(at.loss).toBeCloseTo((a.loss - b.loss) / (2 * h), 7);
  });
  it('only scores reports made the way the model was measured', () => {
    expect(measuredWith(ENGINE)).toBe(true);
    expect(measuredWith(describeEngine('mini', '(x)', MEASURED.deep, MEASURED.shallow))).toBe(false);
    expect(measuredWith(describeEngine(MEASURED.engine, '(x)', 'nodes:200000', MEASURED.shallow))).toBe(false);
    const r = rng(3), rows = account(r, 20, { engine: 1 });
    const other = assess(rows.map(x => ({ ...x, engine: 'mini (x) deep nodes:1 shallow nodes:1' })), KNOWN, NO_SHIFT);
    expect(other).toMatchObject({ games: 20, scored: 0, moves: 0, score: 0, review: false });
    expect(other.reasons.join(' ')).toMatch(/20 games not scored/);
    const old = assess(rows.map(x => ({ ...x, perMove: x.perMove.map(m => m.slice(0, 6) as unknown as PerMove) })), KNOWN, NO_SHIFT);
    expect(old).toMatchObject({ scored: 0, review: false });
    expect(chanceOf(rows[0]!.perMove[0]!.slice(0, 6) as unknown as PerMove, 1500)).toBeNull();
    expect(chanceOf(rows[0]!.perMove[0]!, 1500)).toBeGreaterThan(0);
  });
});

describe('fair play: accounts (made up)', () => {
  const r = rng(42);
  const judge = (rows: ReportRow[], who = KNOWN) => assess(rows, who, NO_SHIFT);

  it('gives honest players a score near zero that rarely reaches the line, whatever their rating', () => {
    // Real people are up to a few hundred points better or worse than their rating at this.
    const honest = Array.from({ length: 600 }, (_, i) => { const rating = 900 + 300 * (i % 6); return judge(account(r, 6 + i % 20, { rating, skill: rating + normal(r) * 150 }), { rating, deviation: 80 }); });
    for (const f of [(a: typeof honest[number]) => a.z.average, (a: typeof honest[number]) => a.z.critical]) {
      const z = honest.map(f).filter((x): x is number => x !== null), mean = z.reduce((s, x) => s + x, 0) / z.length, sd = Math.sqrt(z.reduce((s, x) => s + (x - mean) ** 2, 0) / z.length);
      expect(z.length).toBeGreaterThan(400); expect(Math.abs(mean)).toBeLessThan(0.25); expect(sd).toBeGreaterThan(0.5); expect(sd).toBeLessThan(1.15);
    }
    expect(Math.min(...honest.map(a => a.score))).toBe(0); // nothing unusual is 0, not less
    expect(honest.filter(a => a.review).length).toBeLessThanOrEqual(4);
  });

  it('opens a case on engine use for every move within a few games, and says why in plain words', () => {
    for (let i = 0; i < 20; i++) {
      const a = judge(account(r, 6, { engine: 1 }));
      expect(a.review).toBe(true); expect(a.score).toBeGreaterThan(FAIRPLAY.reviewScore); expect(a.hits).toBeGreaterThan(a.expectedHits);
      expect(a.reasons[0]).toMatch(/^Played the engine’s first choice \d+ times in 144 moves\. Someone rated 1500 would be expected to in these positions about \d+ times/);
    }
  });

  it('catches an engine on half the moves given enough games; occasional use stays below the line', () => {
    const caught = (engine: number, games: number) => Array.from({ length: 40 }, () => judge(account(r, games, { engine }))).filter(a => a.review).length;
    expect(caught(0.5, 40)).toBeGreaterThanOrEqual(36);
    expect(caught(0.1, 40)).toBeLessThanOrEqual(8); // not a promise: a limit of what moves alone can show
  });

  it('catches an engine asked only at the critical moments, which the average over all moves hides', () => {
    const cases = Array.from({ length: 40 }, () => judge(account(r, 40, { engine: 1, critical: true })));
    const mean = (f: (a: typeof cases[number]) => number) => cases.reduce((s, a) => s + f(a), 0) / cases.length;
    // These made-up games have about one such moment each; docs/FAIR_PLAY.md has the figures for real ones.
    expect(mean(a => a.critical) / 40).toBeGreaterThan(1);
    expect(mean(a => a.z.critical!)).toBeGreaterThan(mean(a => a.z.average) + 1.5);
    expect(cases.filter(a => a.review).length).toBeGreaterThanOrEqual(20);
    expect(cases.filter(a => a.z.average >= FAIRPLAY.reviewScore).length).toBeLessThanOrEqual(4);
    expect(cases.find(a => a.review)!.reasons.join(' ')).toMatch(/Found \d+ of \d+ critical moves, the ones few people find and that clearly matter; about \d+ expected/);
    // The score allows for having looked twice, and a few critical moves are not tested alone.
    for (const a of cases) { expect(a.score).toBeLessThan(Math.max(a.z.average, a.z.critical!)); expect(a.z.critical).not.toBeNull(); }
    const short = judge(account(r, 3, { engine: 1, critical: true })); expect(short.critical).toBeLessThan(FAIRPLAY.minCritical); expect(short.z.critical).toBeNull();
  });

  it('picks out one game played with an engine among honest ones', () => {
    const rows = account(r, 15); rows[4] = { ...game(r, { engine: 1 }), id: 'pg_x' };
    let a = judge(rows);
    for (let i = 0; i < 20 && (a.best?.id !== 'pg_x'); i++) { rows[4] = { ...game(r, { engine: 1 }), id: 'pg_x' }; a = judge(rows); }
    expect(a.best!.id).toBe('pg_x'); expect(a.best!.corrected).toBeLessThan(a.best!.score); // the allowance for picking the most unusual of 15
    expect(a.byGame).toHaveLength(15);
  });

  it('notices play that changes, and play that is better after leaving the page', () => {
    const change = judge([...account(r, 10, { engine: 0.9 }), ...account(r, 30)]);
    expect(change.z.change!).toBeGreaterThan(FAIRPLAY.supportZ); expect(change.reasons.join(' ')).toContain('earlier ones');
    expect(judge(account(r, 12)).z.change).toBeNull(); // too few older games to compare with
    const away = judge(account(r, 30, { engine: 0.3, away: true }));
    expect(away.z.away!).toBeGreaterThan(FAIRPLAY.supportZ); expect(away.reasons.join(' ')).toContain('leaving the page');
  });

  it('does not hold a new or improving player to a rating that is not known yet', () => {
    const rows = account(r, 12, { rating: 1500, skill: 2500 });
    const sure = judge(rows, { rating: 1500, deviation: 50 }), unsure = judge(rows, { rating: 1500, deviation: 350 }), risen = judge(rows, { rating: 2450, deviation: 80 });
    expect(unsure.score).toBeLessThan(sure.score); expect(risen.score).toBeLessThan(sure.score); expect(risen.review).toBe(false);
  });

  it('learns how the site’s ratings compare, slowly, and never too far', () => {
    const accounts = (n: number, style: Style, name = 'a') => Array.from({ length: n }, (_, i) => account(r, 6, style).map(x => ({ ...x, account: `${name}${i}` }))).flat();
    expect(siteScale([])).toEqual({ shift: 0, accounts: 0 });
    const strong = accounts(60, { rating: 1200, skill: 1600 }), s = siteScale(strong);
    expect(s.accounts).toBe(60); expect(s.shift).toBeGreaterThan(200); expect(s.shift).toBeLessThanOrEqual(500);
    expect(Math.abs(siteScale(strong.filter(x => x.account === 'a0')).shift)).toBeLessThan(150); // one account is not evidence
    const a = assess(account(r, 10, { rating: 1200, skill: 1600 }), { rating: 1200, deviation: 60 }, s);
    expect(a.rating).toBe(1200 + s.shift); expect(a.scale).toEqual(s);
    // Engine users cannot move the scale enough to hide behind it: three of them among twenty ordinary accounts, and three alone.
    const cheats = accounts(3, { engine: 1 }, 'c'), honest = accounts(20, {}, 'h');
    expect(siteScale([...honest, ...cheats]).shift - siteScale(honest).shift).toBeLessThan(120);
    expect(assess(account(r, 6, { engine: 1 }), KNOWN, siteScale(cheats)).review).toBe(true);
  });

  it('opens a case at once for automation or scripted moves, whatever the statistics; a changed page needs support', () => {
    const rows = account(r, 2), flagged = (flags: ReportRow['flags']) => judge([{ ...rows[0]!, flags }, rows[1]!]).review;
    expect(flagged({ automation: 1 })).toBe(true); expect(flagged({ untrusted: 3 })).toBe(true); expect(flagged({ untrusted: 1 })).toBe(false);
    expect(flagged({ tamper: 9 })).toBe(false); expect(flagged({ engineTab: 5 })).toBe(false);
  });

  it('needs enough moves before the whole account’s statistics open a case', () => {
    const a = judge(account(r, 2, { engine: 1 }).map(x => ({ ...x, perMove: x.perMove.slice(0, 15), analysed: 15 })));
    expect(a.moves).toBe(30); expect(a.review).toBe(false);
  });
});
