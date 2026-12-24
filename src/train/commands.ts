// Subcommands of dist/ucrn-train.mjs other than "match" (which lives in src/cli/train.ts).
import { check, collectHuman, fit, modelSource, readHuman, sampleSides, tableOf } from './human.ts';
import { buildPuzzles, DEFAULT_PUZZLES } from './puzzles.ts';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { SearchLimit } from '../engine/limits.ts';
import { searchLimitValid } from '../engine/limits.ts';
import { materialModel, MODEL_KINDS, validateModel, type ModelKind } from '../mini/model.ts';
import { buildDataset, DEFAULT_BUILD, DEFAULT_EXTRACT, extractPositions, fileInfo, readJsonl, type LabelledSample } from './data.ts';
import { DEFAULT_IMPORT, importEvals } from './packed.ts';
import { sha256Hex } from './rng.ts';
import { ModelRegistry } from './registry.ts';
import { DEFAULT_TRAIN, type TrainConfig } from './trainer.ts';
import { hardware, readGames } from './match.ts';
import { gateModel, labelFile, trainModel } from './stages.ts';
import { cycleTable, DEFAULT_CYCLE, runCycles } from './cycle.ts';
import { movesHashOf, validateGame, type GameRecord } from './games.ts';

interface ServerGame { gameNo: number; pairNo: number; whiteSlot: 0 | 1; opening: string | null; startFen: string; openingPlies: number; moves: string; result: GameRecord['result']; termination: GameRecord['termination'] }
import { EngineFactory } from './engines.ts';
import { bench } from './bench.ts';
import { runLeague } from './league.ts';
import { analyseGame, type PendingGame } from './fairplay.ts';
import { describeEngine, MEASURED, measuredWith } from '../shared/fairplay-model.ts';
import { compareSystems, elo, glicko, printed, readRatedGames } from './ratings.ts';
import { visitedPositions } from './visited.ts';

export interface Command { help: string; run(args: string[]): Promise<void> }

