// The whole training loop in one resumable command: the champion plays itself, its games become positions, a teacher labels
// them, a dataset is built from the last few cycles' data, a candidate is trained from the champion, and the candidate must win
// a gate in real games to become the next champion. Every stage writes its output into the cycle's folder and is skipped when
// that output is already there, so an interrupted run carries on where it stopped. Nothing is promoted by a loss.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SearchLimit } from '../engine/limits.ts';
import { materialModel } from '../mini/model.ts';
import { buildDataset, DEFAULT_BUILD, DEFAULT_EXTRACT, extractPositions, fileInfo, readJsonl, type LabelledSample } from './data.ts';
import { readGames, runMatch } from './match.ts';
import { ModelRegistry } from './registry.ts';
import { deriveSeed } from './rng.ts';
import { gateModel, labelFile, trainModel, type GateOutcome, type TrainOutcome } from './stages.ts';
import { DEFAULT_TRAIN, type TrainConfig } from './trainer.ts';

export interface CycleOptions {
  dir: string; cycles: number; seed: number; slots?: number;
  /** Self-play: the champion at this limit against itself at twice it (equal fixed nodes would repeat every game). */
  selfPlay: SearchLimit; pairs: number; randomPlies: number;
  /** 'champion' labels with the current champion's own deeper search; any other engine spec is used as given. */
  teacher: string; deep: SearchLimit; shallow: SearchLimit;
  /** Datasets use the labelled positions of this many most recent cycles (a replay buffer), this one included. */
  window: number; quietBest: boolean;
  /** The share of opening groups held out for validation, and again for testing. */
  holdOut: number;
  train: TrainConfig;
  gate: { limit: SearchLimit; pairs: number; sprt: string; randomPlies: number; confirmFactor: number };
}

export const DEFAULT_CYCLE: Omit<CycleOptions, 'dir'> = {
  cycles: 1, seed: 1, selfPlay: { type: 'nodes', value: 3000 }, pairs: 150, randomPlies: 6,
  teacher: 'champion', deep: { type: 'nodes', value: 20000 }, shallow: { type: 'nodes', value: 2000 },
  window: 3, quietBest: false, holdOut: 0.1,
  // Measured in games (docs/research/LOG.md, 2026-12-13): lambda 0.5 played worse; anchor, quiet-best and result-loss selection
  // showed no reliable gain. The defaults are the settings that were promoted twice in a row.
  train: { ...DEFAULT_TRAIN },
  gate: { limit: { type: 'nodes', value: 5000 }, pairs: 300, sprt: '0,20', randomPlies: 4, confirmFactor: 2 },
};

export interface CycleRecord {
  n: number; champion: string; startedAt: string; finishedAt?: string;
  games?: { file: string; games: number; newGames: number };
  positions?: { file: string; kept: number };
  labelled?: { file: string; labelled: number; failures: number };
  dataset?: { dir: string; version: string; train: number; val: number; test: number; sources: number };
  candidate?: TrainOutcome;
  gate?: Pick<GateOutcome, 'accepted' | 'verdict' | 'reason' | 'reports'>;
}
interface CycleState { format: 'ucrn-cycle-1'; options: Omit<CycleOptions, 'dir' | 'cycles' | 'slots'>; cycles: CycleRecord[] }

const say = (s: string) => console.error(s);
const spec = (reg: ModelRegistry, id: string) => `mini:${reg.pathOf(id)}`;

