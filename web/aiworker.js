// Helper worker: runs some of the computer tanks' AIs in parallel with the
// others. It mirrors the match's world each tick (same maze, rebuilt from the
// round's seed) and answers with each of its tanks' controls.
// In:  {type:'round', key, cfg, seed, cols, rows, n, bots:[{i, params, seed}]}
//      {type:'tick', id, st, q, thoughts}
// Out: {id, acts:[[i, act, meta]], ms}
import { World } from '../src/sim/world.js';
import { Agent } from '../src/bots/agent/index.js';

let world = null, bots = [], cfgVersion = -1;

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'round') {
    world = new World({ cfg: m.cfg, seed: m.seed, cols: m.cols, rows: m.rows, nTanks: m.n, spawn: false });
    if (m.teams) world.teams = m.teams;
    bots = m.bots.map((b) => new Agent(b.i, b.params, b.seed));
    cfgVersion = -1;
    return;
  }
  if (m.type !== 'tick' || !world) return;
  const t0 = performance.now(), st = m.st;
  if (st.cfgVersion !== cfgVersion) { world.cfg = Object.freeze(st.cfg); cfgVersion = st.cfgVersion; }
  world.tick = st.tick; world.time = st.time; world.events = st.events;
  for (let i = 0; i < st.tanks.length; i++) Object.assign(world.tanks[i], st.tanks[i]);
  world.projectiles = st.projectiles; world.powerups = st.powerups; world.mines = st.mines; world.beams = st.beams;
  world.hill = st.hill; world.fog = st.fog; world.zone = st.zone; world.reserve = st.reserve;
  const acts = [];
  let err = null;
  for (const b of bots) {
    if (b.setQuality) b.setQuality(m.q);
    if (!world.tanks[b.id].alive) continue;
    let a = {};
    try { a = b.act(world) || {}; } catch (e) { err = String(e && e.stack || e).slice(0, 300); }
    const meta = { hold: !!b.hold };
    if (m.thoughts) meta.dbg = b.debugFrame();
    acts.push([b.id, a, meta]);
  }
  postMessage({ id: m.id, acts, ms: performance.now() - t0, err });
};
