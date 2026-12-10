// Baseline opponents used for benchmarking.
import { Rng } from '../sim/rng.js';
import { advanceBouncing } from '../sim/geometry.js';
import {
  IDLE, nearestEnemy, turnToward, traceProjectile, driveToward, segmentClear, segPointDist2, angleWrap,
} from './common.js';

export class StationaryBot {
  constructor(id) { this.id = id; this.name = 'stationary'; }
  act() { return IDLE; }
}

export class RandomBot {
  constructor(id, seed = 1) { this.id = id; this.name = 'random'; this.rng = new Rng(seed); this.cur = IDLE; this.until = 0; }
  act(world) {
    if (world.time >= this.until) {
      this.cur = { drive: this.rng.int(3) - 1, turn: this.rng.int(3) - 1 };
      this.until = world.time + this.rng.range(0.2, 1.0);
    }
    return { ...this.cur, fire: this.rng.next() < 0.03 };
  }
}

// Charges the enemy along the maze and fires whenever roughly aimed with a
// direct line of fire. Never dodges.
export class AggressiveBot {
  constructor(id) { this.id = id; this.name = 'aggressive'; }
  act(world) {
    const me = world.tanks[this.id], e = nearestEnemy(world, me);
    if (!e) return IDLE;
    const cfg = world.cfg;
    const los = segmentClear(me.x, me.y, e.x, e.y, world.walls, cfg.bulletRadius);
    if (los) {
      const want = Math.atan2(e.y - me.y, e.x - me.x);
      const d = angleWrap(want - me.a);
      const tol = Math.atan2(cfg.tankRadius * 0.8, Math.hypot(e.x - me.x, e.y - me.y));
      return { drive: Math.abs(d) < 0.6 ? 1 : 0, turn: turnToward(me.a, want), fire: Math.abs(d) < tol };
    }
    return { ...driveToward(world, me, e.x, e.y), fire: false };
  }
}

// Keeps its distance, faces the enemy, fires only on a clear direct line, and
// sidesteps the nearest incoming bullet.
export class DefensiveBot {
  constructor(id) { this.id = id; this.name = 'defensive'; }
  act(world) {
    const me = world.tanks[this.id], e = nearestEnemy(world, me);
    if (!e) return IDLE;
    const cfg = world.cfg, m = world.maze, D = m.cellDist();
    // sidestep the nearest approaching projectile
    let threat = null, td = Infinity;
    for (const p of world.projectiles) {
      const dx = me.x - p.x, dy = me.y - p.y, d = Math.hypot(dx, dy);
      if (d < 110 && dx * p.vx + dy * p.vy > 0 && d < td) { td = d; threat = p; }
    }
    if (threat) {
      const side = Math.sign((threat.vx * (me.y - threat.y) - threat.vy * (me.x - threat.x))) || 1;
      const perp = Math.atan2(threat.vy, threat.vx) + side * Math.PI / 2;
      const d = angleWrap(perp - me.a);
      if (Math.abs(d) < Math.PI / 2) return { drive: 1, turn: turnToward(me.a, perp), fire: false };
      return { drive: -1, turn: turnToward(me.a, perp + Math.PI), fire: false };
    }
    const los = segmentClear(me.x, me.y, e.x, e.y, world.walls, cfg.bulletRadius);
    const want = Math.atan2(e.y - me.y, e.x - me.x);
    const mc = m.cellOf(me.x, me.y), ec = m.cellOf(e.x, e.y);
    if (D[mc][ec] < 3) {
      // retreat to the neighbouring cell furthest from the enemy
      let best = mc, bd = D[mc][ec];
      for (const n of m.adj[mc]) if (D[n][ec] > bd) { bd = D[n][ec]; best = n; }
      if (best !== mc) { const c = m.center(best); return { ...driveToward(world, me, c.x, c.y), fire: false }; }
    }
    if (los) {
      const d = angleWrap(want - me.a);
      const tol = Math.atan2(cfg.tankRadius * 0.6, Math.hypot(e.x - me.x, e.y - me.y));
      return { drive: 0, turn: turnToward(me.a, want), fire: Math.abs(d) < tol };
    }
    return IDLE;
  }
}

