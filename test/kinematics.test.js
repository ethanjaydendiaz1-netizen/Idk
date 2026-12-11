// Momentum rules: acceleration/braking in the simulator and exact prediction
// by the planner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { nextSpeed } from '../src/sim/kinematics.js';
import { Planner } from '../src/bots/agent/planner.js';
import { DEFAULT_PARAMS } from '../src/bots/agent/index.js';
import { CONTROLS } from '../src/bots/agent/opponent.js';

test('default rules: instant start and stop', () => {
  const cfg = makeConfig({});
  assert.equal(nextSpeed(cfg, 0, 1), cfg.tankSpeed);
  assert.equal(nextSpeed(cfg, cfg.tankSpeed, 0), 0);
});

test('momentum: ramps up at tankAccel, brakes at tankBrake', () => {
  const cfg = makeConfig({ tankAccel: 120, tankBrake: 360 });
  let v = 0, n = 0;
  while (v < cfg.tankSpeed) { v = nextSpeed(cfg, v, 1); n++; }
  assert.equal(n, Math.ceil(cfg.tankSpeed / (120 * cfg.dt)));
  let m = 0;
  while (v > 0) { v = nextSpeed(cfg, v, 0); m++; }
  assert.ok(m < n / 2, 'braking is faster than accelerating');
  // reversing from full speed brakes first
  assert.ok(nextSpeed(cfg, cfg.tankSpeed, -1) > 0);
});

test('planner predicts its own momentum path exactly', () => {
  const cfg = makeConfig({ powerups: false, tankAccel: 150, tankBrake: 300 });
  const w = new World({ cfg, seed: 3, cols: 6, rows: 4 });
  const me = w.tanks[0];
  me.sp = 20; // already rolling
  const pl = new Planner(cfg, { ...DEFAULT_PARAMS });
  const best = { i1: 0, k1: 10, i2: 3 }; // forward 10 ticks, then stop (coast/brake)
  pl.chosen({ me, walls: w.walls }, best);
  for (let k = 1; k <= 30; k++) {
    const c = k <= 10 ? CONTROLS[0] : CONTROLS[3];
    const acts = [{ drive: c[0], turn: c[1] }, {}];
    w.step(acts);
    assert.ok(Math.hypot(me.x - pl.path.xs[k], me.y - pl.path.ys[k]) < 1e-3, `tick ${k}`);
  }
});
