// Exact projectile rollout: every projectile is advanced with the simulator's
// own swept-collision code, so multi-bounce ricochets and corners are
// predicted without approximation. Only homing missiles are uncertain (their
// target may change); their danger radius grows with prediction time.
import { advanceBouncing } from '../../sim/geometry.js';

// Returns array of tracks: { xs, ys (Float32Array, index k = position after k
// ticks), lethalFrom (first tick it can kill us), end (last valid tick), r,
// grow (extra radius per tick), owner, kind, id }.
export function predictThreats(world, selfId, ticks, projectiles = world.projectiles) {
  const cfg = world.cfg, dt = cfg.dt, walls = world.walls;
  const me = world.tanks[selfId];
  const tracks = [];
  for (const p of projectiles) {
    const xs = new Float32Array(ticks + 1), ys = new Float32Array(ticks + 1);
    const q = { x: p.x, y: p.y, vx: p.vx, vy: p.vy, r: p.r, age: p.age, kind: p.kind, target: p.target };
    xs[0] = q.x; ys[0] = q.y;
    let end = ticks, bounced = p.bounces > 0, lethalFrom = 0;
    const own = p.owner === selfId && !p.armed;
    if (own) lethalFrom = ticks + 1;
    for (let k = 1; k <= ticks; k++) {
      q.age += dt;
      if (q.age >= p.life) { end = k - 1; break; }
      if (q.kind === 'missile' && q.age >= cfg.homingDelay) world.steerMissile(q, dt);
      const b = advanceBouncing(q, dt, walls, q.r, cfg.maxBouncesPerStep);
      if (b > 0) bounced = true;
      xs[k] = q.x; ys[k] = q.y;
      if (own && lethalFrom > ticks) {
        const away = Math.hypot(q.x - me.x, q.y - me.y) > cfg.tankRadius + q.r + 1;
        if (bounced || away) lethalFrom = k;
      }
    }
    if (lethalFrom > end) continue;
    const grow = p.kind === 'missile' ? 0.25 : 0;
    tracks.push({ xs, ys, end, lethalFrom, r: p.r, grow, owner: p.owner, kind: p.kind, id: p.id });
  }
  return tracks;
}

// Keep only tracks that come within `radius` of (x,y) at any predicted tick.
export function filterNear(tracks, x, y, radius) {
  const out = [];
  const r2 = radius * radius;
  for (const t of tracks) {
    for (let k = 0; k <= t.end; k++) {
      const dx = t.xs[k] - x, dy = t.ys[k] - y;
      if (dx * dx + dy * dy < r2) { out.push(t); break; }
    }
  }
  return out;
}
