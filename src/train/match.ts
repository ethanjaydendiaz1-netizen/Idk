// Paired, colour-swapped games between two engines on this computer: the source of self-play training data and the instrument for
// measuring playing strength. Each opening is played twice with colours swapped. Games are appended to a JSONL file as they finish,
// so an interrupted run resumes where it stopped. Statistics and the sequential test are UCRN's own (src/shared/stats.ts, sprt.ts),
// the same code the server uses, so a local result and a distributed result are computed identically.
import { appendFileSync, existsSync, readFileSync, truncateSync } from 'node:fs';
import { availableParallelism, cpus, platform, release, totalmem } from 'node:os';
import type { SearchLimit } from '../engine/limits.ts';
import { matchStats, pairTotals, type GameRow } from '../shared/stats.ts';
import { countPairs, sprtState, type SprtConfig, type SprtState } from '../shared/sprt.ts';
import { EngineFactory, type EngineIdentity } from './engines.ts';
import { movesHashOf, playGame, sampleOpening, validateGame, type Adjudication, type GameRecord } from './games.ts';
import { runPool } from './pool.ts';

export interface MatchConfig {
  run: string;
  a: string; b: string;
  limitA: SearchLimit; limitB: SearchLimit;
  pairs: number; seed: number;
  randomPlies: number; fens?: string[];
  slots?: number; options?: [string, number][];
  sprt?: SprtConfig | null;
  adjudication?: Adjudication | null;
  out: string;
}

export function hardware() {
  const c = cpus();
  return { cpu: c[0]?.model ?? 'unknown', logicalCores: availableParallelism(), memoryGb: Math.round(totalmem() / 1e9), os: `${platform()} ${release()}`, node: process.version };
}

/**
 * Before appending to a file that a crash may have left with a torn last line, cut that incomplete line off, so the next record
 * starts on a line of its own. Returns the number of bytes dropped (0 for a complete file).
 */
export function dropTornLine(path: string): number {
  if (!existsSync(path)) return 0;
  const text = readFileSync(path);
  if (!text.length || text[text.length - 1] === 0x0a) return 0;
  const keep = text.lastIndexOf(0x0a) + 1;
  truncateSync(path, keep);
  return text.length - keep;
}

/** Reads a games file, keeping only records that validate. A torn last line (from a crash) is skipped, and counted. */
export function readGames(path: string): { games: GameRecord[]; invalid: { line: number; reason: string }[] } {
  const games: GameRecord[] = [], invalid: { line: number; reason: string }[] = [];
  if (!existsSync(path)) return { games, invalid };
  readFileSync(path, 'utf8').split('\n').forEach((text, i) => {
    if (!text.trim()) return;
    let g: GameRecord;
    try { g = JSON.parse(text); } catch { invalid.push({ line: i + 1, reason: 'not JSON (torn write?)' }); return; }
    const reason = validateGame(g);
    if (reason) invalid.push({ line: i + 1, reason }); else games.push(g);
  });
  return { games, invalid };
}

// Engine A plays White in even-numbered games. Taken from the game number, not the engine names, which are equal in self-play.
export const toRow = (g: GameRecord, _a?: string): GameRow => ({ pairNo: g.pair, whiteSlot: (g.gameNo % 2) as 0 | 1, result: g.result, movesHash: g.movesHash, opening: g.opening });

export interface MatchReport {
  format: 'ucrn-match-report-1';
  config: Omit<MatchConfig, 'out'> & { out: string };
  engines: { a: EngineIdentity | undefined; b: EngineIdentity | undefined };
  hardware: ReturnType<typeof hardware>;
  games: number; newGames: number; invalidLines: number; tornBytesDropped: number; failures: { index: number; error: string }[];
  stats: ReturnType<typeof matchStats>;
  sprt: (SprtState & { decidedAtPairs: number | null; decidedVerdict: string | null }) | null;
  wallMs: number; gamesPerMinute: number; adjudicated: number;
}

