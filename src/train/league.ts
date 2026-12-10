// A league: several engines (or several models of the student engine) play each other in one run. Every pairing plays the same
// seeded openings as paired, colour-swapped games, and all pairings share one pool of slots, so the machine stays busy until the
// last game instead of waiting for one match to finish before the next starts. Games are appended to one JSONL file as they
// finish (resumable, crash-safe, the same game records as `match`).
//
// Two schedules: round robin (every engine against every other) and gauntlet (the first engine against each of the others,
// for testing one candidate against a field). Standings: points per engine; for each pairing the paired score and Elo interval
// from UCRN's own statistics (src/shared/stats.ts, the same code as `match` and the server); and one rating per engine fitted to
// all games at once (Bradley–Terry, draws as half a win each way), relative to the first engine. Ratings hold only for these
// engines, limits and openings; they are not comparable with any other rating list.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { SearchLimit } from '../engine/limits.ts';
import { matchStats } from '../shared/stats.ts';
import { EngineFactory } from './engines.ts';
import { movesHashOf, playGame, sampleOpening, validateGame, type Adjudication, type GameRecord } from './games.ts';
import { dropTornLine, hardware, readGames, toRow } from './match.ts';
import { runPool } from './pool.ts';

export interface LeagueConfig {
  run: string;
  engines: string[];
  schedule: 'round-robin' | 'gauntlet';
  limit: SearchLimit;
  pairs: number; seed: number; randomPlies: number; fens?: string[];
  slots?: number; options?: [string, number][];
  adjudication?: Adjudication | null;
  out: string;
}

export interface Pairing { a: number; b: number }

export function pairings(n: number, schedule: LeagueConfig['schedule']): Pairing[] {
  const out: Pairing[] = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (schedule === 'round-robin' || a === 0) out.push({ a, b });
  return out;
}

/** Each pairing's games carry their own run name, so a pairing's file rows are a plain `match` run of their own. */
export const pairingRun = (cfg: Pick<LeagueConfig, 'run' | 'engines'>, p: Pairing) => `${cfg.run}#${p.a}v${p.b}`;

/**
 * One rating per engine from all games: the Bradley–Terry model, P(i beats j) = g_i / (g_i + g_j), fitted by the standard
 * minorise–maximise iteration with a draw as half a win to each side. Elo = 400 log10 g, the first engine at 0. An engine
 * that won or lost every game has no finite rating and gets null, as does one not connected to the first engine by games.
 */
export function fitRatings(n: number, games: { white: number; black: number; score: number }[]): (number | null)[] {
  const wins = new Float64Array(n), played = Array.from({ length: n }, () => new Float64Array(n));
  for (const g of games) {
    wins[g.white]! += g.score; wins[g.black]! += 1 - g.score;
    played[g.white]![g.black]! += 1; played[g.black]![g.white]! += 1;
  }
  const total = (i: number) => played[i]!.reduce((a, x) => a + x, 0);
  // Engines reachable from engine 0 through games that were not all won by one side.
  const finite = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) finite[i] = total(i) > 0 && wins[i]! > 0 && wins[i]! < total(i);
  const seen = new Array<boolean>(n).fill(false);
  const stack = finite[0] ? [0] : [];
  if (finite[0]) seen[0] = true;
  while (stack.length) { const i = stack.pop()!; for (let j = 0; j < n; j++) if (!seen[j] && finite[j] && played[i]![j]! > 0) { seen[j] = true; stack.push(j); } }
  const g = new Float64Array(n).fill(1);
  for (let iter = 0; iter < 2000; iter++) {
    let change = 0;
    for (let i = 0; i < n; i++) {
      if (!seen[i]) continue;
      let d = 0;
      for (let j = 0; j < n; j++) if (seen[j] && played[i]![j]!) d += played[i]![j]! / (g[i]! + g[j]!);
      const next = d > 0 ? wins[i]! / d : g[i]!;
      change = Math.max(change, Math.abs(Math.log(next / g[i]!)));
      g[i] = next;
    }
    const norm = g[0]!;
    for (let i = 0; i < n; i++) if (seen[i]) g[i]! /= norm;
    if (change < 1e-10) break;
  }
  return Array.from({ length: n }, (_, i) => (seen[i] ? 400 * Math.log10(g[i]!) : null));
}

export interface LeagueReport {
  format: 'ucrn-league-report-1';
  config: LeagueConfig;
  hardware: ReturnType<typeof hardware>;
  games: number; newGames: number; invalidLines: number; failures: { index: number; error: string }[];
  standings: { engine: string; games: number; wins: number; draws: number; losses: number; points: number; rating: number | null }[];
  pairings: { a: string; b: string; stats: ReturnType<typeof matchStats> }[];
  ratingNote: string;
  wallMs: number; gamesPerMinute: number; adjudicated: number;
}

