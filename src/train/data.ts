// Training data: positions from validated games, labels from a teacher engine, and versioned datasets with leak-free splits.
//
//   extract  games.jsonl -> positions.jsonl   quiet positions, deduplicated, each with its game, opening group and game result
//   label    positions   -> labelled.jsonl    a deep and a shallow teacher search per position (score, WDL, best move, PV, depth, nodes)
//   build    labelled    -> dataset dir       selection, train/val/test split by opening group, manifest with checksums
//
// Every line keeps its provenance (game id, run, ply, teacher identity and limits), so any sample can be traced and reproduced.
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { parseUci } from 'chessops/util';
import { positionKey } from '../shared/positions.ts';
import { fromWhite, summarise } from '../shared/uci.ts';
import type { SearchLimit } from '../engine/limits.ts';
import { expectedScore } from '../mini/model.ts';
import { EngineFactory, type EngineIdentity } from './engines.ts';
import { positionsOf, type GameRecord } from './games.ts';
import { readGames } from './match.ts';
import { runPool } from './pool.ts';
import { deriveSeed, rng, sha256Hex, shuffle, unitHash } from './rng.ts';

export interface PositionSample {
  fen: string; key: string;
  /** Games whose positions are correlated share a group: the opening (start position plus opening moves). Splits are made by group. */
  group: string; game: string; ply: number;
  /** Every opening group the position was reached from (the first is `group`). Used to keep splits free of shared positions. */
  groups: string[];
  /** Non-pawn material in pawn units (queen 9, rook 5, minor 3), both sides: 62 at the start, 0 in pawn endings. */
  phase: number;
  played: string; gameCp: number | null; result: number; // result from White's side: 1, 0.5 or 0
  occurrences: number;
}
export interface TeacherSearch { cp: number | null; mate: number | null; wdl: [number, number, number] | null; best: string | null; pv: string[]; depth: number | null; nodes: number | null }
export interface LabelledSample extends PositionSample {
  teacher: { spec: string; sha256: string; deep: SearchLimit; shallow: SearchLimit };
  deep: TeacherSearch; shallow: TeacherSearch;
  /** Expected score for White from the deep search (WDL when reported, else the logistic of centipawns; mate is 0 or 1). */
  target: number;
  /** How much the label moved between the shallow and the deep search: |expected-score change| + 0.25 if the best move changed. */
  difficulty: number;
}

const PHASE_VALUE: Record<string, number> = { knight: 3, bishop: 3, rook: 5, queen: 9 };
export function phaseOf(pos: Chess): number {
  let p = 0;
  for (const sq of pos.board.occupied) p += PHASE_VALUE[pos.board.getRole(sq)!] ?? 0;
  return p;
}
export const phaseBucket = (phase: number) => (phase >= 46 ? 'opening' : phase >= 20 ? 'middlegame' : 'endgame');

/** `allowUnscored` keeps positions whose move carries no engine score (games imported from the server store none); a teacher labels them anyway. */
export interface ExtractOptions { skipPlies: number; maxAbsCp: number; quietOnly: boolean; skipInCheck: boolean; allowUnscored?: boolean }
export const DEFAULT_EXTRACT: ExtractOptions = { skipPlies: 8, maxAbsCp: 2500, quietOnly: true, skipInCheck: true };

/** Positions worth learning a static evaluation from: not in check, the move played was quiet, the score not a mate or extreme. */
export function extractPositions(games: GameRecord[], o: ExtractOptions = DEFAULT_EXTRACT): { samples: PositionSample[]; stats: Record<string, number> } {
  const byKey = new Map<string, PositionSample>();
  const stats = { games: games.length, considered: 0, skippedEarly: 0, skippedCheck: 0, skippedNoisy: 0, skippedScore: 0, duplicates: 0, kept: 0 };
  for (const g of games) {
    const result = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
    const group = sha256Hex(`${g.startFen} ${g.openingMoves.join(' ')}`).slice(0, 16);
    const fens = positionsOf(g);
    g.plies.forEach((p, i) => {
      stats.considered++;
      if (i < o.skipPlies) { stats.skippedEarly++; return; }
      const pos = Chess.fromSetup(parseFen(fens[i]!).unwrap()).unwrap();
      if (o.skipInCheck && pos.isCheck()) { stats.skippedCheck++; return; }
      if (o.quietOnly) {
        const m = parseUci(p.m) as { from: number; to: number; promotion?: string } | undefined;
        const them = pos.board[pos.turn === 'white' ? 'black' : 'white'];
        if (!m || m.promotion || them.has(m.to) || (pos.board.getRole(m.from) === 'pawn' && m.to === pos.epSquare)) { stats.skippedNoisy++; return; }
      }
      if (p.mate !== null || (p.cp === null ? !o.allowUnscored : Math.abs(p.cp) > o.maxAbsCp)) { stats.skippedScore++; return; }
      const key = positionKey(fens[i]!);
      const seen = byKey.get(key);
      if (seen) { seen.occurrences++; stats.duplicates++; if (!seen.groups.includes(group)) seen.groups.push(group); return; }
      byKey.set(key, { fen: fens[i]!, key, group, groups: [group], game: g.id, ply: g.openingMoves.length + i, phase: phaseOf(pos), played: p.m, gameCp: p.cp, result, occurrences: 1 });
    });
  }
  const samples = [...byKey.values()];
  stats.kept = samples.length;
  return { samples, stats };
}

