// Helpers shared by all bots. Bots read the world; they never mutate it.
import { advanceBouncing, segPointDist2, segmentClear, angleWrap } from '../sim/geometry.js';

export { angleWrap };

export const IDLE = Object.freeze({ drive: 0, turn: 0, fire: false });

export function enemiesOf(world, id) {
  return world.tanks.filter((t) => t.alive && t.id !== id);
}

export function nearestEnemy(world, me) {
  let best = null, bd = Infinity;
  for (const t of enemiesOf(world, me.id)) {
    const d = Math.hypot(t.x - me.x, t.y - me.y);
    if (d < bd) { bd = d; best = t; }
  }
  return best;
}

// Turn command that rotates heading `a` toward `target` (deadband in rad).
// The default deadband is just over half a turn step (0.06 rad), so the bot
// does not oscillate around a heading it cannot hit exactly.
export function turnToward(a, target, deadband = 0.035) {
  const d = angleWrap(target - a);
  return Math.abs(d) < deadband ? 0 : Math.sign(d);
}

// Polyline of a projectile fired from (x,y) at `angle`, including the muzzle
// sweep from the tank centre. Times are seconds since firing.
// Returns array of [x0,y0,x1,y1,t0,t1,bouncesBefore].
export function traceProjectile(walls, x, y, angle, speed, r, life, cfg, maxBounces = 64) {
  const p = { x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed };
  const muzzleT = (cfg.tankRadius + r + 1) / speed;
  const segs = [];
  let b = 0;
  advanceBouncing(p, muzzleT + life, walls, r, maxBounces, (x0, y0, x1, y1, t0, t1) => {
    segs.push([x0, y0, x1, y1, t0 - muzzleT, t1 - muzzleT, b]);
    b++;
  }, 0);
  return segs;
}

// Follow a BFS cell path toward (gx,gy): returns {drive, turn}.
export function driveToward(world, me, gx, gy) {
  const m = world.maze;
  const path = m.path(m.cellOf(me.x, me.y), m.cellOf(gx, gy));
  let tx = gx, ty = gy;
  if (path.length > 1 && !segmentClear(me.x, me.y, gx, gy, world.walls, world.cfg.tankRadius)) {
    // aim for the furthest path cell centre in clear view
    for (let i = path.length - 1; i >= 1; i--) {
      const c = m.center(path[i]);
      if (segmentClear(me.x, me.y, c.x, c.y, world.walls, world.cfg.tankRadius - 1)) { tx = c.x; ty = c.y; break; }
      if (i === 1) { tx = c.x; ty = c.y; }
    }
  }
  const want = Math.atan2(ty - me.y, tx - me.x);
  const d = angleWrap(want - me.a);
  return { drive: Math.abs(d) < 0.5 ? 1 : 0, turn: Math.abs(d) < 0.035 ? 0 : Math.sign(d) };
}

export function segHitsCircle(seg, cx, cy, rad) {
  return segPointDist2(seg[0], seg[1], seg[2], seg[3], cx, cy) < rad * rad;
}

export { segmentClear, segPointDist2 };
