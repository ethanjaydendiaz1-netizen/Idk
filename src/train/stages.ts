// The training pipeline's stages as functions: labelling, training and gating. The command line (commands.ts) and the
// training cycle (cycle.ts) both call these, so a stage behaves the same however it is started.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SearchLimit } from '../engine/limits.ts';
import { materialModel, type EvalModel } from '../mini/model.ts';
import { labelPositions, loadSplit, readJsonl, type LabelledSample, type PositionSample } from './data.ts';
import { EngineFactory } from './engines.ts';
import { dropTornLine, runMatch } from './match.ts';
import { isPacked, joinSets, loadPacked } from './packed.ts';
import { ModelRegistry } from './registry.ts';
import { deriveSeed, rng, shuffle } from './rng.ts';
import { encode, evaluateLoss, train, type LossReport, type TrainConfig } from './trainer.ts';

const say = (s: string) => console.error(s);
const writeJson = (path: string, data: unknown) => { mkdirSync(dirname(resolve(path)), { recursive: true }); writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`); };

export interface LabelOptions { positions: string; teacher: string; deep: SearchLimit; shallow: SearchLimit; out: string; max: number | null; seed: number; slots?: number; freshFactoryPerChunk?: boolean }
export interface LabelStats { labelled: number; failures: number; alreadyLabelled: number; seconds: number; positionsPerSecond: number }

/** Labels positions with a teacher's deep and shallow search. Resumable: positions already in the output are skipped. */
export async function labelFile(o: LabelOptions): Promise<LabelStats> {
  let samples: PositionSample[] = [];
  for await (const s of readJsonl<PositionSample>(o.positions)) samples.push(s);
  const done = new Set<string>();
  const torn = dropTornLine(o.out);
  if (torn) say(`dropped a torn last line (${torn} bytes) from ${o.out}`);
  for await (const s of readJsonl<LabelledSample>(o.out)) done.add(s.key);
  if (o.max !== null) samples = shuffle(samples, rng(deriveSeed(o.seed, 'label-subsample'))).slice(0, o.max);
  const todo = samples.filter(s => !done.has(s.key));
  say(`${samples.length} positions chosen, ${done.size} already labelled, ${todo.length} to label`);
  const t0 = Date.now();
  let failures = 0;
  // One factory for the whole run: the teacher binary is read, hashed and copied once, not once per chunk. Labelled in chunks,
  // each appended when done, so an interrupted run loses at most one chunk.
  const factory = o.freshFactoryPerChunk ? null : new EngineFactory();
  mkdirSync(dirname(resolve(o.out)), { recursive: true });
  for (let i = 0; i < todo.length; i += 2000) {
    const chunk = todo.slice(i, i + 2000);
    const r = await labelPositions(chunk, o.teacher, o.deep, o.shallow, { slots: o.slots, factory: factory ?? new EngineFactory() });
    failures += r.failures.length;
    if (r.failures.length) {
      const why = new Map<string, number>();
      for (const f of r.failures) why.set(f.error, (why.get(f.error) ?? 0) + 1);
      say(`${r.failures.length} positions not labelled: ${[...why].map(([e, n]) => `${n}x ${e}`).join('; ')}`);
    }
    appendFileSync(o.out, r.labelled.map(s => JSON.stringify(s)).join('\n') + (r.labelled.length ? '\n' : ''));
    say(`${Math.min(i + 2000, todo.length)}/${todo.length} labelled (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  }
  const seconds = (Date.now() - t0) / 1000;
  return { labelled: todo.length - failures, failures, alreadyLabelled: done.size, seconds, positionsPerSecond: seconds ? (todo.length - failures) / seconds : 0 };
}

export interface TrainOptions { data: string; registry: string; cfg: TrainConfig; init: string | null; note: string }
export interface TrainOutcome { id: string; kind: string; val: LossReport; test: LossReport; materialTest: LossReport; parentTest: LossReport | null; bestEpoch: number; seconds: number }

/** Trains a model on a dataset and adds it to the registry with its losses, and the material model's and the parent's for scale. */
export async function trainModel(o: TrainOptions): Promise<TrainOutcome> {
  const { cfg } = o;
  const reg = new ModelRegistry(o.registry);
  const dirs = o.data.split(','), packed = dirs.every(isPacked);
  if (dirs.length > 1 && !packed) throw new Error('Several datasets can be used together only when all of them are packed ones (import-evals, visited).');
  const load = (split: 'train' | 'val' | 'test') => {
    if (packed) {
      const parts = dirs.map(d => loadPacked(d, split)), rule = (m: { options: { seed: number; valFraction: number; testFraction: number } }) => `${m.options.seed}/${m.options.valFraction}/${m.options.testFraction}`;
      if (new Set(parts.map(p => rule(p.manifest))).size > 1) throw new Error('These datasets were split differently, so test positions of one could be training positions of another.');
      return { version: parts.map(p => p.manifest.version).join('+'), d: joinSets(parts.map(p => p.data)) };
    }
    const r = loadSplit(o.data, split);
    return { version: r.manifest.version, d: encode(r.samples, cfg.lambda) };
  };
  const { version, d: dTrain } = load('train'), dVal = load('val').d, dTest = load('test').d;
  if (packed && cfg.select === 'result') throw new Error('These positions have no game results, so --select result cannot be used.');
  say(`dataset ${version.split('+').map(v => v.slice(0, 12)).join(' + ')}: train ${dTrain.n}, val ${dVal.n}, test ${dTest.n}`);
  // Without held-out data there is no honest measure of fit; with very little, a "best epoch" is noise.
  if (dVal.n < 200 || dTest.n < 200) throw new Error(`Validation (${dVal.n}) and test (${dTest.n}) need at least 200 samples each; build the dataset from more games or more opening groups.`);
  const init = o.init ? JSON.parse(readFileSync(reg.pathOf(o.init), 'utf8')) as EvalModel : undefined;
  const t0 = Date.now();
  const result = train(dTrain, dVal, cfg, init, say);
  const material = materialModel();
  const metrics = {
    train: evaluateLoss(result.model, dTrain), val: evaluateLoss(result.model, dVal), test: evaluateLoss(result.model, dTest),
    reference: { materialVal: evaluateLoss(material, dVal), materialTest: evaluateLoss(material, dTest), parentTest: init ? evaluateLoss(init, dTest) : null,
      constantHalfTest: { blended: mean(dTest.target, x => (0.5 - x) ** 2) } },
    epochs: result.epochs, bestEpoch: result.bestEpoch, stoppedEarly: result.stoppedEarly, seconds: (Date.now() - t0) / 1000,
  };
  const entry = reg.add(result.model, { parent: o.init, dataset: { dir: dirs.map(d => resolve(d)).join(','), version }, train: cfg, metrics, note: o.note });
  return { id: entry.id, kind: entry.kind, val: metrics.val, test: metrics.test, materialTest: metrics.reference.materialTest, parentTest: metrics.reference.parentTest, bestEpoch: result.bestEpoch, seconds: metrics.seconds };
}

