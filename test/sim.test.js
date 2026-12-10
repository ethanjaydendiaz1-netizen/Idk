import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/sim/world.js';
import { Rng } from '../src/sim/rng.js';
import { advanceBouncing, wallClearance, sweepWalls } from '../src/sim/geometry.js';
import { makeConfig } from '../src/sim/config.js';

test('bullet reflects off a vertical wall exactly', () => {
  const walls = [{ x0: 100, x1: 104, y0: -100, y1: 100 }];
  const p = { x: 0, y: 0, vx: 50, vy: 10 };
  const b = advanceBouncing(p, 4, walls, 2);
  assert.equal(b, 1);
  // contact at x = 98 after t = 1.96; then 2.04 s of travel back
  assert.ok(Math.abs(p.x - (98 - 50 * 2.04)) < 1e-6, `x=${p.x}`);
  assert.ok(Math.abs(p.y - 40) < 1e-6);
  assert.equal(p.vx, -50);
});

test('bullet hitting a convex corner reflects about the corner normal', () => {
  const walls = [{ x0: 0, x1: 10, y0: 0, y1: 10 }];
  // aimed diagonally exactly at corner (10,10) from the lower right
  const p = { x: 30, y: 30, vx: -10, vy: -10 };
  advanceBouncing(p, 3, walls, 2);
  assert.ok(p.vx > 0 && p.vy > 0, 'should come straight back');
});

test('bullets never leave the arena or enter walls, speed is conserved', () => {
  const cfg = makeConfig({ powerups: false, roundTimeLimit: 1e9 });
  for (let seed = 1; seed <= 15; seed++) {
    const w = new World({ cfg, seed, cols: 7, rows: 5 });
    const rng = new Rng(seed);
    for (let i = 0; i < 40; i++) {
      const c = w.maze.center(rng.int(w.maze.nCells));
      const a = rng.range(-Math.PI, Math.PI);
      w.addProjectile({ x: c.x + rng.range(-15, 15), y: c.y + rng.range(-15, 15), vx: Math.cos(a) * 130, vy: Math.sin(a) * 130, owner: -1, life: 1e9 });
    }
    w.tanks.forEach((t) => { t.alive = false; });
    w.graceT = -1e9; // keep the round running
    for (let k = 0; k < 600; k++) {
      w.over = false;
      w.stepProjectiles(cfg.dt);
      w.time += cfg.dt;
      for (const p of w.projectiles) {
        assert.ok(p.x > 0 && p.y > 0 && p.x < w.maze.width && p.y < w.maze.height, `escaped seed ${seed}`);
        assert.ok(wallClearance(p.x, p.y, w.walls) >= p.r - 1e-6, `inside wall seed ${seed} clr=${wallClearance(p.x, p.y, w.walls)}`);
        assert.ok(Math.abs(Math.hypot(p.vx, p.vy) - 130) < 1e-6);
      }
    }
  }
});

test('tanks never penetrate walls under random driving', () => {
  const cfg = makeConfig({ powerups: false });
  for (let seed = 1; seed <= 10; seed++) {
    const w = new World({ cfg, seed });
    const rng = new Rng(seed * 7);
    let acts = [{}, {}];
    for (let k = 0; k < 1500 && !w.over; k++) {
      if (k % 20 === 0) acts = w.tanks.map(() => ({ drive: rng.int(3) - 1, turn: rng.int(3) - 1 }));
      w.step(acts);
      for (const t of w.tanks) assert.ok(wallClearance(t.x, t.y, w.walls) >= cfg.tankRadius - 0.01, `seed ${seed}`);
    }
  }
});

test('firing point-blank into a wall kills the shooter', () => {
  const cfg = makeConfig({ powerups: false });
  const w = new World({ cfg, seed: 3 });
  const t = w.tanks[0];
  // put tank 1 far away and tank 0 against the left arena wall facing it
  w.placeTank(1, w.maze.width - 30, w.maze.height - 30, 0);
  w.placeTank(0, 2 + cfg.tankRadius + 0.5, 30, Math.PI);
  for (let k = 0; k < 30; k++) w.step([{ fire: k === 0 }, {}]);
  assert.equal(t.alive, false);
  assert.equal(t.stats.selfKills, 1);
});

test('simulation is deterministic for a seed', () => {
  const run = () => {
    const w = new World({ seed: 99 });
    const rng = new Rng(5);
    for (let k = 0; k < 1200 && !w.over; k++) w.step(w.tanks.map(() => ({ drive: rng.int(3) - 1, turn: rng.int(3) - 1, fire: rng.next() < 0.05 })));
    return JSON.stringify([w.time, w.winner, w.tanks.map((t) => [t.x, t.y, t.alive])]);
  };
  assert.equal(run(), run());
});

test('sweep returns nothing when moving away from a touching wall', () => {
  const walls = [{ x0: 0, x1: 10, y0: 0, y1: 100 }];
  assert.equal(sweepWalls(12, 50, 5, 0, 1, walls, 2), null);
});
