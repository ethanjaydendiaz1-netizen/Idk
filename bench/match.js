// Runs one round between bots and collects metrics.
import { performance } from 'node:perf_hooks';
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { hashSeed } from '../src/sim/rng.js';
import { StationaryBot, RandomBot, AggressiveBot, DefensiveBot, LegacyBot } from '../src/bots/baselines.js';
import { Agent } from '../src/bots/agent/index.js';

export const ARENAS = {
  small: { cols: 5, rows: 4 },
  medium: { cols: 7, rows: 5 },
  large: { cols: 9, rows: 7 },
  open: { cols: 7, rows: 5, cfg: { extraOpenings: 0.6 } },
  tight: { cols: 7, rows: 5, cfg: { extraOpenings: 0.0 } },
  // power-up-rich: boxes from the first second, frequent respawns
  pu: { cols: 7, rows: 5, cfg: { powerupFirstSpawn: [0.5, 1.5], powerupInterval: [2, 4], powerupMaxOnMap: 3 } },
};

export function makeBot(spec, id, seed) {
  const [name, ...rest] = spec.split(':');
  switch (name) {
    case 'stationary': return new StationaryBot(id);
    case 'random': return new RandomBot(id, seed);
    case 'aggressive': return new AggressiveBot(id);
    case 'defensive': return new DefensiveBot(id);
    case 'legacy': return new LegacyBot(id, { seed });
    case 'agent': return new Agent(id, rest.length ? JSON.parse(rest.join(':')) : {}, seed);
    default: throw new Error(`unknown bot ${spec}`);
  }
}

// Run one round. bots: [specA, specB]. Returns per-bot metrics.
export function runRound(specs, seed, arena = 'medium', cfgOverrides = {}, botParams = {}) {
  const A = ARENAS[arena];
  const cfg = makeConfig({ ...(A.cfg || {}), ...cfgOverrides });
  const world = new World({ cfg, seed, cols: A.cols, rows: A.rows, nTanks: specs.length });
  const bots = specs.map((s, i) => {
    const b = typeof s === 'function' ? s(i, hashSeed(seed, i)) : makeBot(s, i, hashSeed(seed, i));
    return b;
  });
  const lat = specs.map(() => []);
  const moveIdle = specs.map(() => ({ idleMoveTicks: 0, idleTicks: 0, flips: 0, last: null }));
  while (!world.over) {
    const acts = bots.map((b, i) => {
      if (!world.tanks[i].alive) return {};
      const t0 = performance.now();
      const a = b.act(world) || {};
      lat[i].push(performance.now() - t0);
      // Unnecessary-movement / oscillation bookkeeping
      const mi = moveIdle[i];
      const threatened = world.projectiles.some((p) => Math.hypot(p.x - world.tanks[i].x, p.y - world.tanks[i].y) < 150);
      if (!threatened) { mi.idleTicks++; if (a.drive) mi.idleMoveTicks++; }
      if (mi.last && ((mi.last.drive && a.drive && mi.last.drive !== a.drive) || (mi.last.turn && a.turn && mi.last.turn !== a.turn))) mi.flips++;
      mi.last = a;
      return a;
    });
    world.step(acts);
  }
  return {
    seed, arena, winner: world.winner, reason: world.endReason, time: world.time,
    bots: world.tanks.map((t, i) => {
      const L = lat[i].slice().sort((a, b) => a - b);
      return {
        name: bots[i].name, ...t.stats, alive: t.alive,
        latMean: L.reduce((s, v) => s + v, 0) / Math.max(1, L.length),
        latP99: L[Math.floor(L.length * 0.99)] || 0, latMax: L[L.length - 1] || 0,
        idleMoveFrac: moveIdle[i].idleTicks ? moveIdle[i].idleMoveTicks / moveIdle[i].idleTicks : 0,
        flipsPerSec: moveIdle[i].flips / Math.max(world.time, 1e-9),
      };
    }),
  };
}