const limit = (text: string): SearchLimit => {
  const [type, value] = text.split(':');
  const l = { type, value: Number(value) } as SearchLimit;
  if (!searchLimitValid(l)) throw new Error(`"${text}" is not a search limit; use nodes:N, depth:N or movetime:MS.`);
  return l;
};
const json = (path: string, data: unknown) => { mkdirSync(dirname(resolve(path)), { recursive: true }); writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`); };
const say = (s: string) => console.error(s);
const wholeNumber = (x: string, name: string) => { const n = Number(x); if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number of at least 1.`); return n; };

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
      const r = await labelFile({ positions: v.positions, teacher: v.teacher, deep: limit(v.deep), shallow: limit(v.shallow), out: v.out, max: v.max ? Number(v.max) : null, seed: Number(v.seed),
        slots: v.slots ? Number(v.slots) : undefined, freshFactoryPerChunk: !!v['fresh-factory-per-chunk'] });
      console.log(JSON.stringify(r));
    },
  },
  build: {
    help: '--labelled a.jsonl[,b.jsonl] --out DIR [--seed S] [--val 0.1] [--test 0.1] [--max-train N] [--difficulty-weight W] [--balance-phases] [--quiet-best]',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { labelled: { type: 'string' }, out: { type: 'string' }, seed: { type: 'string' }, val: { type: 'string' }, test: { type: 'string' }, 'max-train': { type: 'string' }, 'difficulty-weight': { type: 'string' }, 'balance-phases': { type: 'boolean' }, 'max-cp': { type: 'string' }, 'quiet-best': { type: 'boolean' } } });
      if (!v.labelled || !v.out) throw new Error('build needs --labelled and --out.');
      if (existsSync(join(v.out, 'manifest.json'))) throw new Error(`${v.out} already holds a dataset; datasets are never overwritten. Choose a new directory.`);
      const all: LabelledSample[] = [];
      for (const f of v.labelled.split(',')) for await (const s of readJsonl<LabelledSample>(f)) all.push(s);
      const o = { ...DEFAULT_BUILD, seed: Number(v.seed ?? DEFAULT_BUILD.seed), valFraction: Number(v.val ?? DEFAULT_BUILD.valFraction), testFraction: Number(v.test ?? DEFAULT_BUILD.testFraction),
        maxTrain: v['max-train'] ? Number(v['max-train']) : null, difficultyWeight: Number(v['difficulty-weight'] ?? 0), balancePhases: !!v['balance-phases'], maxAbsCp: Number(v['max-cp'] ?? DEFAULT_BUILD.maxAbsCp), ...(v['quiet-best'] ? { quietBest: true } : {}) };
      const m = buildDataset(all, v.labelled.split(',').map(f => fileInfo(f)), o, v.out);
      console.log(JSON.stringify({ version: m.version, counts: m.counts, dropped: m.dropped }, null, 1));
    },
  },
  'import-evals': {
    help: '--file a.jsonl.zst[,b.jsonl] --out DIR [--min-depth 20] [--max-cp 2000] [--max N] [--seed S] [--val 0.02] [--test 0.02] [--note TEXT]   evaluated positions in the Lichess open database format (CC0) as a training dataset; part of a download works',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { file: { type: 'string' }, out: { type: 'string' }, 'min-depth': { type: 'string' }, 'max-cp': { type: 'string' }, max: { type: 'string' }, seed: { type: 'string' }, val: { type: 'string' }, test: { type: 'string' }, note: { type: 'string', default: '' } } });
      if (!v.file || !v.out) throw new Error('import-evals needs --file and --out.');
      const d = DEFAULT_IMPORT, num = (x: string | undefined, y: number) => { const n = x === undefined ? y : Number(x); if (!Number.isFinite(n) || n < 0) throw new Error(`"${x}" is not a number of zero or more.`); return n; };
      const m = await importEvals(v.file.split(','), v.out, { minDepth: num(v['min-depth'], d.minDepth), maxAbsCp: Math.min(30_000, num(v['max-cp'], d.maxAbsCp)), max: v.max === undefined ? null : num(v.max, 0), seed: num(v.seed, d.seed), valFraction: num(v.val, d.valFraction), testFraction: num(v.test, d.testFraction) }, v.note, s => console.error(s));
      console.log(JSON.stringify({ version: m.version, counts: m.counts, dropped: m.dropped, source: m.source }, null, 1));
    },
  },
  visited: {
    help: '--data DIR [--model FILE] --out DIR --count N [--teacher shipped:stockfish-19-lite-single] [--teacher-limit nodes:2000] [--nodes 5000] [--per-search 24] [--seed 1] [--note TEXT]   positions the model’s own search asks it about, scored by a stronger engine; train on both: --data DIR,OUT',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { data: { type: 'string' }, model: { type: 'string' }, out: { type: 'string' }, count: { type: 'string' }, teacher: { type: 'string', default: 'shipped:stockfish-19-lite-single' }, 'teacher-limit': { type: 'string', default: 'nodes:2000' },
        nodes: { type: 'string', default: '5000' }, 'per-search': { type: 'string', default: '24' }, seed: { type: 'string', default: '1' }, note: { type: 'string', default: '' } } });
      if (!v.data || !v.out || !v.count) throw new Error('visited needs --data, --out and --count.');
      const whole = (x: string, name: string) => { const n = Number(x); if (!Number.isInteger(n) || n < 1) throw new Error(`${name} is a whole number of 1 or more.`); return n; };
      const text = v.model ? readFileSync(v.model, 'utf8') : null;
      const m = await visitedPositions({ data: v.data, model: text ? validateModel(JSON.parse(text)) : materialModel(), modelId: text ? sha256Hex(text) : 'material', teacher: v.teacher!, teacherLimit: limit(v['teacher-limit']!),
        nodes: whole(v.nodes!, '--nodes'), perRoot: whole(v['per-search']!, '--per-search'), count: whole(v.count, '--count'), seed: Number(v.seed), note: v.note! }, v.out, s => console.error(s));
      console.log(JSON.stringify({ version: m.version, counts: m.counts, dropped: m.dropped, source: m.source }, null, 1));
    },
  },
  puzzles: {
    help: '--file lichess_db_puzzle.csv.zst --out DIR [--per-band 900] [--seed 1] [--min-plays 800] [--min-popularity 88] [--max-deviation 85]   the site’s puzzles from the Lichess puzzle database (CC0); part of a download works',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { file: { type: 'string' }, out: { type: 'string' }, 'per-band': { type: 'string' }, seed: { type: 'string' }, 'min-plays': { type: 'string' }, 'min-popularity': { type: 'string' }, 'max-deviation': { type: 'string' } } });
      if (!v.file || !v.out) throw new Error('puzzles needs --file and --out.');
      const d = DEFAULT_PUZZLES, num = (x: string | undefined, y: number) => { const n = x === undefined ? y : Number(x); if (!Number.isFinite(n) || n < 0) throw new Error(`"${x}" is not a number of zero or more.`); return n; };
      const m = await buildPuzzles(v.file, v.out, { ...d, perBand: num(v['per-band'], d.perBand), seed: num(v.seed, d.seed), minPlays: num(v['min-plays'], d.minPlays), minPopularity: num(v['min-popularity'], d.minPopularity), maxDeviation: num(v['max-deviation'], d.maxDeviation) });
      console.log(JSON.stringify({ count: m.count, read: m.read, dropped: m.dropped, bands: m.bands.map(b => [b.band, b.count]), themes: m.themes }, null, 1));
    },
  },
  'human-moves': {
    help: '--pgn games.pgn[.zst] --out FILE.jsonl [--per-band 2400] [--seed 1] [--max-games N] [--leave-out names.txt] [--part K/N]   one scored choice from each sampled player in rated blitz and rapid games (Lichess open database format)',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { pgn: { type: 'string' }, out: { type: 'string' }, 'per-band': { type: 'string', default: '2400' }, seed: { type: 'string', default: '1' }, 'max-games': { type: 'string' }, 'leave-out': { type: 'string' }, part: { type: 'string', default: '1/1' } } });
      if (!v.pgn || !v.out) throw new Error('human-moves needs --pgn and --out.');
      const seed = wholeNumber(v.seed!, '--seed'), part = /^(\d+)\/(\d+)$/.exec(v.part!), [k, n] = [Number(part?.[1]), Number(part?.[2])];
      if (!(k >= 1 && k <= n)) throw new Error('--part is K/N, such as 2/3 for the second of three.');
      const skip = new Set(v['leave-out'] ? readFileSync(v['leave-out'], 'utf8').split('\n').map(s => s.trim().toLowerCase()).filter(Boolean) : []);
      const s = await sampleSides(v.pgn, wholeNumber(v['per-band']!, '--per-band'), seed, skip, v['max-games'] ? wholeNumber(v['max-games'], '--max-games') : Infinity);
      console.error(`${s.sides.length} players' sides from ${s.games} games`);
      const factory = new EngineFactory(), engine = await factory.start('shipped:stockfish-19-lite-single');
      try { console.log(JSON.stringify({ pgn: s.sha256, bytes: s.bytes, games: s.games, ...await collectHuman(engine, s.sides.filter((_, i) => i % n === k - 1), v.out, seed, m => console.error(m)) })); }
      finally { engine.dispose(); factory.dispose(); }
    },
  },
  'human-fit': {
    help: '--data FILE.jsonl[,FILE] [--out human-model.ts] [--from "in …"]   fits the practice partner to those choices, after checking it on players each fit has not seen',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { data: { type: 'string' }, out: { type: 'string' }, from: { type: 'string', default: 'in rated games' } } });
      if (!v.data) throw new Error('human-fit needs --data.');
      const { rows, players } = readHuman(v.data.split(',')), table = tableOf(rows), report = { ...check(table), players };
      if (v.out) writeFileSync(v.out, modelSource(fit(table), rows.length, players, v.from!));
      console.log(JSON.stringify(report, (_, x) => (typeof x === 'number' ? Math.round(x * 1e4) / 1e4 : x), 1));
    },
  },
  'rating-check': {
    help: '--pgn games.pgn[.zst] [--max N] [--warm 0.5] [--seed S]   how well the site’s rating rule predicts rated games of ordinary chess (Lichess open database format), against Elo and separate ratings by speed',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { pgn: { type: 'string' }, max: { type: 'string' }, warm: { type: 'string' }, seed: { type: 'string' } } });
      if (!v.pgn) throw new Error('rating-check needs --pgn.');
      const warm = Number(v.warm ?? 0.5);
      if (!(warm >= 0 && warm < 1)) throw new Error('--warm is a share of the games, from 0 up to 1.');
      const { games, skipped, sha256 } = await readRatedGames(v.pgn, v.max ? Number(v.max) : Infinity);
      if (games.length < 100) throw new Error(`Only ${games.length} rated games of ordinary chess were found; at least 100 are needed.`);
      const scores = compareSystems(games, [elo('Elo, one rating'), elo('Elo by speed', true), glicko('Glicko-2, one rating (the site)'), glicko('Glicko-2 by speed', true),
        printed('ratings printed in the file'), { name: 'coin toss', expect: () => 0.5, learn() {} }], warm, Number(v.seed ?? 1));
      const players = new Set(games.flatMap(g => [g.white, g.black])).size;
      console.error(`${games.length} games of ${players} players; scored on the last ${scores[0]!.games}. Log loss in bits: lower is better.`);
      for (const s of scores) console.error(`${s.name.padEnd(34)} ${s.logLoss.toFixed(4)}  Brier ${s.brier.toFixed(4)}${s.versusFirst ? `  against the first: ${s.versusFirst.map(x => (x > 0 ? '+' : '') + x.toFixed(4)).join(' to ')}` : ''}`);
      console.log(JSON.stringify({ file: sha256, games: games.length, skipped, players, scored: scores[0]!.games, scores }));
    },
  },
  train: {
    help: '--data DIR[,DIR] --registry DIR [--model linear|tapered|mlp|nnue] [--hidden 32] [--buckets 4] [--lambda 0.75] [--epochs 30] [--batch 512] [--lr-cp 2] [--lr-act 0.002] [--seed S] [--init MODEL_ID] [--l2 DECAY] [--anchor DECAY] [--select blended|result] [--patience N] [--lr-end SHARE] [--note TEXT]',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { buckets: { type: 'string' }, 'lr-end': { type: 'string' }, data: { type: 'string' }, registry: { type: 'string' }, model: { type: 'string' }, hidden: { type: 'string' }, lambda: { type: 'string' }, epochs: { type: 'string' }, batch: { type: 'string' }, 'lr-cp': { type: 'string' }, 'lr-act': { type: 'string' }, seed: { type: 'string' }, init: { type: 'string' }, note: { type: 'string', default: '' }, 'no-warm-start': { type: 'boolean' }, l2: { type: 'string' }, anchor: { type: 'string' }, select: { type: 'string' }, patience: { type: 'string' } } });
      if (!v.data || !v.registry) throw new Error('train needs --data and --registry.');
      if (v.model && !MODEL_KINDS.includes(v.model as ModelKind)) throw new Error(`--model is one of ${MODEL_KINDS.join(', ')}.`);
      if (v.select && v.select !== 'blended' && v.select !== 'result') throw new Error('--select is blended or result.');
      const cfg: TrainConfig = { ...DEFAULT_TRAIN, model: (v.model ?? DEFAULT_TRAIN.model) as ModelKind, hidden: Number(v.hidden ?? DEFAULT_TRAIN.hidden), lambda: Number(v.lambda ?? DEFAULT_TRAIN.lambda),
        epochs: Number(v.epochs ?? DEFAULT_TRAIN.epochs), batch: Number(v.batch ?? DEFAULT_TRAIN.batch), lrCp: Number(v['lr-cp'] ?? DEFAULT_TRAIN.lrCp), lrAct: Number(v['lr-act'] ?? DEFAULT_TRAIN.lrAct),
        seed: Number(v.seed ?? DEFAULT_TRAIN.seed), warmStart: !v['no-warm-start'], l2: Number(v.l2 ?? 0), patience: Number(v.patience ?? DEFAULT_TRAIN.patience),
        ...(v.anchor ? { anchor: Number(v.anchor) } : {}), ...(v.select ? { select: v.select as 'blended' | 'result' } : {}),
        ...(v.buckets ? { buckets: Number(v.buckets) } : {}), ...(v['lr-end'] ? { lrEnd: Number(v['lr-end']) } : {}) };
      const r = await trainModel({ data: v.data, registry: v.registry, cfg, init: v.init ?? null, note: v.note ?? '' });
      console.log(JSON.stringify(r));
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
      const r = await gateModel({ registry: v.registry, candidate: v.candidate, limit: limit(v.limit!), pairs: Number(v.pairs), sprt: v.sprt!, seed: Number(v.seed), randomPlies: Number(v['random-plies']),
        confirmFactor: Number(v['confirm-factor']), slots: v.slots ? Number(v.slots) : undefined });
      console.log(`${r.accepted ? 'ACCEPTED' : 'REJECTED'}: ${r.reason}`);
    },
  },
  fairplay: {
    help: '--server URL [--engine SPEC] [--deep nodes:N] [--shallow nodes:M] [--games N] [--dry-run]   analyse finished rated games for fair play (UCRN_ADMIN_SECRET)',
    async run(args) {
      const { values: v } = parseArgs({ args, options: { server: { type: 'string' }, engine: { type: 'string', default: MEASURED.engine }, deep: { type: 'string', default: MEASURED.deep },
        shallow: { type: 'string', default: MEASURED.shallow }, games: { type: 'string', default: '50' }, 'dry-run': { type: 'boolean' } } });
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
      const engineText = describeEngine(v.engine!, `(${id?.idName ?? '?'}, sha256 ${id?.sha256?.slice(0, 16) ?? '?'}${id?.modelSha256 ? `, model ${id.modelSha256.slice(0, 16)}` : ''})`, v.deep!, v.shallow!);
      if (!measuredWith(engineText)) say(`The scoring was measured with ${MEASURED.engine}, deep ${MEASURED.deep}, shallow ${MEASURED.shallow}. Games analysed with anything else are stored for you to read, but not scored.`);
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
  cycle: {
    help: '--dir DIR [--cycles 1] [--self-play nodes:3000] [--pairs 150] [--teacher champion|SPEC] [--deep nodes:20000] [--shallow nodes:2000]\n'
      + '            [--window 3] [--hold-out 0.1] [--quiet-best] [--model linear|tapered|mlp|nnue] [--lambda 0.75] [--anchor 0] [--select blended|result]\n'
      + '            [--gate-limit nodes:5000] [--gate-pairs 300] [--sprt 0,20] [--confirm-factor 2] [--slots N] [--seed 1]\n'
      + '            the whole loop, resumable: self-play, positions, labels, dataset (last --window cycles), train, gate',
    async run(args) {
      const { values: v } = parseArgs({ args, options: {
        dir: { type: 'string' }, cycles: { type: 'string', default: '1' }, seed: { type: 'string' }, slots: { type: 'string' },
        'self-play': { type: 'string' }, pairs: { type: 'string' }, 'random-plies': { type: 'string' },
        teacher: { type: 'string' }, deep: { type: 'string' }, shallow: { type: 'string' }, window: { type: 'string' }, 'hold-out': { type: 'string' }, 'quiet-best': { type: 'boolean' },
        model: { type: 'string' }, hidden: { type: 'string' }, lambda: { type: 'string' }, anchor: { type: 'string' }, select: { type: 'string' }, epochs: { type: 'string' },
        'gate-limit': { type: 'string' }, 'gate-pairs': { type: 'string' }, sprt: { type: 'string' }, 'confirm-factor': { type: 'string' }, 'gate-random-plies': { type: 'string' },
      } });
      if (!v.dir) throw new Error('cycle needs --dir.');
      const d = DEFAULT_CYCLE, num = (x: string | undefined, def: number) => (x === undefined ? def : Number(x));
      if (v.model && !MODEL_KINDS.includes(v.model as ModelKind)) throw new Error(`--model is one of ${MODEL_KINDS.join(', ')}.`);
      if (v.select && v.select !== 'blended' && v.select !== 'result') throw new Error('--select is blended or result.');
      const cycles = await runCycles({
        dir: v.dir, cycles: num(v.cycles, 1), seed: num(v.seed, d.seed), ...(v.slots ? { slots: Number(v.slots) } : {}),
        selfPlay: v['self-play'] ? limit(v['self-play']) : d.selfPlay, pairs: num(v.pairs, d.pairs), randomPlies: num(v['random-plies'], d.randomPlies),
        teacher: v.teacher ?? d.teacher, deep: v.deep ? limit(v.deep) : d.deep, shallow: v.shallow ? limit(v.shallow) : d.shallow,
        window: num(v.window, d.window), holdOut: num(v['hold-out'], d.holdOut), quietBest: !!v['quiet-best'],
        train: { ...d.train, model: (v.model ?? d.train.model) as ModelKind, hidden: num(v.hidden, d.train.hidden), lambda: num(v.lambda, d.train.lambda),
          anchor: num(v.anchor, d.train.anchor ?? 0), select: (v.select ?? d.train.select) as 'blended' | 'result', epochs: num(v.epochs, d.train.epochs) },
        gate: { limit: v['gate-limit'] ? limit(v['gate-limit']) : d.gate.limit, pairs: num(v['gate-pairs'], d.gate.pairs), sprt: v.sprt ?? d.gate.sprt,
          randomPlies: num(v['gate-random-plies'], d.gate.randomPlies), confirmFactor: num(v['confirm-factor'], d.gate.confirmFactor) },
      });
      console.log(cycleTable(cycles));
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