function teacherSearch(rawLines: string[], best: string | null, side: 'w' | 'b'): TeacherSearch {
  const line = summarise(rawLines).find(l => l.multipv === 1);
  const w = line ? fromWhite(line, side) : null;
  return { cp: w?.score?.type === 'cp' ? w.score.value : null, mate: w?.score?.type === 'mate' ? w.score.value : null, wdl: w?.wdl ?? null, best, pv: (line?.pv ?? []).slice(0, 8), depth: line?.depth ?? null, nodes: line?.nodes ?? null };
}

/** Expected score for White from one search: WDL if reported, else the logistic of centipawns; a mate is a certain result. */
export function expectedOf(t: TeacherSearch): number | null {
  if (t.mate !== null) return t.mate > 0 ? 1 : 0;
  if (t.wdl) return (t.wdl[0] + t.wdl[1] / 2) / 1000;
  return t.cp === null ? null : expectedScore(t.cp);
}

export async function labelPositions(samples: PositionSample[], teacher: string, deep: SearchLimit, shallow: SearchLimit, o: { slots?: number; factory?: EngineFactory; onProgress?: (done: number) => void } = {}) {
  const factory = o.factory ?? new EngineFactory();
  let done = 0;
  const { results, failures } = await runPool(factory, samples, async (s, slot) => {
    const engine = await slot.engine(teacher);
    const side = s.fen.split(' ')[1] as 'w' | 'b';
    const d = await engine.analyse({ fen: s.fen, limit: deep }, { wallTimeoutMs: 60_000 });
    const sh = await engine.analyse({ fen: s.fen, limit: shallow }, { wallTimeoutMs: 60_000 });
    if (d.completion !== 'complete' || sh.completion !== 'complete') throw new Error(`teacher search ${d.completion}/${sh.completion}`);
    const deepS = teacherSearch(d.rawLines, d.bestMove, side), shallowS = teacherSearch(sh.rawLines, sh.bestMove, side);
    const target = expectedOf(deepS), low = expectedOf(shallowS);
    if (target === null || low === null) throw new Error('teacher gave no score');
    if (++done % 500 === 0) o.onProgress?.(done);
    return { deepS, shallowS, target, difficulty: Math.abs(target - low) + (deepS.best !== shallowS.best ? 0.25 : 0) };
  }, { slots: o.slots });
  const id: EngineIdentity | undefined = factory.identity(teacher);
  const labelled: LabelledSample[] = [];
  results.forEach((r, i) => {
    if (!r) return;
    labelled.push({ ...samples[i]!, teacher: { spec: teacher, sha256: id?.sha256 ?? 'unknown', deep, shallow }, deep: r.deepS, shallow: r.shallowS, target: r.target, difficulty: Math.round(r.difficulty * 1e4) / 1e4 });
  });
  return { labelled, failures, teacher: id };
}

// ---------------------------------------------------------------- datasets

export interface BuildOptions {
  seed: number;
  /** Fractions of opening groups for validation and test; the rest is training. */
  valFraction: number; testFraction: number;
  /** Cap on training samples after selection (validation and test are never subsampled, so they stay comparable). */
  maxTrain: number | null;
  /** Weight of difficulty in sampling the training set: probability is proportional to 1 + w * difficulty. 0 is uniform. */
  difficultyWeight: number;
  /** Resample training data so opening, middlegame and endgame are as equal as the data allows. */
  balancePhases: boolean;
  /** Drop samples whose deep score is a mate or beyond this many centipawns (outliers for a static evaluation). */
  maxAbsCp: number;
  /**
   * Drop samples whose teacher's best move is a capture or a promotion: the score there depends on a tactic a static evaluation
   * cannot see. Applies to every split (recorded in the manifest). Left out of the options when off, so older manifests match.
   */
  quietBest?: boolean;
}
export const DEFAULT_BUILD: BuildOptions = { seed: 1, valFraction: 0.1, testFraction: 0.1, maxTrain: null, difficultyWeight: 0, balancePhases: false, maxAbsCp: 2500 };