function saveState(file: string, st: CycleState) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(st, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** Runs (or resumes) training cycles in `o.dir`. Returns every cycle's record. */
export async function runCycles(o: CycleOptions): Promise<CycleRecord[]> {
  mkdirSync(o.dir, { recursive: true });
  const stateFile = join(o.dir, 'cycle.json'), regDir = join(o.dir, 'registry');
  // Hardware-only settings (slots) can change between resumes; everything that shapes the results cannot.
  const { dir: _d, cycles: _c, slots: _s, ...options } = o;
  const st: CycleState = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { format: 'ucrn-cycle-1', options, cycles: [] };
  // A folder keeps the settings it started with, so every cycle in it is comparable; change them in a new folder.
  const { slots: _old, ...stored } = st.options as typeof st.options & { slots?: number };
  st.options = stored;
  if (JSON.stringify(stored) !== JSON.stringify(options)) throw new Error(`${o.dir} was started with other settings (see cycle.json). Use a new folder, or the same settings.`);
  const reg = new ModelRegistry(regDir);
  if (!reg.read().champion) {
    const id = reg.add(materialModel(), { parent: null, dataset: null, train: null, metrics: null, note: 'material values 100/320/330/500/900, untrained baseline' }).id;
    reg.seedChampion(id, 'untrained material baseline (training cycle start)');
    say(`champion: ${id} (material)`);
  }
  // An unfinished cycle is resumed first and counts as one of the cycles asked for.
  const done = st.cycles.filter(c => c.finishedAt).length;
  for (let n = done + 1; n <= done + o.cycles; n++) {
    let c = st.cycles.find(x => x.n === n);
    if (!c) { c = { n, champion: reg.read().champion!, startedAt: new Date().toISOString() }; st.cycles.push(c); saveState(stateFile, st); }
    const cdir = join(o.dir, `cycle-${String(n).padStart(2, '0')}`);
    mkdirSync(cdir, { recursive: true });
    const champ = spec(reg, c.champion), seed = deriveSeed(o.seed, 'cycle', n);
    say(`\n== cycle ${n}: champion ${c.champion}`);

    if (!c.games) {
      const out = join(cdir, 'games.jsonl');
      const r = await runMatch({ run: `cycle-${n}-selfplay`, a: champ, b: champ, limitA: o.selfPlay, limitB: { ...o.selfPlay, value: o.selfPlay.value * 2 } as SearchLimit,
        pairs: o.pairs, seed, randomPlies: o.randomPlies, out, slots: o.slots, sprt: null }, { log: say });
      c.games = { file: out, games: r.games, newGames: r.newGames }; saveState(stateFile, st);
      say(`self-play: ${r.games} games`);
    }
    if (!c.positions) {
      const out = join(cdir, 'positions.jsonl');
      const { games } = readGames(c.games.file);
      const { samples } = extractPositions(games, DEFAULT_EXTRACT);
      writeFileSync(out, samples.map(s => JSON.stringify(s)).join('\n') + (samples.length ? '\n' : ''));
      c.positions = { file: out, kept: samples.length }; saveState(stateFile, st);
      say(`positions: ${samples.length}`);
    }
    if (!c.labelled) {
      const out = join(cdir, 'labelled.jsonl');
      const r = await labelFile({ positions: c.positions.file, teacher: o.teacher === 'champion' ? champ : o.teacher, deep: o.deep, shallow: o.shallow, out, max: null, seed, slots: o.slots });
      c.labelled = { file: out, labelled: r.labelled + r.alreadyLabelled, failures: r.failures }; saveState(stateFile, st);
    }
    if (!c.dataset) {
      const dir = join(cdir, 'data');
      // Newest first: a position labelled again by a later champion keeps the later label (the dataset keeps the first of each key).
      const files = st.cycles.filter(x => x.n > n - o.window && x.n <= n && x.labelled).sort((a, b) => b.n - a.n).map(x => x.labelled!.file);
      const manifestFile = join(dir, 'manifest.json');
      let m;
      if (existsSync(manifestFile)) m = JSON.parse(readFileSync(manifestFile, 'utf8'));
      else {
        const all: LabelledSample[] = [];
        for (const f of files) for await (const s of readJsonl<LabelledSample>(f)) all.push(s);
        m = buildDataset(all, files.map(f => fileInfo(f)), { ...DEFAULT_BUILD, seed: o.seed, valFraction: o.holdOut, testFraction: o.holdOut, ...(o.quietBest ? { quietBest: true } : {}) }, dir);
      }
      if (m.counts.val.samples < 200 || m.counts.test.samples < 200) {
        rmSync(dir, { recursive: true, force: true });
        throw new Error(`Cycle ${n}'s dataset holds out ${m.counts.val.samples} validation and ${m.counts.test.samples} test positions; training needs 200 of each. `
          + 'Start a new folder with more --pairs or a larger --hold-out.');
      }
      c.dataset = { dir, version: m.version, train: m.counts.train.samples, val: m.counts.val.samples, test: m.counts.test.samples, sources: files.length }; saveState(stateFile, st);
      say(`dataset: train ${m.counts.train.samples}, val ${m.counts.val.samples}, test ${m.counts.test.samples} from ${files.length} cycle(s)`);
    }
    if (!c.candidate) {
      const champModel = reg.read().models.find(x => x.id === c!.champion);
      const init = champModel?.kind === o.train.model ? c.champion : null;
      c.candidate = await trainModel({ data: c.dataset.dir, registry: regDir, cfg: o.train, init, note: `cycle ${n} in ${resolve(o.dir)}` });
      saveState(stateFile, st);
      say(`candidate ${c.candidate.id}: test result loss ${c.candidate.test.result.toFixed(5)} (champion ${c.candidate.parentTest?.result.toFixed(5) ?? '-'}, material ${c.candidate.materialTest.result.toFixed(5)})`);
    }
    if (!c.gate) {
      // A decision already in the registry (the run stopped after recording it) is taken as it is, not played again.
      const done = reg.read().decisions.find(d => d.candidate === c!.candidate!.id && d.champion === c!.champion && d.verdict !== 'seed');
      const g = done ? { accepted: done.accepted, verdict: done.verdict, reason: done.reason, reports: done.report ? done.report.split(',') : [] } : await gateModel({ registry: regDir, candidate: c.candidate.id, limit: o.gate.limit, pairs: o.gate.pairs, sprt: o.gate.sprt, seed: deriveSeed(o.seed, 'gate', n),
        randomPlies: o.gate.randomPlies, confirmFactor: o.gate.confirmFactor, slots: o.slots });
      c.gate = { accepted: g.accepted, verdict: g.verdict, reason: g.reason, reports: g.reports };
      c.finishedAt = new Date().toISOString(); saveState(stateFile, st);
      say(`${g.accepted ? 'PROMOTED' : 'REJECTED'}: ${g.reason}`);
    }
  }
  return st.cycles;
}

/** One line per cycle, for the terminal. */
export function cycleTable(cycles: CycleRecord[]): string {
  const rows = cycles.map(c => [String(c.n), c.champion, String(c.games?.games ?? '-'), String(c.dataset?.train ?? '-'), c.candidate?.id ?? '-',
    c.candidate ? c.candidate.test.result.toFixed(4) : '-', c.candidate?.parentTest ? c.candidate.parentTest.result.toFixed(4) : '-',
    c.gate ? (c.gate.accepted ? 'promoted' : `rejected (${c.gate.verdict})`) : 'running']);
  const head = ['cycle', 'champion', 'games', 'train', 'candidate', 'result loss', 'champion\'s', 'gate'];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i]!.length)));
  return [head, ...rows].map(r => r.map((x, i) => x.padEnd(w[i]!)).join('  ')).join('\n');
}
