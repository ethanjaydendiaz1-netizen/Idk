// Parallel head-to-head benchmark.
//   node bench/run.js --a agent --b legacy --n 100 --arenas medium,small [--out file.json] [--cfg '{...}']
// Every seed is played twice with the spawn sides swapped, so both bots get
// the same mazes and the same starting positions.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { cpus } from 'node:os';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { runRound } from './match.js';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const o = { a: 'agent', b: 'legacy', n: 50, arenas: 'medium', seed0: 1000, out: null, cfg: '{}', workers: cpus().length, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (k === 'quiet') { o.quiet = true; continue; }
    o[k] = argv[++i];
  }
  o.n = +o.n; o.seed0 = +o.seed0; o.workers = +o.workers;
  o.arenas = o.arenas.split(',');
  o.cfg = JSON.parse(o.cfg);
  return o;
}

export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

// Aggregate results from the point of view of label A and label B.
export function summarize(results, labelA, labelB) {
  const agg = {};
  for (const lab of [labelA, labelB]) agg[lab] = { rounds: 0, wins: 0, losses: 0, draws: 0, shots: 0, kills: 0, selfKills: 0, deaths: 0, powerups: 0, nearMisses: 0, timeAlive: 0, latSum: 0, latP99: 0, latMax: 0, idleMove: 0, flips: 0 };
  for (const r of results) {
    r.bots.forEach((b, i) => {
      const lab = r.labels[i], a = agg[lab];
      a.rounds++;
      if (r.winner === i) a.wins++; else if (r.winner === null) a.draws++; else a.losses++;
      a.shots += b.shots; a.kills += b.kills; a.selfKills += b.selfKills; a.deaths += b.deaths;
      a.powerups += b.powerups; a.nearMisses += b.nearMisses; a.timeAlive += b.timeAlive;
      a.latSum += b.latMean; a.latP99 = Math.max(a.latP99, b.latP99); a.latMax = Math.max(a.latMax, b.latMax);
      a.idleMove += b.idleMoveFrac; a.flips += b.flipsPerSec;
    });
  }
  const out = {};
  for (const [lab, a] of Object.entries(agg)) {
    const n = a.rounds;
    out[lab] = {
      rounds: n, winRate: a.wins / n, winCI: wilson(a.wins, n), drawRate: a.draws / n, lossRate: a.losses / n,
      survivalS: a.timeAlive / n, shotsPerRound: a.shots / n, killsPerRound: a.kills / n,
      accuracy: a.shots ? a.kills / a.shots : 0, selfKillRate: a.selfKills / n, powerupsPerRound: a.powerups / n,
      nearMissesPerRound: a.nearMisses / n, latMeanMs: a.latSum / n, latP99Ms: a.latP99, latMaxMs: a.latMax,
      idleMoveFrac: a.idleMove / n, flipsPerSec: a.flips / n,
    };
  }
  return out;
}

export function fmt(summary) {
  const rows = [];
  for (const [lab, s] of Object.entries(summary)) {
    rows.push(`${lab.padEnd(22)} win ${(100 * s.winRate).toFixed(1).padStart(5)}% [${(100 * s.winCI[0]).toFixed(0)}–${(100 * s.winCI[1]).toFixed(0)}]  draw ${(100 * s.drawRate).toFixed(1).padStart(5)}%  surv ${s.survivalS.toFixed(1).padStart(5)}s  shots ${s.shotsPerRound.toFixed(1).padStart(5)}  acc ${(100 * s.accuracy).toFixed(1).padStart(5)}%  selfK ${(100 * s.selfKillRate).toFixed(1).padStart(5)}%  pu ${s.powerupsPerRound.toFixed(2)}  near ${s.nearMissesPerRound.toFixed(1).padStart(5)}  lat ${s.latMeanMs.toFixed(2)}/${s.latP99Ms.toFixed(1)}/${s.latMaxMs.toFixed(0)}ms  idleMove ${(100 * s.idleMoveFrac).toFixed(0)}%  flips ${s.flipsPerSec.toFixed(2)}/s`);
  }
  return rows.join('\n');
}

export async function runBench({ a, b, n, arenas, seed0, cfg, workers, labelA = a, labelB = b }) {
  const jobs = [];
  for (const arena of arenas) for (let k = 0; k < n; k++) {
    const seed = seed0 + k;
    jobs.push({ specs: [a, b], labels: [labelA, labelB], seed, arena });
    jobs.push({ specs: [b, a], labels: [labelB, labelA], seed, arena });
  }
  const results = [];
  let next = 0;
  await new Promise((resolve, reject) => {
    let active = 0;
    const spawn = () => {
      if (next >= jobs.length) { if (active === 0) resolve(); return; }
      active++;
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { cfg } });
      const feed = () => {
        if (next >= jobs.length) { w.postMessage(null); return; }
        w.postMessage(jobs[next++]);
      };
      w.on('message', (m) => { results.push(m); feed(); });
      w.on('error', reject);
      w.on('exit', () => { active--; if (next >= jobs.length && active === 0) resolve(); });
      feed();
    };
    for (let i = 0; i < Math.min(workers, jobs.length); i++) spawn();
  });
  const byArena = {};
  for (const ar of arenas) byArena[ar] = summarize(results.filter((r) => r.arena === ar), labelA, labelB);
  return { overall: summarize(results, labelA, labelB), byArena, results };
}

if (!isMainThread) {
  parentPort.on('message', (job) => {
    if (!job) { process.exit(0); }
    const r = runRound(job.specs, job.seed, job.arena, workerData.cfg);
    parentPort.postMessage({ ...r, labels: job.labels });
  });
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const o = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const res = await runBench(o);
  console.log(`${o.a} vs ${o.b} — ${o.n} seeds × 2 sides × [${o.arenas}] = ${res.results.length} rounds (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  console.log(fmt(res.overall));
  if (o.arenas.length > 1) for (const [ar, s] of Object.entries(res.byArena)) console.log(`-- ${ar}\n${fmt(s)}`);
  if (o.out) {
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, JSON.stringify({ args: o, overall: res.overall, byArena: res.byArena }, null, 1));
  }
}
