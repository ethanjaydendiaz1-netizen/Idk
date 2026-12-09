// Subcommands of dist/ucrn-train.mjs other than "match" (which lives in src/cli/train.ts).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { SearchLimit } from '../engine/limits.ts';
import { searchLimitValid } from '../engine/limits.ts';
import { materialModel } from '../mini/model.ts';
import { buildDataset, DEFAULT_BUILD, DEFAULT_EXTRACT, extractPositions, fileInfo, labelPositions, loadSplit, readJsonl, type LabelledSample, type PositionSample } from './data.ts';
import { runMatch } from './match.ts';
import { ModelRegistry } from './registry.ts';
import { deriveSeed, rng, shuffle } from './rng.ts';
import { DEFAULT_TRAIN, encode, evaluateLoss, train, type TrainConfig } from './trainer.ts';
import { dropTornLine, hardware, readGames } from './match.ts';
import { EngineFactory } from './engines.ts';
import { bench } from './bench.ts';

export interface Command { help: string; run(args: string[]): Promise<void> }

const limit = (text: string): SearchLimit => {
  const [type, value] = text.split(':');
  const l = { type, value: Number(value) } as SearchLimit;
  if (!searchLimitValid(l)) throw new Error(`"${text}" is not a search limit; use nodes:N, depth:N or movetime:MS.`);
  return l;
};
const json = (path: string, data: unknown) => { mkdirSync(dirname(resolve(path)), { recursive: true }); writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`); };
const say = (s: string) => console.error(s);

export const commands: Record<string, Command> = {
  extract: {
    help: '--games a.jsonl[,b.jsonl] --out positions.jsonl [--skip-plies 8] [--max-cp 2500] [--all-moves]   quiet positions from validated games',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { games: { type: 'string' }, out: { type: 'string' }, 'skip-plies': { type: 'string' }, 'max-cp': { type: 'string' }, 'all-moves': { type: 'boolean' } } });
      if (!v.games || !v.out) throw new Error('extract needs --games and --out.');
      const games = [], invalid = [];
      for (const f of v.games.split(',')) { const r = readGames(f); games.push(...r.games); invalid.push(...r.invalid.map(x => ({ file: f, ...x }))); }
      if (invalid.length) say(`${invalid.length} game lines failed validation and were left out: ${invalid.slice(0, 3).map(x => `${x.file}:${x.line} ${x.reason}`).join('; ')}`);
      const { samples, stats } = extractPositions(games, { ...DEFAULT_EXTRACT, skipPlies: Number(v['skip-plies'] ?? DEFAULT_EXTRACT.skipPlies), maxAbsCp: Number(v['max-cp'] ?? DEFAULT_EXTRACT.maxAbsCp), quietOnly: !v['all-moves'] });
      mkdirSync(dirname(resolve(v.out)), { recursive: true });
      writeFileSync(v.out, samples.map(s => JSON.stringify(s)).join('\n') + '\n');
      console.log(JSON.stringify({ ...stats, invalidGames: invalid.length, sources: v.games.split(',').map(f => fileInfo(f)) }));
    },
  },
  label: {
    help: '--positions p.jsonl --teacher SPEC --deep nodes:N --shallow nodes:M --out labelled.jsonl [--max N --seed S] [--slots N]',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { positions: { type: 'string' }, teacher: { type: 'string' }, deep: { type: 'string' }, shallow: { type: 'string' }, out: { type: 'string' }, max: { type: 'string' }, seed: { type: 'string', default: '1' }, slots: { type: 'string' }, 'fresh-factory-per-chunk': { type: 'boolean' } } });
      if (!v.positions || !v.teacher || !v.deep || !v.shallow || !v.out) throw new Error('label needs --positions, --teacher, --deep, --shallow and --out.');
      let samples: PositionSample[] = [];
      for await (const s of readJsonl<PositionSample>(v.positions)) samples.push(s);
      // Resumable: positions already in the output are not labelled again.
      const done = new Set<string>();
      const torn = dropTornLine(v.out);
      if (torn) say(`dropped a torn last line (${torn} bytes) from ${v.out}`);
      for await (const s of readJsonl<LabelledSample>(v.out)) done.add(s.key);
      if (v.max) samples = shuffle(samples, rng(deriveSeed(Number(v.seed), 'label-subsample'))).slice(0, Number(v.max));
      const todo = samples.filter(s => !done.has(s.key));
      say(`${samples.length} positions chosen, ${done.size} already labelled, ${todo.length} to label`);
      const t0 = Date.now();
      // Labelled in chunks, each appended when done, so an interrupted run loses at most one chunk.
      let failures = 0;
      // One factory for the whole run: the teacher binary is read, hashed and copied once, not once per chunk.
      const factory = v['fresh-factory-per-chunk'] ? null : new EngineFactory();
      for (let i = 0; i < todo.length; i += 2000) {
        const chunk = todo.slice(i, i + 2000);
        const r = await labelPositions(chunk, v.teacher, limit(v.deep), limit(v.shallow), { slots: v.slots ? Number(v.slots) : undefined, factory: factory ?? new EngineFactory() });
        failures += r.failures.length;
        appendFileSync(v.out, r.labelled.map(s => JSON.stringify(s)).join('\n') + (r.labelled.length ? '\n' : ''));
        say(`${Math.min(i + 2000, todo.length)}/${todo.length} labelled (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
      }
      console.log(JSON.stringify({ labelled: todo.length - failures, failures, seconds: (Date.now() - t0) / 1000, positionsPerSecond: (todo.length - failures) / ((Date.now() - t0) / 1000) }));
    },
  },
  build: {
    help: '--labelled a.jsonl[,b.jsonl] --out DIR [--seed S] [--val 0.1] [--test 0.1] [--max-train N] [--difficulty-weight W] [--balance-phases]',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { labelled: { type: 'string' }, out: { type: 'string' }, seed: { type: 'string' }, val: { type: 'string' }, test: { type: 'string' }, 'max-train': { type: 'string' }, 'difficulty-weight': { type: 'string' }, 'balance-phases': { type: 'boolean' }, 'max-cp': { type: 'string' } } });
      if (!v.labelled || !v.out) throw new Error('build needs --labelled and --out.');
      if (existsSync(join(v.out, 'manifest.json'))) throw new Error(`${v.out} already holds a dataset; datasets are never overwritten. Choose a new directory.`);
      const all: LabelledSample[] = [];
      for (const f of v.labelled.split(',')) for await (const s of readJsonl<LabelledSample>(f)) all.push(s);
      const o = { ...DEFAULT_BUILD, seed: Number(v.seed ?? DEFAULT_BUILD.seed), valFraction: Number(v.val ?? DEFAULT_BUILD.valFraction), testFraction: Number(v.test ?? DEFAULT_BUILD.testFraction),
        maxTrain: v['max-train'] ? Number(v['max-train']) : null, difficultyWeight: Number(v['difficulty-weight'] ?? 0), balancePhases: !!v['balance-phases'], maxAbsCp: Number(v['max-cp'] ?? DEFAULT_BUILD.maxAbsCp) };
      const m = buildDataset(all, v.labelled.split(',').map(f => fileInfo(f)), o, v.out);
      console.log(JSON.stringify({ version: m.version, counts: m.counts, dropped: m.dropped }, null, 1));
    },
  },
  train: {
    help: '--data DIR --registry DIR [--model linear|mlp] [--hidden 32] [--lambda 0.75] [--epochs 30] [--batch 512] [--lr-cp 2] [--lr-act 0.002] [--seed S] [--init MODEL_ID] [--l2 DECAY] [--patience N] [--note TEXT]',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { data: { type: 'string' }, registry: { type: 'string' }, model: { type: 'string' }, hidden: { type: 'string' }, lambda: { type: 'string' }, epochs: { type: 'string' }, batch: { type: 'string' }, 'lr-cp': { type: 'string' }, 'lr-act': { type: 'string' }, seed: { type: 'string' }, init: { type: 'string' }, note: { type: 'string', default: '' }, 'no-warm-start': { type: 'boolean' }, l2: { type: 'string' }, patience: { type: 'string' } } });
      if (!v.data || !v.registry) throw new Error('train needs --data and --registry.');
      const cfg: TrainConfig = { ...DEFAULT_TRAIN, model: (v.model ?? 'linear') as 'linear' | 'mlp', hidden: Number(v.hidden ?? DEFAULT_TRAIN.hidden), lambda: Number(v.lambda ?? DEFAULT_TRAIN.lambda),
        epochs: Number(v.epochs ?? DEFAULT_TRAIN.epochs), batch: Number(v.batch ?? DEFAULT_TRAIN.batch), lrCp: Number(v['lr-cp'] ?? DEFAULT_TRAIN.lrCp), lrAct: Number(v['lr-act'] ?? DEFAULT_TRAIN.lrAct),
        seed: Number(v.seed ?? DEFAULT_TRAIN.seed), warmStart: !v['no-warm-start'], l2: Number(v.l2 ?? 0), patience: Number(v.patience ?? DEFAULT_TRAIN.patience) };
      const reg = new ModelRegistry(v.registry);
      const tr = loadSplit(v.data, 'train'), va = loadSplit(v.data, 'val'), te = loadSplit(v.data, 'test');
      const [dTrain, dVal, dTest] = [tr.samples, va.samples, te.samples].map(s => encode(s, cfg.lambda)) as [ReturnType<typeof encode>, ReturnType<typeof encode>, ReturnType<typeof encode>];
      say(`dataset ${tr.manifest.version.slice(0, 12)}: train ${dTrain.n}, val ${dVal.n}, test ${dTest.n}`);
      // Without held-out data there is no honest measure of fit; with very little, a "best epoch" is noise.
      if (dVal.n < 200 || dTest.n < 200) throw new Error(`Validation (${dVal.n}) and test (${dTest.n}) need at least 200 samples each; build the dataset from more games or more opening groups.`);
      const init = v.init ? JSON.parse(readFileSync(reg.pathOf(v.init), 'utf8')) : undefined;
      const t0 = Date.now();
      const result = train(dTrain, dVal, cfg, init, say);
      const material = materialModel();
      const metrics = {
        train: evaluateLoss(result.model, dTrain), val: evaluateLoss(result.model, dVal), test: evaluateLoss(result.model, dTest),
        reference: { materialVal: evaluateLoss(material, dVal), materialTest: evaluateLoss(material, dTest), constantHalfTest: { blended: mean(dTest.target, x => (0.5 - x) ** 2) } },
        epochs: result.epochs, bestEpoch: result.bestEpoch, stoppedEarly: result.stoppedEarly, seconds: (Date.now() - t0) / 1000,
      };
      const entry = reg.add(result.model, { parent: v.init ?? null, dataset: { dir: resolve(v.data), version: tr.manifest.version }, train: cfg, metrics, note: v.note });
      console.log(JSON.stringify({ id: entry.id, kind: entry.kind, val: metrics.val, test: metrics.test, materialTest: metrics.reference.materialTest, bestEpoch: result.bestEpoch, seconds: metrics.seconds }));
    },
  },
  champion: {
    help: '--registry DIR (--material | --model ID)   set the first champion (refused once one exists)',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { registry: { type: 'string' }, material: { type: 'boolean' }, model: { type: 'string' } } });
      if (!v.registry) throw new Error('champion needs --registry.');
      const reg = new ModelRegistry(v.registry);
      const id = v.material ? reg.add(materialModel(), { parent: null, dataset: null, train: null, metrics: null, note: 'material values 100/320/330/500/900, untrained baseline' }).id : v.model;
      if (!id) throw new Error('Give --material or --model.');
      reg.seedChampion(id, v.material ? 'untrained material baseline' : 'chosen by the operator');
      console.log(`champion: ${id}`);
    },
  },
  gate: {
    help: '--registry DIR --candidate ID [--limit nodes:20000] [--pairs 300] [--sprt 0,20] [--seed S] [--random-plies 4] [--slots N]   promote only on an SPRT win in real games',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { registry: { type: 'string' }, candidate: { type: 'string' }, limit: { type: 'string', default: 'nodes:20000' }, pairs: { type: 'string', default: '300' }, sprt: { type: 'string', default: '0,20' }, seed: { type: 'string', default: '1000' }, 'random-plies': { type: 'string', default: '4' }, slots: { type: 'string' } } });
      if (!v.registry || !v.candidate) throw new Error('gate needs --registry and --candidate.');
      const reg = new ModelRegistry(v.registry);
      const r = reg.read();
      if (!r.champion) throw new Error('There is no champion yet; set one with "champion".');
      if (r.champion === v.candidate) throw new Error('The candidate is the champion.');
      const [elo0, elo1, alpha, beta] = v.sprt.split(',').map(Number) as [number, number, number?, number?];
      const sprt = { elo0, elo1, alpha: alpha ?? 0.05, beta: beta ?? 0.05 };
      const cand = `mini:${reg.pathOf(v.candidate)}`, champ = `mini:${reg.pathOf(r.champion)}`;
      const tag = `gate-${v.candidate}-vs-${r.champion}-s${v.seed}`;
      const out = join(v.registry, 'gates', `${tag}.jsonl`), reportFile = join(v.registry, 'gates', `${tag}.report.json`);
      mkdirSync(dirname(out), { recursive: true });
      const l = limit(v.limit);
      const report = await runMatch({ run: tag, a: cand, b: champ, limitA: l, limitB: l, pairs: Number(v.pairs), seed: Number(v.seed), randomPlies: Number(v['random-plies']), sprt, out, slots: v.slots ? Number(v.slots) : undefined }, { log: say });
      json(reportFile, report);
      const verdict = report.sprt?.decidedVerdict ?? 'inconclusive';
      const accepted = verdict === 'h1';
      const st = report.stats;
      const reason = accepted
        ? `SPRT accepted H1 (candidate at least ${elo1} Elo better) after ${report.sprt!.decidedAtPairs} pairs; score ${st.all.score?.toFixed(3)} over ${st.all.games} games.`
        : verdict === 'h0' ? `SPRT accepted H0 (candidate not more than ${elo0} Elo better) after ${report.sprt!.decidedAtPairs} pairs; score ${st.all.score?.toFixed(3)}.`
        : `Inconclusive after ${report.sprt?.pairs} pairs (LLR ${report.sprt?.llr.toFixed(2)}); the champion stays. Score ${st.all.score?.toFixed(3)}.`;
      reg.record({ candidate: v.candidate, champion: r.champion, accepted, verdict, reason, report: reportFile });
      console.log(`${accepted ? 'ACCEPTED' : 'REJECTED'}: ${reason}`);
    },
  },
  bench: {
    help: '--engines SPEC[,SPEC] [--limit nodes:200000] [--threads 1[,2,4]] [--hash 16] [--report FILE]   NPS, branching factor, depth, memory',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { engines: { type: 'string' }, limit: { type: 'string', default: 'nodes:200000' }, threads: { type: 'string', default: '1' }, hash: { type: 'string', default: '16' }, report: { type: 'string' } } });
      if (!v.engines) throw new Error('bench needs --engines.');
      const rows = [];
      for (const spec of v.engines.split(',')) for (const t of v.threads.split(',').map(Number)) {
        const r = await bench(spec, { threads: t, hashMb: Number(v.hash), limit: limit(v.limit) });
        rows.push(r);
        console.log(`${spec.padEnd(34)} threads ${t}  nps ${String(r.nps).padStart(9)}  depth ${r.meanDepth}  ebf ${r.ebf ?? '-'}  rss ${r.rssMb ?? '-'} MB  (${r.positions} positions, ${(r.ms / 1000).toFixed(1)} s)`);
      }
      if (v.report) json(v.report, { format: 'ucrn-bench-1', hardware: hardware(), limit: limit(v.limit), rows });
    },
  },
  registry: {
    help: '--registry DIR   list models, the champion and every decision',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { registry: { type: 'string' } } });
      if (!v.registry) throw new Error('registry needs --registry.');
      const r = new ModelRegistry(v.registry).read();
      console.log(`champion: ${r.champion}`);
      for (const m of r.models) console.log(`${m.id} ${m.kind.padEnd(6)} ${m.status.padEnd(15)} ${m.note}`);
      for (const d of r.decisions) console.log(`${d.at} ${d.candidate} ${d.accepted ? 'accepted' : 'rejected'} (${d.verdict}): ${d.reason}`);
    },
  },
};

const mean = (a: Float64Array, f: (x: number) => number) => { let s = 0; for (const x of a) s += f(x); return s / Math.max(1, a.length); };
