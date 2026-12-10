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
import { movesHashOf, validateGame, type GameRecord } from './games.ts';

interface ServerGame { gameNo: number; pairNo: number; whiteSlot: 0 | 1; opening: string | null; startFen: string; openingPlies: number; moves: string; result: GameRecord['result']; termination: GameRecord['termination'] }
import { EngineFactory } from './engines.ts';
import { bench } from './bench.ts';
import { runLeague } from './league.ts';
import { analyseGame, type PendingGame } from './fairplay.ts';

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
    help: '--games a.jsonl[,b.jsonl] --out positions.jsonl [--skip-plies 8] [--max-cp 2500] [--all-moves] [--allow-unscored]   quiet positions from validated games',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { games: { type: 'string' }, out: { type: 'string' }, 'skip-plies': { type: 'string' }, 'max-cp': { type: 'string' }, 'all-moves': { type: 'boolean' }, 'allow-unscored': { type: 'boolean' } } });
      if (!v.games || !v.out) throw new Error('extract needs --games and --out.');
      const games = [], invalid = [];
      for (const f of v.games.split(',')) { const r = readGames(f); games.push(...r.games); invalid.push(...r.invalid.map(x => ({ file: f, ...x }))); }
      if (invalid.length) say(`${invalid.length} game lines failed validation and were left out: ${invalid.slice(0, 3).map(x => `${x.file}:${x.line} ${x.reason}`).join('; ')}`);
      const { samples, stats } = extractPositions(games, { ...DEFAULT_EXTRACT, skipPlies: Number(v['skip-plies'] ?? DEFAULT_EXTRACT.skipPlies), maxAbsCp: Number(v['max-cp'] ?? DEFAULT_EXTRACT.maxAbsCp), quietOnly: !v['all-moves'], allowUnscored: !!v['allow-unscored'] });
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
    help: '--registry DIR --candidate ID [--limit nodes:20000] [--pairs 300] [--sprt 0,20] [--seed S] [--random-plies 4] [--confirm-factor 2] [--slots N]   promote only on SPRT wins in real games: a screening match, then a confirmation at a larger budget (--confirm-factor 1 for one stage)',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { registry: { type: 'string' }, candidate: { type: 'string' }, limit: { type: 'string', default: 'nodes:20000' }, pairs: { type: 'string', default: '300' }, sprt: { type: 'string', default: '0,20' }, seed: { type: 'string', default: '1000' }, 'random-plies': { type: 'string', default: '4' }, slots: { type: 'string' }, 'confirm-factor': { type: 'string', default: '2' } } });
      if (!v.registry || !v.candidate) throw new Error('gate needs --registry and --candidate.');
      const factor = Number(v['confirm-factor']);
      if (!Number.isInteger(factor) || factor < 1 || factor > 16) throw new Error('--confirm-factor must be a whole number from 1 (no confirmation) to 16.');
      const reg = new ModelRegistry(v.registry);
      const r = reg.read();
      if (!r.champion) throw new Error('There is no champion yet; set one with "champion".');
      if (r.champion === v.candidate) throw new Error('The candidate is the champion.');
      const [elo0, elo1, alpha, beta] = v.sprt.split(',').map(Number) as [number, number, number?, number?];
      const sprt = { elo0, elo1, alpha: alpha ?? 0.05, beta: beta ?? 0.05 };
      const cand = `mini:${reg.pathOf(v.candidate)}`, champ = `mini:${reg.pathOf(r.champion)}`;
      const l = limit(v.limit);
      // Stage 1 screens at the given budget. Stage 2 (when factor > 1) confirms at factor × the budget with new openings; only H1
      // in every stage promotes. Each stage writes its own games and report, and both reports are recorded with the decision.
      const stages = factor > 1 ? [{ name: 'screen', l, seed: Number(v.seed) }, { name: 'confirm', l: { ...l, value: l.value * factor } as SearchLimit, seed: deriveSeed(Number(v.seed), 'confirm') }] : [{ name: 'screen', l, seed: Number(v.seed) }];
      const reports: string[] = [];
      let accepted = false, verdict = 'inconclusive', reason = '';
      for (const [i, stage] of stages.entries()) {
        const tag = `gate-${v.candidate}-vs-${r.champion}-s${v.seed}${i ? `-${stage.name}` : ''}`;
        const out = join(v.registry, 'gates', `${tag}.jsonl`), reportFile = join(v.registry, 'gates', `${tag}.report.json`);
        mkdirSync(dirname(out), { recursive: true });
        const report = await runMatch({ run: tag, a: cand, b: champ, limitA: stage.l, limitB: stage.l, pairs: Number(v.pairs), seed: stage.seed, randomPlies: Number(v['random-plies']), sprt, out, slots: v.slots ? Number(v.slots) : undefined }, { log: say });
        json(reportFile, report);
        reports.push(reportFile);
        verdict = report.sprt?.decidedVerdict ?? 'inconclusive';
        accepted = verdict === 'h1';
        const st = report.stats, at = `${stage.name} at ${stage.l.type} ${stage.l.value}`;
        reason = accepted
          ? `${at}: SPRT accepted H1 (candidate at least ${elo1} Elo better) after ${report.sprt!.decidedAtPairs} pairs; score ${st.all.score?.toFixed(3)} over ${st.all.games} games.`
          : verdict === 'h0' ? `${at}: SPRT accepted H0 (candidate not more than ${elo0} Elo better) after ${report.sprt!.decidedAtPairs} pairs; score ${st.all.score?.toFixed(3)}.`
          : `${at}: inconclusive after ${report.sprt?.pairs} pairs (LLR ${report.sprt?.llr.toFixed(2)}); the champion stays. Score ${st.all.score?.toFixed(3)}.`;
        say(reason);
        if (!accepted) break;
      }
      if (accepted && stages.length > 1) reason = `Both stages accepted H1. ${reason}`;
      reg.record({ candidate: v.candidate, champion: r.champion, accepted, verdict, reason, report: reports.join(',') });
      console.log(`${accepted ? 'ACCEPTED' : 'REJECTED'}: ${reason}`);
    },
  },
  fairplay: {
    help: '--server URL [--engine SPEC] [--deep nodes:N] [--shallow nodes:M] [--games N] [--dry-run]   analyse finished rated games for fair play (UCRN_ADMIN_SECRET)',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { server: { type: 'string' }, engine: { type: 'string', default: 'mini' }, deep: { type: 'string', default: 'nodes:200000' },
        shallow: { type: 'string', default: 'nodes:2000' }, games: { type: 'string', default: '50' }, 'dry-run': { type: 'boolean' } } });
      if (!v.server) throw new Error('fairplay needs --server.');
      const secret = process.env.UCRN_ADMIN_SECRET;
      if (!secret) throw new Error('Set UCRN_ADMIN_SECRET to the administrator secret.');
      const deep = limit(v.deep!), shallow = limit(v.shallow!);
      const origin = new URL(v.server).origin;
      const sess = await fetch(`${origin}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ secret }) });
      if (!sess.ok) throw new Error(`The administrator sign-in was refused (${sess.status}).`);
      const cookie = (sess.headers.get('set-cookie') ?? '').split(';')[0]!;
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(`${origin}/api${path}`, { method, headers: { 'content-type': 'application/json', origin, cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const b = await res.json().catch(() => null) as any;
        if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${b?.error?.message ?? ''}`);
        return b;
      };
      const want = Number(v.games);
      const factory = new EngineFactory();
      const engine = await factory.start(v.engine!);
      const id = factory.identity(v.engine!);
      const engineText = `${v.engine} (${id?.idName ?? '?'}, sha256 ${id?.sha256?.slice(0, 16) ?? '?'}${id?.modelSha256 ? `, model ${id.modelSha256.slice(0, 16)}` : ''}) deep ${v.deep} shallow ${v.shallow}`;
      let done = 0;
      try {
        while (done < want) {
          const { items } = await call('GET', `/admin/fairplay/pending?limit=${Math.min(10, want - done)}`) as { items: PendingGame[] };
          if (!items.length) break;
          const reports = [];
          for (const g of items) {
            const t = Date.now();
            const r = await analyseGame(engine, g, deep, shallow);
            reports.push({ gameId: g.id, white: r.white, black: r.black });
            say(`${g.id} ${g.variant} ${g.moves.length} plies${r.analysed ? '' : ' (signals only: not standard chess)'}: white ${r.white.matches}/${r.white.analysed} first choice, acpl ${r.white.analysed ? Math.round(r.white.cplSum / r.white.analysed) : '-'}; black ${r.black.matches}/${r.black.analysed}, acpl ${r.black.analysed ? Math.round(r.black.cplSum / r.black.analysed) : '-'} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
          }
          done += items.length;
          if (v['dry-run']) { console.log(JSON.stringify(reports)); break; }
          const res = await call('POST', '/admin/fairplay/reports', { engine: engineText, items: reports });
          for (const c of res.cases) if (c.status === 'open') say(`  case open: ${c.account} (score ${c.score})`);
        }
      } finally { engine.dispose(); factory.dispose(); }
      console.log(JSON.stringify({ analysedGames: done, engine: engineText }));
    },
  },
  league: {
    help: '--engines SPEC,SPEC[,..] --out games.jsonl [--gauntlet] [--limit nodes:10000] [--pairs 20] [--seed 1] [--random-plies 0]\n'
      + '            [--slots N] [--adjudicate] [--report FILE] [--run NAME]   every pairing in one pool; standings, pairwise Elo, ratings',
    async run(args) {
      const { values: v } = parseArgs({ args, options: {
        engines: { type: 'string' }, out: { type: 'string' }, gauntlet: { type: 'boolean' }, limit: { type: 'string', default: 'nodes:10000' },
        pairs: { type: 'string', default: '20' }, seed: { type: 'string', default: '1' }, 'random-plies': { type: 'string', default: '0' },
        slots: { type: 'string' }, adjudicate: { type: 'boolean' }, report: { type: 'string' }, run: { type: 'string' }, hash: { type: 'string', default: '16' },
      } });
      if (!v.engines || !v.out) throw new Error('league needs --engines and --out.');
      const engines = v.engines.split(',');
      const lim = limit(v.limit);
      const schedule = v.gauntlet ? 'gauntlet' as const : 'round-robin' as const;
      const r = await runLeague({
        run: v.run ?? `league|${engines.join(',')}|${JSON.stringify(lim)}|${v.seed}|${v['random-plies']}`,
        engines, schedule, limit: lim, pairs: Number(v.pairs), seed: Number(v.seed), randomPlies: Number(v['random-plies']),
        slots: v.slots ? Number(v.slots) : undefined, options: [['Threads', 1], ['Hash', Number(v.hash)]], out: v.out,
        adjudication: v.adjudicate ? { winCp: 1000, winMoves: 4, drawCp: 10, drawMoves: 8, drawAfter: 80 } : null,
      }, { log: say });
      console.log(`${r.games} games (${r.newGames} new, ${r.gamesPerMinute.toFixed(1)}/min${r.adjudicated ? `, ${r.adjudicated} adjudicated` : ''})`);
      const w = Math.max(8, ...engines.map(e => e.length)) + 2;
      console.log('Engine'.padEnd(w) + 'Games   +    =    -   Points  Rating');
      for (const s of r.standings) console.log(`${s.engine.padEnd(w)}${String(s.games).padStart(5)} ${String(s.wins).padStart(4)} ${String(s.draws).padStart(4)} ${String(s.losses).padStart(4)} ${s.points.toFixed(1).padStart(8)}  ${s.rating === null ? '   -' : s.rating.toFixed(0).padStart(5)}`);
      for (const p of r.pairings) console.log(`${p.a} v ${p.b}: score ${p.stats.all.score?.toFixed(3) ?? '-'}, ${p.stats.elo ? `Elo ${p.stats.elo.value.toFixed(0)} [${p.stats.elo.low?.toFixed(0)}, ${p.stats.elo.high?.toFixed(0)}]` : p.stats.eloNote}`);
      console.log(r.ratingNote);
      if (r.failures.length) console.log(`${r.failures.length} pairs failed: ${r.failures.map(f => f.error).join('; ')}`);
      if (v.report) json(v.report, r);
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
  'import-server': {
    help: '--server URL --experiment ID[,ID] --out games.jsonl   games played on a UCRN server, re-checked here, as training games (no engine scores)',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { server: { type: 'string' }, experiment: { type: 'string' }, out: { type: 'string' } } });
      if (!v.server || !v.experiment || !v.out) throw new Error('import-server needs --server, --experiment and --out.');
      const base = new URL(v.server);
      if (!['http:', 'https:'].includes(base.protocol)) throw new Error('--server must be an http or https address.');
      const have = new Set<string>();
      if (existsSync(v.out)) for (const g of readGames(v.out).games) have.add(g.id);
      let added = 0, refused = 0, skipped = 0;
      for (const id of v.experiment.split(',')) {
        if (!/^exp_[a-f0-9]+$/.test(id)) throw new Error(`"${id}" is not an experiment id.`);
        const res = await fetch(new URL(`/api/experiments/${id}/games`, base));
        if (!res.ok) throw new Error(`${id}: the server answered ${res.status}.`);
        const body = await res.json() as { items: ServerGame[] };
        const x = await (await fetch(new URL(`/api/experiments/${id}`, base))).json() as { engines?: { slot: number; engine: string; label: string; limit: SearchLimit }[] };
        const slot = (n: number) => x.engines?.find(e => e.slot === n);
        const lines: string[] = [];
        for (const g of body.items ?? []) {
          const gid = `${id}:${g.gameNo}`;
          if (have.has(gid)) { skipped++; continue; }
          // The server's game is untrusted input like any other: rebuilt here and validated from scratch.
          const all = typeof g.moves === 'string' && g.moves ? g.moves.split(' ') : [];
          const openingMoves = all.slice(0, g.openingPlies), played = all.slice(g.openingPlies);
          const w = slot(g.whiteSlot), b = slot(1 - g.whiteSlot);
          const rec: GameRecord = {
            format: 'ucrn-game-1', id: gid, run: `server:${base.host}:${id}`, pair: g.pairNo, gameNo: g.gameNo,
            white: w ? `${w.engine} (${w.label})` : `slot ${g.whiteSlot}`, black: b ? `${b.engine} (${b.label})` : `slot ${1 - g.whiteSlot}`,
            limits: { white: w?.limit ?? { type: 'nodes', value: 1 }, black: b?.limit ?? { type: 'nodes', value: 1 } },
            opening: g.opening ?? 'server', startFen: g.startFen, openingMoves,
            plies: played.map(m => ({ m, cp: null, mate: null, depth: null, nodes: null, wdl: null, ms: 0 })),
            result: g.result, termination: g.termination, movesHash: await movesHashOf(g.startFen, all), seed: 0, wallMs: 0,
          } as GameRecord;
          const bad = validateGame(rec);
          if (bad) { refused++; say(`${gid}: refused, ${bad}`); continue; }
          lines.push(JSON.stringify(rec)); have.add(gid); added++;
        }
        mkdirSync(dirname(resolve(v.out)), { recursive: true });
        if (lines.length) appendFileSync(v.out, lines.join('\n') + '\n');
      }
      console.log(JSON.stringify({ added, refused, alreadyPresent: skipped, note: 'no per-move scores; extract with --allow-unscored and label with a teacher' }));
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
