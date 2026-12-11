// Exact projectile rollout: every projectile is advanced with the simulator's
// own swept-collision code, so multi-bounce ricochets and corners are
// predicted without approximation. Only homing missiles are uncertain (their
// target may change); their danger radius grows with prediction time.
import { advanceBouncing } from '../../sim/geometry.js';

// Returns array of tracks: { xs, ys (Float32Array, index k = position after k
// ticks), lethalFrom (first tick it can kill us), end (last valid tick), r,
// grow (extra radius per tick), owner, kind, id }.
// Projectile paths do not depend on who is looking, so all agents share one
// rollout per projectile per tick (a big saving with many tanks and shells).
const cache = new WeakMap();
const SPARE = 60;
function rollout(world, p, ticks) {
  let c = cache.get(world.walls);
  if (!c) { c = { map: new Map(), pruned: world.tick }; cache.set(world.walls, c); }
  const cfg = world.cfg, now = world.tick;
  const e = p.id !== undefined && p.id >= 0 ? c.map.get(p.id) : null;
  if (e && e.cfg === cfg) {
    const off = now - e.tick0;
    const steered = p.kind === 'missile' || p.kind === 'rc';
    if (off === 0 && e.ticks >= ticks) return e;
    if (off > 0 && !steered && (e.ticks - off >= ticks || e.end < e.ticks)) {
      return { xs: e.xs.subarray(off), ys: e.ys.subarray(off), end: e.end - off, firstBounce: e.firstBounce - off, ticks: e.ticks - off };
    }
  }
  if (now - c.pruned > 120) {
    c.pruned = now;
    for (const [id, v] of c.map) if (now - v.tick0 > SPARE * 2 || v.tick0 > now) c.map.delete(id);
  }
  const dt = cfg.dt, walls = world.walls, n = ticks + (p.kind === 'missile' || p.kind === 'rc' ? 0 : SPARE);
  const xs = new Float32Array(n + 1), ys = new Float32Array(n + 1);
  const q = { x: p.x, y: p.y, vx: p.vx, vy: p.vy, r: p.r, age: p.age, kind: p.kind, target: p.target };
  xs[0] = q.x; ys[0] = q.y;
  let end = n, firstBounce = p.bounces > 0 ? 0 : Infinity;
  for (let k = 1; k <= n; k++) {
    q.age += dt;
    if (q.age >= p.life) { end = k - 1; break; }
    if (q.kind === 'missile' && q.age >= cfg.homingDelay) world.steerMissile(q, dt);
    const b = advanceBouncing(q, dt, walls, q.r, cfg.maxBouncesPerStep);
    if (b > 0 && firstBounce === Infinity) firstBounce = k;
    xs[k] = q.x; ys[k] = q.y;
  }
  const r = { xs, ys, end, firstBounce, ticks: n, tick0: now, cfg };
  if (p.id !== undefined && p.id >= 0) c.map.set(p.id, r);
  return r;
}

export function predictThreats(world, selfId, ticks, projectiles = world.projectiles) {
  const cfg = world.cfg, dt = cfg.dt;
  const me = world.tanks[selfId];
  const tracks = [];
  const teams = world.teams;
  for (const p of projectiles) {
    if (teams && p.owner >= 0 && p.owner !== selfId && teams[p.owner] === teams[selfId]) continue; // friendly shells pass through
    const ro = rollout(world, p, ticks);
    const xs = ro.xs, ys = ro.ys, end = Math.min(ro.end, ticks);
    let lethalFrom = 0;
    const own = p.owner === selfId && !p.armed;
    if (own) {
      // our own shell becomes dangerous once it bounced or left our hull
      lethalFrom = ticks + 1;
      const R = cfg.tankRadius + p.r + 1;
      for (let k = 1; k <= end; k++) if (k >= ro.firstBounce || Math.hypot(xs[k] - me.x, ys[k] - me.y) > R) { lethalFrom = k; break; }
    }
    if (lethalFrom > end) continue;
    const grow = p.kind === 'missile' ? 0.25 : p.kind === 'rc' ? 0.5 : 0; // rc: steered by a player
    tracks.push({ xs, ys, end, lethalFrom, r: p.r, grow, owner: p.owner, kind: p.kind, id: p.id });
    // A frag bomb that runs out of time bursts where it is: predict the
    // shards (twice as dense, since the burst's rotation is random).
    if (p.kind === 'frag' && end < ticks && !p.detonated) burst(world, tracks, xs[end], ys[end], end, ticks, p.owner, cfg.fragShards * 2, cfg.fragShardSpeed, cfg.fragShardLife);
  }
  for (const t of world.tanks) {
    // A charging death ray fires along the (locked) heading: lethal on that tick only.
    if (t.alive && t.chargeT > 0 && t.id !== selfId) {
      const k = Math.max(1, Math.round(t.chargeT / dt));
      if (k <= ticks) tracks.push(rayTrack(world, t, k, ticks));
    }
  }
  return tracks;
}

export function burst(world, tracks, x, y, k0, ticks, owner, n, speed, life) {
  const cfg = world.cfg, dt = cfg.dt;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    const xs = new Float32Array(ticks + 1), ys = new Float32Array(ticks + 1);
    const q = { x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed };
    xs.fill(x, 0, k0 + 1); ys.fill(y, 0, k0 + 1);
    const kEnd = Math.min(ticks, k0 + Math.floor(life / dt));
    for (let k = k0 + 1; k <= kEnd; k++) { advanceBouncing(q, dt, world.walls, 1.5, cfg.maxBouncesPerStep); xs[k] = q.x; ys[k] = q.y; }
    tracks.push({ xs, ys, end: kEnd, lethalFrom: k0 + 1, r: 2.5, grow: 0, owner, kind: 'shard', id: -1 });
  }
}

function rayTrack(world, t, k, ticks) {
  const m = world.maze, dx = Math.cos(t.a), dy = Math.sin(t.a);
  let L = Infinity;
  if (dx > 1e-9) L = Math.min(L, (m.width - t.x) / dx); else if (dx < -1e-9) L = Math.min(L, -t.x / dx);
  if (dy > 1e-9) L = Math.min(L, (m.height - t.y) / dy); else if (dy < -1e-9) L = Math.min(L, -t.y / dy);
  const xs = new Float32Array(ticks + 1), ys = new Float32Array(ticks + 1);
  // the planner tests the segment (k-1 → k): make it the beam itself
  xs[k - 1] = t.x + dx * 12; ys[k - 1] = t.y + dy * 12; xs[k] = t.x + dx * L; ys[k] = t.y + dy * L;
  return { xs, ys, end: k, lethalFrom: k, r: world.cfg.deathrayHalfWidth + 2, grow: 0, owner: t.id, kind: 'deathray', id: -1 };
}

// Keep only tracks that come within `radius` of (x,y) at any predicted tick.
export function filterNear(tracks, x, y, radius) {
  const out = [];
  const r2 = radius * radius;
  for (const t of tracks) {
    if (t.kind === 'deathray') { out.push(t); continue; } // a beam: its two points span the maze
    for (let k = 0; k <= t.end; k++) {
      const dx = t.xs[k] - x, dy = t.ys[k] - y;
      if (dx * dx + dy * dy < r2) { out.push(t); break; }
    }
  }
  return out;
}
