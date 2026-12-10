// Classic-era weapons: death ray, frag bomb, booby trap, RC missile, gatling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { RULESETS } from '../src/sim/rulesets.js';
import { predictThreats } from '../src/bots/agent/threats.js';

const cfg = makeConfig({ powerups: false });
const open = () => {
  const w = new World({ cfg, seed: 5, cols: 6, rows: 4 });
  return w;
};

test('death ray charges, then hits through interior walls', () => {
  const w = open();
  const a = w.tanks[0], b = w.tanks[1];
  // same row, several cells apart, facing each other: walls may lie between
  w.placeTank(0, 30, 30, 0); w.placeTank(1, 330, 30, Math.PI);
  a.weapon = { type: 'deathray', shots: 1 };
  w.step([{ fire: true }, {}]);
  assert.ok(a.chargeT > 0 && b.alive, 'charging, nothing fired yet');
  const threats = predictThreats(w, 1, 60);
  assert.ok(threats.some((t) => t.kind === 'deathray'), 'the victim can see the beam coming');
  for (let k = 0; k < 40 && b.alive; k++) w.step([{}, {}]);
  assert.equal(b.alive, false);
  assert.equal(b.stats.killedBy, 0);
});

test('frag bomb bursts on the second press', () => {
  const w = open();
  const a = w.tanks[0];
  w.placeTank(0, 30, 30, 0); w.placeTank(1, 330, 210, 0);
  a.weapon = { type: 'frag', shots: 1, bomb: -1 };
  w.step([{ fire: true }, {}]);
  assert.equal(w.projectiles.filter((p) => p.kind === 'frag').length, 1);
  for (let k = 0; k < 25; k++) w.step([{}, {}]);
  w.step([{ fire: true }, {}]);
  assert.equal(w.projectiles.filter((p) => p.kind === 'frag').length, 0);
  assert.equal(w.projectiles.filter((p) => p.kind === 'shard').length, cfg.fragShards);
  assert.equal(a.weapon, null);
});

test('booby trap arms, triggers when driven over, explodes when left', () => {
  const w = open();
  w.placeTank(0, 30, 30, 0); w.placeTank(1, 330, 210, 0);
  w.mines.push({ id: 99, owner: 1, x: 52, y: 30, t0: -5, trig: -1 });
  let triggered = false, exploded = false;
  for (let k = 0; k < 120 && !exploded; k++) {
    // drive onto it, then back off it
    w.step([{ drive: triggered ? -1 : 1 }, {}]);
    for (const e of w.events) { if (e.type === 'mineTrigger') triggered = true; if (e.type === 'explode') exploded = true; }
  }
  assert.ok(triggered && exploded);
  assert.equal(w.mines.length, 0);
});

test('RC missile is steered by the turn keys while the tank stays put', () => {
  const w = open();
  const a = w.tanks[0];
  w.placeTank(0, 30, 30, 0); w.placeTank(1, 330, 210, 0);
  a.weapon = { type: 'rc', shots: 1 };
  w.step([{ fire: true }, {}]);
  const p = w.projectiles.find((q) => q.kind === 'rc');
  assert.ok(p && a.rcId === p.id);
  const h0 = Math.atan2(p.vy, p.vx), x0 = a.x;
  for (let k = 0; k < 10; k++) w.step([{ drive: 1, turn: 1 }, {}]);
  assert.equal(a.x, x0, 'tank did not move');
  assert.ok(Math.atan2(p.vy, p.vx) - h0 > 0.4, 'missile turned');
});

test('gatling fires a burst while held', () => {
  const w = open();
  const a = w.tanks[0];
  w.placeTank(0, 30, 30, 0); w.placeTank(1, 330, 210, 0);
  a.weapon = { type: 'gatling', shots: cfg.gatlingShots };
  for (let k = 0; k < 30; k++) w.step([{ fire: true }, {}]);
  assert.ok(w.projectiles.filter((p) => p.kind === 'gatling').length >= 6);
});

test('every ruleset builds a playable world', () => {
  for (const [k, r] of Object.entries(RULESETS)) {
    const w = new World({ cfg: makeConfig(r.cfg), seed: 1, cols: 7, rows: 5, nTanks: r.maxTanks });
    for (let i = 0; i < 30; i++) w.step(w.tanks.map(() => ({ drive: 1, turn: 1, fire: i % 10 === 0 })));
    assert.ok(w.time > 0, k);
  }
});