export async function runMatch(cfg: MatchConfig, o: { factory?: EngineFactory; log?: (s: string) => void } = {}): Promise<MatchReport> {
  if (cfg.a === cfg.b && JSON.stringify(cfg.limitA) === JSON.stringify(cfg.limitB)) o.log?.('Note: both sides are the same engine with the same limit (pure self-play).');
  const factory = o.factory ?? new EngineFactory();
  const started = Date.now();
  const tornBytes = dropTornLine(cfg.out);
  if (tornBytes) o.log?.(`${cfg.out}: dropped a torn last line (${tornBytes} bytes) left by an interrupted run`);
  const before = readGames(cfg.out);
  const mine = before.games.filter(g => g.run === cfg.run);
  const done = new Set(mine.map(g => g.gameNo));
  const tasks = Array.from({ length: cfg.pairs }, (_, pair) => pair).filter(p => !done.has(2 * p) || !done.has(2 * p + 1));
  const all = [...mine];
  let decided: { pairs: number; verdict: string } | null = null;
  const sprtNow = () => cfg.sprt ? sprtState(countPairs(pairTotals(all.map(g => toRow(g, cfg.a)))), cfg.sprt) : null;
  const first = sprtNow();
  if (first && first.verdict !== 'continue') decided = { pairs: first.pairs, verdict: first.verdict };
  let newGames = 0;

  const { failures } = await runPool(factory, decided ? [] : tasks, async (pair, slot) => {
    const opening = sampleOpening(cfg.seed, pair, cfg.randomPlies, cfg.fens ?? []);
    const out: GameRecord[] = [];
    for (const gameNo of [2 * pair, 2 * pair + 1]) {
      if (done.has(gameNo)) continue;
      const aWhite = gameNo % 2 === 0;
      const [white, black] = aWhite ? [cfg.a, cfg.b] : [cfg.b, cfg.a];
      const limits = aWhite ? { white: cfg.limitA, black: cfg.limitB } : { white: cfg.limitB, black: cfg.limitA };
      const we = await slot.engine(white);
      const be = white === black ? we : await slot.engine(black);
      const played = await playGame(we, be, { opening, limits, adjudication: cfg.adjudication });
      const rec: GameRecord = {
        format: 'ucrn-game-1', id: `${cfg.run}:${gameNo}`, run: cfg.run, pair, gameNo, white, black, limits,
        opening: opening.name, startFen: opening.startFen, openingMoves: opening.moves, plies: played.plies,
        result: played.result, termination: played.termination,
        movesHash: movesHashOf(opening.startFen, [...opening.moves, ...played.plies.map(p => p.m)]), seed: cfg.seed, wallMs: played.wallMs,
      };
      const reason = validateGame(rec);
      if (reason) throw new Error(`game ${gameNo} failed validation: ${reason}`);
      appendFileSync(cfg.out, `${JSON.stringify(rec)}\n`);
      out.push(rec);
    }
    return out;
  }, {
    slots: cfg.slots, options: cfg.options,
    onError: (t, e, attempt) => o.log?.(`pair ${tasks[t]}: attempt ${attempt} failed: ${e.message}`),
    shouldStop: () => decided !== null,
    onResult: games => {
      all.push(...games); newGames += games.length;
      const s = sprtNow();
      if (s && !decided && s.verdict !== 'continue') { decided = { pairs: s.pairs, verdict: s.verdict }; o.log?.(`SPRT decided ${s.verdict} at ${s.pairs} pairs (LLR ${s.llr.toFixed(2)})`); }
      if (newGames % 20 < games.length) o.log?.(`${all.length} games${s ? `, LLR ${s.llr.toFixed(2)} [${s.lower.toFixed(2)}, ${s.upper.toFixed(2)}]` : ''}`);
    },
  });
  const final = sprtNow();
  const wallMs = Date.now() - started;
  const { out, ...rest } = cfg;
  return {
    format: 'ucrn-match-report-1', config: { ...rest, out },
    engines: { a: factory.identity(cfg.a), b: factory.identity(cfg.b) }, hardware: hardware(),
    games: all.length, newGames, invalidLines: before.invalid.length, tornBytesDropped: tornBytes, failures,
    stats: matchStats(all.map(g => toRow(g, cfg.a))),
    sprt: final && { ...final, decidedAtPairs: decided?.pairs ?? null, decidedVerdict: decided?.verdict ?? null },
    wallMs, gamesPerMinute: newGames / Math.max(1e-9, wallMs / 60_000),
    adjudicated: all.filter(g => g.termination.startsWith('adjudicated')).length,
  };
}