export interface GateOptions { registry: string; candidate: string; limit: SearchLimit; pairs: number; sprt: string; seed: number; randomPlies: number; confirmFactor: number; slots?: number }
export interface GateOutcome { accepted: boolean; verdict: string; reason: string; reports: string[]; champion: string }

/**
 * Plays the candidate against the champion: a screening SPRT, then (confirmFactor > 1) a confirmation at a larger budget with new
 * openings. Only H1 in every stage promotes. Each stage writes its games and report, and the decision is recorded in the registry.
 */
export async function gateModel(o: GateOptions): Promise<GateOutcome> {
  const factor = o.confirmFactor;
  if (!Number.isInteger(factor) || factor < 1 || factor > 16) throw new Error('--confirm-factor must be a whole number from 1 (no confirmation) to 16.');
  const reg = new ModelRegistry(o.registry);
  const r = reg.read();
  if (!r.champion) throw new Error('There is no champion yet; set one with "champion".');
  if (r.champion === o.candidate) throw new Error('The candidate is the champion.');
  const [elo0, elo1, alpha, beta] = o.sprt.split(',').map(Number) as [number, number, number?, number?];
  if (!(elo0 < elo1)) throw new Error('--sprt needs elo0 < elo1.');
  const sprt = { elo0, elo1, alpha: alpha ?? 0.05, beta: beta ?? 0.05 };
  const cand = `mini:${reg.pathOf(o.candidate)}`, champ = `mini:${reg.pathOf(r.champion)}`;
  const stages = factor > 1
    ? [{ name: 'screen', l: o.limit, seed: o.seed }, { name: 'confirm', l: { ...o.limit, value: o.limit.value * factor } as SearchLimit, seed: deriveSeed(o.seed, 'confirm') }]
    : [{ name: 'screen', l: o.limit, seed: o.seed }];
  const reports: string[] = [];
  let accepted = false, verdict = 'inconclusive', reason = '';
  for (const [i, stage] of stages.entries()) {
    const tag = `gate-${o.candidate}-vs-${r.champion}-s${o.seed}${i ? `-${stage.name}` : ''}`;
    const out = join(o.registry, 'gates', `${tag}.jsonl`), reportFile = join(o.registry, 'gates', `${tag}.report.json`);
    mkdirSync(dirname(out), { recursive: true });
    const report = await runMatch({ run: tag, a: cand, b: champ, limitA: stage.l, limitB: stage.l, pairs: o.pairs, seed: stage.seed, randomPlies: o.randomPlies, sprt, out, slots: o.slots }, { log: say });
    writeJson(reportFile, report);
    reports.push(reportFile);
    verdict = report.sprt?.decidedVerdict ?? 'inconclusive';
    accepted = verdict === 'h1';
    const st = report.stats, at = `${stage.name} at ${stage.l.type} ${stage.l.value}`;
    const elo = st.elo ? `, Elo ${st.elo.value.toFixed(0)} [${st.elo.low?.toFixed(0)}, ${st.elo.high?.toFixed(0)}]` : '';
    reason = accepted
      ? `${at}: SPRT accepted H1 (candidate at least ${elo1} Elo better) after ${report.sprt!.decidedAtPairs} pairs; score ${st.all.score?.toFixed(3)} over ${st.all.games} games${elo}.`
      : verdict === 'h0' ? `${at}: SPRT accepted H0 (candidate not more than ${elo0} Elo better) after ${report.sprt!.decidedAtPairs} pairs; score ${st.all.score?.toFixed(3)}${elo}.`
      : `${at}: inconclusive after ${report.sprt?.pairs} pairs (LLR ${report.sprt?.llr.toFixed(2)}); the champion stays. Score ${st.all.score?.toFixed(3)}${elo}.`;
    say(reason);
    if (!accepted) break;
  }
  if (accepted && stages.length > 1) reason = `Both stages accepted H1. ${reason}`;
  reg.record({ candidate: o.candidate, champion: r.champion, accepted, verdict, reason, report: reports.join(',') });
  return { accepted, verdict, reason, reports, champion: r.champion };
}

const mean = (a: Float64Array, f: (x: number) => number) => { let s = 0; for (const x of a) s += f(x); return s / Math.max(1, a.length); };
