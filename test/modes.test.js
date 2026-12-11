import test from 'node:test';
import assert from 'node:assert/strict';
import { Maze, MAP_STYLES } from '../src/sim/maze.js';
import { Rng } from '../src/sim/rng.js';
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { Match } from '../web/engine.js';

test('every map style is fully connected at every arena size', () => {
  for (const style of MAP_STYLES) for (const [cols, rows] of [[8, 6], [10, 7], [12, 8], [14, 9]]) for (let s = 1; s <= 25; s++) {
    const m = Maze.generate(new Rng(s), { cols, rows, cellSize: 60, wallHalf: 2, style });
    assert.ok(m.reach().every((v) => v), `${style} ${cols}x${rows} seed ${s}`);
  }
});

test('the same seed and style rebuild the same maze (helper workers rely on it)', () => {
  for (const style of MAP_STYLES) {
    const a = new World({ cfg: makeConfig({ mapStyle: style }), seed: 42, cols: 10, rows: 7, nTanks: 4 });
    const b = new World({ cfg: makeConfig({ mapStyle: style }), seed: 42, cols: 10, rows: 7, nTanks: 4, spawn: false });
    assert.deepEqual(a.walls, b.walls, style);
  }
});

test('teams: shells pass through teammates and hit opponents', () => {
  const w = new World({ cfg: makeConfig({ powerups: false }), seed: 3, cols: 8, rows: 6, nTanks: 3 });
  w.teams = [0, 0, 1];
  const [a, mate, foe] = w.tanks;
  w.placeTank(0, 90, 90, 0); w.placeTank(1, 130, 90, 0); w.placeTank(2, 400, 300, 0);
  w.addProjectile({ x: mate.x - 15, y: mate.y, vx: 175, vy: 0, owner: 0, life: 0.3, armed: true });
  for (let k = 0; k < 10; k++) w.step([{}, {}, {}]);
  assert.ok(mate.alive, 'teammate survives');
  w.addProjectile({ x: foe.x - 15, y: foe.y, vx: 175, vy: 0, owner: 0, life: 0.3, armed: true });
  for (let k = 0; k < 10; k++) w.step([{}, {}, {}]);
  assert.ok(!foe.alive, 'opponent is hit');
  assert.ok(a.alive);
});

test('three lives: a destroyed tank respawns and the round stays open', () => {
  const m = new Match({ watch: true, tanks: 2, mode: 'lives', seed: 5 });
  const w = m.world;
  w.kill(w.tanks[1], 0, 'bullet');
  m.livesStep(w); // as at the end of the tick the kill happened in
  for (let k = 0; k < 100; k++) { w.over = false; m.step({}); if (w.tanks[1].alive) break; }
  assert.ok(w.tanks[1].alive, 'respawned');
  assert.equal(m.lives[1], 2);
  assert.ok(!m.banner, 'round still running');
});

test('local multiplayer: seats 0..humans-1 take the inputs', () => {
  const m = new Match({ humans: 3, ais: 1, seed: 9 });
  assert.equal(m.n, 4);
  assert.deepEqual(m.bots.map((b) => !!b), [false, false, false, true]);
  const before = m.world.tanks.map((t) => t.a);
  for (let k = 0; k < 20; k++) m.step([{ turn: 1 }, { turn: -1 }, {}]);
  assert.ok(m.world.tanks[0].a !== before[0] && m.world.tanks[1].a !== before[1]);
  assert.ok(Math.abs(Math.cos(m.world.tanks[2].a) - Math.cos(before[2])) < 1e-9 && Math.abs(Math.sin(m.world.tanks[2].a) - Math.sin(before[2])) < 1e-9);
  assert.equal(m.name(1), 'P2');
});