export interface DatasetManifest {
  format: 'ucrn-train-dataset-1';
  version: string; // SHA-256 of this manifest without the version field
  sources: { file: string; sha256: string; lines: number }[];
  options: BuildOptions;
  splitRule: string;
  counts: Record<'train' | 'val' | 'test', { samples: number; groups: number; phases: Record<string, number> }>;
  dropped: Record<string, number>;
  files: Record<'train' | 'val' | 'test', { file: string; sha256: string; lines: number }>;
  teachers: string[];
}

export function splitOf(group: string, seed: number, o: Pick<BuildOptions, 'valFraction' | 'testFraction'>): 'train' | 'val' | 'test' {
  const u = unitHash(`${seed}:${group}`);
  return u < o.testFraction ? 'test' : u < o.testFraction + o.valFraction ? 'val' : 'train';
}

/**
 * Builds a dataset from labelled samples. Splits are by opening group, then any position key that occurs in more than one split
 * is kept only in training, so no validation or test position is ever trained on. Selection applies to training only.
 */
export function buildDataset(labelled: LabelledSample[], sources: DatasetManifest['sources'], o: BuildOptions, dir: string): DatasetManifest {
  const dropped: Record<string, number> = { outlier: 0, crossSplitDuplicate: 0, duplicateKey: 0, sampledOut: 0, ...(o.quietBest ? { tacticalBest: 0 } : {}) };
  const byKey = new Map<string, LabelledSample>();
  for (const s of labelled) {
    if (s.deep.mate !== null || s.deep.cp === null || Math.abs(s.deep.cp) > o.maxAbsCp) { dropped.outlier!++; continue; }
    if (o.quietBest && tacticalMove(s.fen, s.deep.best)) { dropped.tacticalBest!++; continue; }
    const have = byKey.get(s.key);
    if (have) { dropped.duplicateKey!++; continue; }
    byKey.set(s.key, s);
  }
  // A position reached from several opening groups (or labelled in several files) is stored once above, under its first group.
  // Its other groups may fall in other splits; collect every split it touches.
  const keySplits = new Map<string, Set<string>>();
  for (const s of labelled) {
    const set = keySplits.get(s.key) ?? new Set<string>();
    for (const g of s.groups ?? [s.group]) set.add(splitOf(g, o.seed, o));
    keySplits.set(s.key, set);
  }
  const split: Record<'train' | 'val' | 'test', LabelledSample[]> = { train: [], val: [], test: [] };
  for (const s of byKey.values()) {
    const splits = keySplits.get(s.key)!;
    let where = splitOf(s.group, o.seed, o);
    if (splits.size > 1) { if (where !== 'train') dropped.crossSplitDuplicate!++; where = 'train'; }
    split[where].push(s);
  }
  // Selection, training only.
  const random = rng(deriveSeed(o.seed, 'select'));
  let train = split.train;
  if (o.balancePhases) {
    const buckets = new Map<string, LabelledSample[]>();
    for (const s of train) { const b = phaseBucket(s.phase); buckets.set(b, [...(buckets.get(b) ?? []), s]); }
    const smallest = Math.min(...[...buckets.values()].map(b => b.length));
    const per = Math.max(smallest, Math.floor(train.length / (3 * 2))); // never cut a bucket below half an even share
    train = [...buckets.values()].flatMap(b => b.length <= per ? b : weightedSample(b, per, o.difficultyWeight, random));
  }
  if (o.maxTrain !== null && train.length > o.maxTrain) train = weightedSample(train, o.maxTrain, o.difficultyWeight, random);
  dropped.sampledOut = split.train.length - train.length;
  split.train = shuffle(train, rng(deriveSeed(o.seed, 'order')));
  // Validation and test in a fixed, content-defined order.
  split.val.sort((a, b) => a.key.localeCompare(b.key));
  split.test.sort((a, b) => a.key.localeCompare(b.key));

  mkdirSync(dir, { recursive: true });
  const files = {} as DatasetManifest['files'];
  const counts = {} as DatasetManifest['counts'];
  for (const name of ['train', 'val', 'test'] as const) {
    const text = split[name].map(s => JSON.stringify(s)).join('\n') + (split[name].length ? '\n' : '');
    writeFileSync(join(dir, `${name}.jsonl`), text);
    files[name] = { file: `${name}.jsonl`, sha256: sha256Hex(text), lines: split[name].length };
    const phases: Record<string, number> = { opening: 0, middlegame: 0, endgame: 0 };
    for (const s of split[name]) phases[phaseBucket(s.phase)]!++;
    counts[name] = { samples: split[name].length, groups: new Set(split[name].map(s => s.group)).size, phases };
  }
  const body: Omit<DatasetManifest, 'version'> = {
    format: 'ucrn-train-dataset-1', sources, options: o,
    splitRule: 'split = sha256(seed:openingGroup) against test/val fractions; a position key reached from groups in more than one split is kept in train only',
    counts, dropped, files, teachers: [...new Set(labelled.map(s => `${s.teacher.spec}@${s.teacher.sha256.slice(0, 16)} deep=${JSON.stringify(s.teacher.deep)} shallow=${JSON.stringify(s.teacher.shallow)}`))],
  };
  const manifest: DatasetManifest = { ...body, version: sha256Hex(JSON.stringify(body)) };
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Whether a move (UCI) in this position captures or promotes. Unknown or unparsable moves count as not tactical. */
export function tacticalMove(fen: string, uci: string | null): boolean {
  if (!uci) return false;
  const m = parseUci(uci);
  if (!m || !('from' in m)) return false;
  if (m.promotion) return true;
  const setup = parseFen(fen);
  if (setup.isErr) return false;
  const board = setup.value.board, mover = board.get(m.from);
  if (!mover) return false;
  const target = board.get(m.to);
  if (target && target.color !== mover.color) return true;
  return mover.role === 'pawn' && (m.from & 7) !== (m.to & 7);
}

/** Sampling without replacement, with probability proportional to 1 + w * difficulty (Efraimidis-Spirakis keys). */
function weightedSample<T extends { difficulty: number }>(items: T[], n: number, w: number, random: () => number): T[] {
  if (w === 0) return shuffle([...items], random).slice(0, n);
  return items.map(s => ({ s, k: Math.pow(random(), 1 / (1 + w * s.difficulty)) })).sort((a, b) => b.k - a.k).slice(0, n).map(x => x.s);
}

/** Loads one split, checking it against the manifest's checksum first: a dataset is untrusted input. */
export function loadSplit(dir: string, name: 'train' | 'val' | 'test'): { manifest: DatasetManifest; samples: LabelledSample[] } {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as DatasetManifest;
  const { version, ...body } = manifest;
  if (sha256Hex(JSON.stringify(body)) !== version) throw new Error(`${dir}/manifest.json does not match its version hash.`);
  const text = readFileSync(join(dir, manifest.files[name].file), 'utf8');
  if (sha256Hex(text) !== manifest.files[name].sha256) throw new Error(`${name}.jsonl does not match the checksum in the manifest.`);
  const samples = text.split('\n').filter(Boolean).map(l => JSON.parse(l) as LabelledSample);
  for (const s of samples) {
    if (typeof s.fen !== 'string' || typeof s.target !== 'number' || !(s.target >= 0 && s.target <= 1) || !(s.result === 0 || s.result === 0.5 || s.result === 1)) throw new Error(`malformed sample in ${name}.jsonl`);
    const setup = parseFen(s.fen);
    if (setup.isErr || Chess.fromSetup(setup.value).isErr) throw new Error(`illegal position in ${name}.jsonl: ${s.fen}`);
  }
  return { manifest, samples };
}

/**
 * Streams a JSONL file. A torn final line (an interrupted append) is skipped; an unreadable line anywhere else is an error,
 * because that is corruption rather than an interruption.
 */
export async function* readJsonl<T>(path: string): AsyncGenerator<T> {
  if (!existsSync(path)) return;
  let pending: string | null = null, n = 0;
  for await (const line of createInterface({ input: createReadStream(path) })) {
    n++;
    if (!line.trim()) continue;
    if (pending !== null) throw new Error(`${path}: line ${n - 1} is not valid JSON`);
    try { yield JSON.parse(line) as T; } catch { pending = line; }
  }
}
export const fileInfo = (path: string, file = path) => { const text = readFileSync(path, 'utf8'); return { file, sha256: sha256Hex(text), lines: text.split('\n').filter(Boolean).length }; };
export { readGames };