// Reimplementation of the published design of the original game's AI
// ("Laika", Insane difficulty) — see docs/RESEARCH.md §4. Behaviours are
// checked in priority order; the first whose conditions hold runs alone.
export class LegacyBot {
  constructor(id, { seed = 1, bounces = 2, refire = 1.0, wait = 0.3, missChance = 0 } = {}) {
    this.id = id; this.name = 'legacy';
    this.bounces = bounces; this.refire = refire; this.wait = wait; this.missChance = missChance;
    this.rng = new Rng(seed);
    this.lastFire = -Infinity;
    this.aim = null;
    this.dodgeGoal = null;
  }

  act(world) {
    const me = world.tanks[this.id], e = nearestEnemy(world, me);
    if (!me.alive) return IDLE;
    if (world.time < this.wait) return IDLE;                       // 1. wait after map
    const shoot = e && this.shoot(world, me, e);                   // 2. shoot player
    if (shoot) return shoot;
    const dodge = this.dodge(world, me);                           // 4. dodge bullets
    if (dodge) return dodge;
    if (e) return { ...driveToward(world, me, e.x, e.y), fire: false }; // 5. path to player
    return IDLE;                                                   // 6. loiter
  }

  // Raycast with up to `bounces` reflections: 'enemy', 'self' or null.
  rayResult(world, me, e, ang) {
    const cfg = world.cfg, R = cfg.tankRadius, r = cfg.bulletRadius;
    const p = { x: me.x, y: me.y, vx: Math.cos(ang), vy: Math.sin(ang) };
    let result = null, nseg = 0;
    advanceBouncing(p, cfg.bulletSpeed * cfg.bulletLife, world.walls, r, this.bounces, (x0, y0, x1, y1) => {
      if (result) return;
      const hitE = segPointDist2(x0, y0, x1, y1, e.x, e.y) < (R + r) ** 2;
      // the "self box": a square with side = diagonal ≈ circle of R·√2
      const hitSelf = nseg > 0 && segPointDist2(x0, y0, x1, y1, me.x, me.y) < (R * 1.42 + r) ** 2;
      if (hitSelf) result = 'self';
      else if (hitE) result = 'enemy';
      nseg++;
    });
    return result;
  }

  // 23 rays over a 230° arc in front, up to `bounces` reflections.
  findShot(world, me, e) {
    let best = null;
    for (let i = 0; i < 23; i++) {
      const ang = me.a + (-115 + (i * 230) / 22) * Math.PI / 180;
      const result = this.rayResult(world, me, e, ang);
      if (result === 'enemy') {
        const d = Math.abs(angleWrap(ang - me.a));
        if (!best || d < best.d) best = { ang, d };
      }
    }
    return best;
  }

  shoot(world, me, e) {
    if (world.time - this.lastFire < this.refire || !world.canFire(me)) { this.aim = null; return null; }
    // Keep a committed aim angle while it still hits; the original rotates
    // instantly, so with finite turning we must not re-pick from a fan that
    // moves with our own heading (that made the port oscillate).
    let target = null;
    if (this.aim !== null && this.rayResult(world, me, e, this.aim) === 'enemy') target = this.aim;
    else {
      const shot = this.findShot(world, me, e);
      if (!shot) { this.aim = null; return null; }
      target = shot.ang;
      if (this.rng.next() < this.missChance) target += this.rng.range(-0.15, 0.15);
    }
    this.aim = target;
    const d = angleWrap(target - me.a);
    // Turning moves in steps of turnRate·dt (0.06 rad); fire at the nearest
    // reachable heading, or the bot would oscillate around the target forever.
    if (Math.abs(d) <= world.cfg.tankTurnRate * world.cfg.dt * 0.5 + 0.005) {
      this.lastFire = world.time; this.aim = null;
      return { drive: 0, turn: 0, fire: true };
    }
    return { drive: 0, turn: Math.sign(d), fire: false };
  }

