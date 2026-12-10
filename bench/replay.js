// Records a round frame by frame (with the agent's live plan and predicted
// threats) and detects highlight moments:
//   trick shot     – kill after ≥3 bounces        ricochet kill – kill after 1–2 bounces
//   trap kill      – victim was inside a one-exit pocket
//   storm escape   – survived ≥3 lethal projectiles passing within 30 units in 1 s
//   close shave    – a lethal projectile missed by less than 4 units
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { hashSeed } from '../src/sim/rng.js';
import { MazeInfo } from '../src/bots/agent/mazeinfo.js';
import { ARENAS, makeBot } from './match.js';

const r1 = (v) => Math.round(v * 10) / 10;
const KIND = { bullet: 0, double: 1, pellet: 2, missile: 3 };

export function recordRound(specs, seed, arena = 'medium', { every = 2, cfg: cfgOver = {} } = {}) {
  const A = ARENAS[arena];
  const cfg = makeConfig({ ...(A.cfg || {}), ...cfgOver });
  const w = new World({ cfg, seed, cols: A.cols, rows: A.rows, nTanks: specs.length });
  const bots = specs.map((s, i) => makeBot(s, i, hashSeed(seed, i)));
  bots.forEach((b) => { if (b.P) b.recordDebug = true; });
  const info = MazeInfo.of(w.maze);
  const R = cfg.tankRadius;
  const frames = [], highlights = [];
  const minD = new Map();        // projectile id → per tank {d, t}
  const window = specs.map(() => []); // recent close lethal passes per tank: {t, id}
  const lastStorm = specs.map(() => -10);

  while (!w.over) {
    const acts = bots.map((b, i) => (w.tanks[i].alive ? b.act(w) : {}));
    const ids = new Set(w.projectiles.map((p) => p.id));
    w.step(acts);
    const now = new Set(w.projectiles.map((p) => p.id));

    // Close passes.
    for (const p of w.projectiles) {
      let rec = minD.get(p.id);
      if (!rec) { rec = specs.map(() => ({ d: Infinity, t: 0, x: 0, y: 0 })); minD.set(p.id, rec); }
      w.tanks.forEach((t, i) => {
        if (!t.alive || (p.owner === i && (!p.armed || p.age < 0.4))) return; // own fresh shots don't count
        const d = Math.hypot(p.x - t.x, p.y - t.y) - R - p.r;
        if (d < rec[i].d) rec[i] = { d, t: w.time, x: t.x, y: t.y };
        if (d < 30 && !window[i].some((e) => e.id === p.id)) window[i].push({ t: w.time, id: p.id });
      });
    }
    for (const id of ids) if (!now.has(id) && minD.has(id)) {
      const rec = minD.get(id);
      rec.forEach((r, i) => {
        if (w.tanks[i].alive && r.d >= 0 && r.d < 4) highlights.push({ type: 'close shave', tank: i, t: r1(r.t), score: 1 + (4 - r.d) / 4, text: `${bots[i].name} let a bullet pass ${r.d.toFixed(1)} units away` });
      });
      minD.delete(id);
    }
    w.tanks.forEach((t, i) => {
      window[i] = window[i].filter((e) => w.time - e.t < 1.0);
      if (t.alive && window[i].length >= 3 && w.time - lastStorm[i] > 1.5) {
        lastStorm[i] = w.time;
        highlights.push({ type: 'storm escape', tank: i, t: r1(w.time - 0.5), score: window[i].length, pending: true, text: `${bots[i].name} slipped through ${window[i].length} bullets in one second` });
      }
    });
    for (const e of w.events) if (e.type === 'kill') {
      const killer = e.killer >= 0 ? bots[e.killer].name : 'stray';
      const victim = bots[e.victim].name;
      const cell = w.maze.cellOf(e.x, e.y);
      if (e.killer === e.victim) highlights.push({ type: 'self kill', tank: e.victim, t: r1(w.time), score: 0.5, text: `${victim} was hit by its own ${e.kind}` });
      else if (e.bounces >= 3) highlights.push({ type: 'trick shot', tank: e.killer, t: r1(w.time), score: 3 + e.bounces, text: `${killer}: ${e.bounces}-bounce ${e.kind} kill` });
      else if (info.pocketSize[cell] && info.pocketSize[cell] <= 4) highlights.push({ type: 'trap kill', tank: e.killer, t: r1(w.time), score: 3, text: `${killer} trapped ${victim} in a dead end` });
      else if (e.bounces >= 1) highlights.push({ type: 'ricochet kill', tank: e.killer, t: r1(w.time), score: 2 + e.bounces, text: `${killer}: ricochet ${e.kind} kill (${e.bounces} bounce${e.bounces > 1 ? 's' : ''})` });
      else highlights.push({ type: 'kill', tank: e.killer, t: r1(w.time), score: 1, text: `${killer} hit ${victim} with a ${e.kind}` });
      // a storm escape only counts if the tank survived it
      for (const h of highlights) if (h.pending && h.tank === e.victim && w.time - h.t < 1.2) h.void = true;
    }

    if (w.tick % every === 0 || w.over) {
      const f = {
        t: r1(w.time),
        k: w.tanks.map((t) => [r1(t.x), r1(t.y), Math.round(t.a * 100) / 100, t.alive ? 1 : 0, t.shieldT > 0 ? 1 : 0, t.weapon ? t.weapon.type : '']),
        p: w.projectiles.map((p) => [r1(p.x), r1(p.y), KIND[p.kind], p.owner]),
        u: w.powerups.map((b) => [b.x, b.y, b.type]),
        b: w.beams.map((b) => b.pts.map(([x, y]) => [r1(x), r1(y)])),
      };
      const dbg = bots.map((b) => b.debugFrame && w.tanks[b.id].alive ? b.debugFrame() : null);
      if (dbg.some(Boolean)) f.d = dbg;
      frames.push(f);
    }
  }
  for (const h of highlights) delete h.pending;
  return {
    meta: { seed, arena, names: bots.map((b) => b.name), width: w.maze.width, height: w.maze.height, walls: w.walls.map((r) => [r.x0, r.y0, r.x1, r.y1]), tankRadius: R, dt: cfg.dt * every },
    result: { winner: w.winner, reason: w.endReason, time: r1(w.time) },
    highlights: highlights.filter((h) => !h.void),
    frames,
  };
}