export async function runLeague(cfg: LeagueConfig, o: { factory?: EngineFactory; log?: (s: string) => void } = {}): Promise<LeagueReport> {
  if (cfg.engines.length < 2) throw new Error('A league needs at least two engines.');
  if (new Set(cfg.engines).size !== cfg.engines.length) throw new Error('Each engine may appear once in a league.');
  const factory = o.factory ?? new EngineFactory();
  const started = Date.now();
  mkdirSync(dirname(resolve(cfg.out)), { recursive: true });
  const torn = dropTornLine(cfg.out);
  if (torn) o.log?.(`${cfg.out}: dropped a torn last line (${torn} bytes) left by an interrupted run`);
  const before = readGames(cfg.out);
  const ps = pairings(cfg.engines.length, cfg.schedule);
  const runs = new Map(ps.map(p => [pairingRun(cfg, p), p]));
  const mine = before.games.filter(g => runs.has(g.run));
  const done = new Set(mine.map(g => `${g.run}:${g.gameNo}`));
  // Pair 0 of every pairing, then pair 1 of every pairing, …: standings fill in evenly, and stopping early leaves a fair table.
  const tasks: { p: Pairing; pair: number }[] = [];
  for (let pair = 0; pair < cfg.pairs; pair++) for (const p of ps) {
    const run = pairingRun(cfg, p);
    if (!done.has(`${run}:${2 * pair}`) || !done.has(`${run}:${2 * pair + 1}`)) tasks.push({ p, pair });
  }
  const all = [...mine];
  let newGames = 0;
  o.log?.(`${ps.length} pairings, ${cfg.pairs} pairs each: ${mine.length} games already played, ${tasks.length} pairs to play.`);

  const { failures } = await runPool(factory, tasks, async ({ p, pair }, slot) => {
    const run = pairingRun(cfg, p);
    const opening = sampleOpening(cfg.seed, pair, cfg.randomPlies, cfg.fens ?? []);
    const out: GameRecord[] = [];
    for (const gameNo of [2 * pair, 2 * pair + 1]) {
      if (done.has(`${run}:${gameNo}`)) continue;
      const aWhite = gameNo % 2 === 0;
      const [white, black] = aWhite ? [cfg.engines[p.a]!, cfg.engines[p.b]!] : [cfg.engines[p.b]!, cfg.engines[p.a]!];
      const limits = { white: cfg.limit, black: cfg.limit };
      const we = await slot.engine(white), be = await slot.engine(black);
      const played = await playGame(we, be, { opening, limits, adjudication: cfg.adjudication });
      const rec: GameRecord = {
        format: 'ucrn-game-1', id: `${run}:${gameNo}`, run, pair, gameNo, white, black, limits,
        opening: opening.name, startFen: opening.startFen, openingMoves: opening.moves, plies: played.plies,
        result: played.result, termination: played.termination,
        movesHash: movesHashOf(opening.startFen, [...opening.moves, ...played.plies.map(x => x.m)]), seed: cfg.seed, wallMs: played.wallMs,
      };
      const reason = validateGame(rec);
      if (reason) throw new Error(`${run} game ${gameNo} failed validation: ${reason}`);
      appendFileSync(cfg.out, `${JSON.stringify(rec)}\n`);
      out.push(rec);
    }
    return out;
  }, {
    slots: cfg.slots, options: cfg.options,
    onError: (t, e, attempt) => o.log?.(`${pairingRun(cfg, tasks[t]!.p)} pair ${tasks[t]!.pair}: attempt ${attempt} failed: ${e.message}`),
    onResult: games => {
      all.push(...games); newGames += games.length;
      if (newGames % 50 < games.length) o.log?.(`${all.length} games`);
    },
  });

  const wallMs = Date.now() - started;
  return { format: 'ucrn-league-report-1', config: cfg, hardware: hardware(), ...standings(cfg, all), games: all.length, newGames, invalidLines: before.invalid.length, failures, wallMs, gamesPerMinute: newGames / Math.max(1e-9, wallMs / 60_000), adjudicated: all.filter(g => g.termination.startsWith('adjudicated')).length };
}

/** The table, pairwise statistics and ratings from a league's games (also usable on a file of games alone). */
export function standings(cfg: Pick<LeagueConfig, 'run' | 'engines' | 'schedule'>, games: GameRecord[]) {
  const n = cfg.engines.length;
  const index = new Map(cfg.engines.map((e, i) => [e, i]));
  const row = cfg.engines.map(engine => ({ engine, games: 0, wins: 0, draws: 0, losses: 0, points: 0, rating: null as number | null }));
  const results: { white: number; black: number; score: number }[] = [];
  for (const g of games) {
    const w = index.get(g.white), b = index.get(g.black);
    if (w === undefined || b === undefined) continue;
    const score = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
    results.push({ white: w, black: b, score });
    for (const [i, s] of [[w, score], [b, 1 - score]] as const) {
      const r = row[i]!; r.games++; r.points += s;
      if (s === 1) r.wins++; else if (s === 0) r.losses++; else r.draws++;
    }
  }
  const ratings = fitRatings(n, results);
  row.forEach((r, i) => { r.rating = ratings[i]!; });
  const pairs = pairings(n, cfg.schedule).map(p => {
    const run = pairingRun(cfg, p);
    return { a: cfg.engines[p.a]!, b: cfg.engines[p.b]!, stats: matchStats(games.filter(g => g.run === run).map(g => toRow(g))) };
  });
  return {
    standings: [...row].sort((x, y) => y.points - x.points),
    pairings: pairs,
    ratingNote: `Bradley–Terry fit over all ${results.length} games, relative to ${cfg.engines[0]} at 0. Valid only for these engines, this limit and these openings. An engine with every game won or lost, or not linked to ${cfg.engines[0]} by games, has no rating. For an interval, read the pairwise figures, which come from paired games.`,
  };
}