  // Bullet path polylines for the next `horizon` seconds.
  bulletPaths(world, horizon) {
    const cfg = world.cfg, paths = [];
    for (const p of world.projectiles) {
      const q = { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
      const segs = [];
      const T = Math.min(horizon, p.life - p.age);
      if (T <= 0) continue;
      advanceBouncing(q, T, world.walls, p.r, 32, (x0, y0, x1, y1, t0, t1) => segs.push([x0, y0, x1, y1, t0, t1]));
      paths.push({ segs, r: p.r });
    }
    return paths;
  }

  dodge(world, me) {
    const cfg = world.cfg, R = cfg.tankRadius;
    const paths = this.bulletPaths(world, 2.0);
    const near = (x, y, pad) => paths.some((P) => P.segs.some((s) => segPointDist2(s[0], s[1], s[2], s[3], x, y) < (R + P.r + pad) ** 2));
    if (!near(me.x, me.y, 10)) { this.dodgeGoal = null; return null; }

    // Keep executing a dodge goal while it is still safe.
    if (this.dodgeGoal && !near(this.dodgeGoal.x, this.dodgeGoal.y, 4)) return this.driveAxis(me, this.dodgeGoal);

    // Search outward along two orthogonal orientations for a safe, reachable spot.
    const posAt = (s, t) => { // bullet position at time t along polyline s
      for (const g of s.segs) if (t >= g[4] && t <= g[5]) {
        const u = (t - g[4]) / Math.max(1e-9, g[5] - g[4]);
        return [g[0] + (g[2] - g[0]) * u, g[1] + (g[3] - g[1]) * u];
      }
      return null;
    };
    let best = null;
    for (const base of [me.a, me.a + Math.PI / 2]) {
      for (const sgn of [1, -1]) {
        const ang = base + (sgn < 0 ? Math.PI : 0);
        for (let dist = 15; dist <= 90; dist += 15) {
          const gx = me.x + Math.cos(ang) * dist, gy = me.y + Math.sin(ang) * dist;
          if (!segmentClear(me.x, me.y, gx, gy, world.walls, R)) break;
          if (near(gx, gy, 4)) continue;
          // reachable without being hit: rotate (if needed) then drive in a straight line
          const rot = base === me.a ? 0 : (Math.PI / 2) / cfg.tankTurnRate;
          const speed = sgn > 0 ? cfg.tankSpeed : cfg.tankReverseSpeed;
          const T = rot + dist / speed;
          let safe = true;
          for (let t = 0; t <= T && safe; t += cfg.dt * 2) {
            const f = t < rot ? 0 : Math.min(1, ((t - rot) * speed) / dist);
            const x = me.x + (gx - me.x) * f, y = me.y + (gy - me.y) * f;
            for (const P of paths) {
              const b = posAt(P, t);
              if (b && Math.hypot(b[0] - x, b[1] - y) < R + P.r + 2) { safe = false; break; }
            }
          }
          if (safe && (!best || T < best.T)) best = { x: gx, y: gy, T, ang: base, sgn };
        }
      }
    }
    if (best) { this.dodgeGoal = best; return this.driveAxis(me, best); }

    // Fallback: move perpendicular to the nearest bullet.
    let nb = null, nd = Infinity;
    for (const p of world.projectiles) { const d = Math.hypot(p.x - me.x, p.y - me.y); if (d < nd) { nd = d; nb = p; } }
    if (!nb) return null;
    const side = Math.sign(nb.vx * (me.y - nb.y) - nb.vy * (me.x - nb.x)) || 1;
    const perp = Math.atan2(nb.vy, nb.vx) + side * Math.PI / 2;
    const d = angleWrap(perp - me.a);
    if (Math.abs(d) < Math.PI / 2) return { drive: 1, turn: turnToward(me.a, perp), fire: false };
    return { drive: -1, turn: turnToward(me.a, perp + Math.PI), fire: false };
  }

  driveAxis(me, g) {
    const d = angleWrap(g.ang - me.a);
    if (Math.abs(d) > 0.05) return { drive: 0, turn: Math.sign(d), fire: false };
    const ahead = Math.cos(me.a) * (g.x - me.x) + Math.sin(me.a) * (g.y - me.y);
    if (Math.abs(ahead) < 2) { this.dodgeGoal = null; return IDLE; }
    return { drive: Math.sign(ahead), turn: 0, fire: false };
  }
}
