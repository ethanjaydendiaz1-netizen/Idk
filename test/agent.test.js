import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { Rng } from '../src/sim/rng.js';
import { predictThreats } from '../src/bots/agent/threats.js';
import { Agent } from '../src/bots/agent/index.js';
import { LegacyBot } from '../src/bots/baselines.js';
import { traceProjectile } from '../src/bots/common.js';

test('threat prediction matches the simulator exactly over 2 s (multi-bounce)', () => {
  const cfg = makeConfig({ powerups: false });
  for (let seed = 1; seed <= 8; seed++) {
    const w = new World({ cfg, seed });
    const rng = new Rng(seed);
    for (let i = 0; i < 12; i++) {
      const c = w.maze.center(rng.int(w.maze.nCells)), a = rng.range(-Math.PI, Math.PI);
      w.addProjectile({ x: c.x, y: c.y, vx: Math.cos(a) * 130, vy: Math.sin(a) * 130, owner: -1, life: 5 });
    }
    w.tanks.forEach((t) => { t.x = -1000; t.y = -1000; }); // keep tanks out of the way
    const tracks = predictThreats(w, 0, 120);
    for (let k = 1; k <= 120; k++) {
      w.stepProjectiles(cfg.dt);
      for (const tr of tracks) {
        const p = w.projectiles.find((q) => q.id === tr.id);
        if (!p || k > tr.end) continue;
        assert.ok(Math.hypot(p.x - tr.xs[k], p.y - tr.ys[k]) < 1e-3, `seed ${seed} tick ${k}`);
      }
    }
  }
});

test('shot tracer agrees with a real fired bullet', () => {
  const cfg = makeConfig({ powerups: false });
  const w = new World({ cfg, seed: 4 });
  const t = w.tanks[0];
  const segs = traceProjectile(w.walls, t.x, t.y, t.a, cfg.bulletSpeed, cfg.bulletRadius, 3, cfg);
  w.tanks[1].x = -1000; w.tanks[1].y = -1000;
  w.fire(t);
  const p = w.projectiles[0];
  // the world spawns at the muzzle (time 0) then moves dt per step
  for (let k = 1; k <= 150; k++) {
    w.stepProjectiles(cfg.dt);
    if (!w.projectiles.length) break;
    const time = k * cfg.dt;
    const s = segs.find((g) => time >= g[4] - 1e-9 && time <= g[5] + 1e-9);
    const u = (time - s[4]) / (s[5] - s[4]);
    const x = s[0] + (s[2] - s[0]) * u, y = s[1] + (s[3] - s[1]) * u;
    assert.ok(Math.hypot(p.x - x, p.y - y) < 1e-3, `tick ${k}`);
  }
});

test('agent never kills itself (25 rounds vs legacy)', () => {
  let self = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const w = new World({ seed: 7000 + seed, cols: 7, rows: 5 });
    const bots = [new Agent(0, {}, seed), new LegacyBot(1, { seed })];
    while (!w.over) w.step(bots.map((b, i) => (w.tanks[i].alive ? b.act(w) : {})));
    self += w.tanks[0].stats.selfKills;
  }
  assert.equal(self, 0);
});

test('agent acts deterministically for a seed', () => {
  const run = () => {
    const w = new World({ seed: 42, cols: 6, rows: 5 });
    const bots = [new Agent(0, {}, 1), new LegacyBot(1, { seed: 2 })];
    for (let k = 0; k < 600 && !w.over; k++) w.step(bots.map((b, i) => (w.tanks[i].alive ? b.act(w) : {})));
    return JSON.stringify(w.tanks.map((t) => [t.x, t.y, t.a, t.alive]));
  };
  assert.equal(run(), run());
});

test('shot planner trace matches fired shells exactly through many bounces', async () => {
  const { traceProjectile } = await import('../src/bots/common.js');
  const { World: W } = await import('../src/sim/world.js');
  const { makeConfig: mk } = await import('../src/sim/config.js');
  const cfg = mk({ powerups: false, bulletSpeed: 175, maxBullets: 10 });
  let worst = 0, bounces = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const w = new W({ cfg, seed, cols: 8, rows: 6, nTanks: 2 });
    const t = w.tanks[0];
    w.tanks[1].x = -999; w.tanks[1].y = -999; // out of the way
    const ang = seed * 0.77;
    t.a = ang;
    const segs = traceProjectile(w.walls, t.x, t.y, ang, cfg.bulletSpeed, cfg.bulletRadius, 4, cfg);
    w.step([{ fire: true }, {}]);
    const p = w.projectiles.find((q) => q.owner === 0);
    for (let k = 0; k < 200 && w.projectiles.includes(p); k++) {
      const tt = (k + 1) * cfg.dt; // the firing tick already moved the shell
      const s = segs.find((g) => g[4] - 1e-9 <= tt && tt <= g[5] + 1e-9);
      const u = s[5] > s[4] ? (tt - s[4]) / (s[5] - s[4]) : 1;
      const x = s[0] + (s[2] - s[0]) * u, y = s[1] + (s[3] - s[1]) * u;
      worst = Math.max(worst, Math.hypot(x - p.x, y - p.y));
      bounces = Math.max(bounces, s[6]);
      w.tanks[0].x = -500; w.tanks[0].y = -500; // keep the shooter out of its own shell's way
      w.step([{}, {}]);
    }
  }
  assert.ok(bounces >= 3, 'test covers multi-bounce shots');
  assert.ok(worst < 1e-3, `max deviation ${worst}`);
});
