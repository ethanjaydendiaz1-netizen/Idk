// Deterministic world: tanks, projectiles, power-ups, rules.
import { DEFAULT_CONFIG } from './config.js';
import { Rng } from './rng.js';
import { Maze } from './maze.js';
import { advanceBouncing, resolveCircleWalls, segPointDist2, segmentClear } from './geometry.js';

export const PROJECTILE_KINDS = ['bullet', 'double', 'pellet', 'missile'];

export class World {
  constructor({ cfg = DEFAULT_CONFIG, seed = 1, cols = 8, rows = 6, nTanks = 2, maze = null, spawn = true } = {}) {
    this.cfg = cfg;
    this.rng = new Rng(seed);
    this.maze = maze || Maze.generate(this.rng, { cols, rows, cellSize: cfg.cellSize, wallHalf: cfg.wallHalf, extraOpenings: cfg.extraOpenings });
    this.walls = this.maze.walls;
    this.time = 0; this.tick = 0;
    this.tanks = []; this.projectiles = []; this.powerups = []; this.beams = [];
    this.events = []; this.log = [];
    this.nextId = 1;
    this.over = false; this.winner = null; this.endReason = null;
    this.graceT = -1;
    this.nextPowerupT = cfg.powerups ? this.rng.range(...cfg.powerupFirstSpawn) : Infinity;
    for (let i = 0; i < nTanks; i++) this.tanks.push(this.makeTank(i));
    if (spawn) this.spawnTanks();
  }

  makeTank(id) {
    return {
      id, x: 0, y: 0, a: 0, alive: true, cooldown: 0, weapon: null,
      shieldT: 0, frozenT: 0, vx: 0, vy: 0, lastDrive: 0, lastTurn: 0,
      stats: { shots: 0, kills: 0, selfKills: 0, deaths: 0, powerups: 0, nearMisses: 0, distance: 0, timeAlive: 0, killedBy: null },
    };
  }

  spawnTanks() {
    const m = this.maze, D = m.cellDist();
    const N = m.nCells;
    for (let attempt = 0; attempt < 400; attempt++) {
      const relax = attempt > 200;
      const cells = [];
      for (const t of this.tanks) {
        let ok = false, c = 0;
        for (let k = 0; k < 50 && !ok; k++) {
          c = this.rng.int(N);
          ok = cells.every((o) => {
            if (o === c) return false;
            if (!relax && D[o][c] < 3) return false;
            const p = m.center(o), q = m.center(c);
            return relax || segmentClear(p.x, p.y, q.x, q.y, this.walls, this.cfg.bulletRadius);
          });
        }
        if (!ok) break;
        cells.push(c);
      }
      if (cells.length === this.tanks.length) {
        this.tanks.forEach((t, i) => {
          const p = m.center(cells[i]);
          t.x = p.x; t.y = p.y;
          t.a = this.rng.int(4) * (Math.PI / 2);
        });
        return;
      }
    }
    throw new Error('could not place tanks');
  }

  placeTank(id, x, y, a) { const t = this.tanks[id]; t.x = x; t.y = y; t.a = a; }

  liveBullets(ownerId) {
    let n = 0;
    for (const p of this.projectiles) if (p.owner === ownerId && p.kind === 'bullet') n++;
    return n;
  }

  ammo(t) {
    if (t.weapon) return t.weapon.shots ?? 1;
    return this.cfg.maxBullets - this.liveBullets(t.id);
  }

  canFire(t) {
    if (!t.alive || t.cooldown > 0 || t.frozenT > 0) return false;
    if (t.weapon) return true;
    return this.liveBullets(t.id) < this.cfg.maxBullets;
  }

  // Spawn a projectile from the tank centre out to the muzzle, bouncing if the
  // barrel is against a wall (so point-blank wall shots come back at you).
  spawnProjectile(t, kind, angle, speed, life, r) {
    const cfg = this.cfg;
    const p = {
      id: this.nextId++, kind, owner: t.id, x: t.x, y: t.y,
      vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      r, age: 0, life, armed: false, bounces: 0, target: -1, near: null,
    };
    const muzzle = cfg.tankRadius + r + 1;
    const b = advanceBouncing(p, muzzle / speed, this.walls, r, cfg.maxBouncesPerStep);
    if (b > 0) { p.armed = true; p.bounces = b; }
    this.projectiles.push(p);
    return p;
  }

  addProjectile(spec) {
    const p = { id: this.nextId++, kind: 'bullet', owner: -1, r: this.cfg.bulletRadius, age: 0, life: this.cfg.bulletLife, armed: true, bounces: 0, target: -1, near: null, ...spec };
    this.projectiles.push(p);
    return p;
  }

  fire(t) {
    const cfg = this.cfg;
    const w = t.weapon;
    t.cooldown = cfg.fireCooldown;
    t.stats.shots++;
    if (!w) {
      this.spawnProjectile(t, 'bullet', t.a, cfg.bulletSpeed, cfg.bulletLife, cfg.bulletRadius);
      this.events.push({ type: 'fire', tank: t.id, kind: 'bullet' });
      return;
    }
    this.events.push({ type: 'fire', tank: t.id, kind: w.type });
    switch (w.type) {
      case 'laser': this.fireLaser(t); t.weapon = null; break;
      case 'shotgun': {
        const n = cfg.shotgunPellets;
        for (let i = 0; i < n; i++) {
          const f = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
          const ang = t.a + f * cfg.shotgunSpread + this.rng.range(-0.02, 0.02);
          this.spawnProjectile(t, 'pellet', ang, cfg.shotgunSpeed * this.rng.range(0.9, 1.05), cfg.shotgunLife, 1.5);
        }
        if (--w.shots <= 0) t.weapon = null;
        break;
      }
      case 'double': {
        const side = (w.shots % 2 ? 1 : -1) * 5;
        const ox = -Math.sin(t.a) * side, oy = Math.cos(t.a) * side;
        const sx = t.x, sy = t.y;
        t.x += ox; t.y += oy;           // barrel offset; restore after spawning
        this.spawnProjectile(t, 'double', t.a, cfg.bulletSpeed, cfg.doubleLife, cfg.bulletRadius);
        t.x = sx; t.y = sy;
        if (--w.shots <= 0) t.weapon = null;
        break;
      }
      case 'homing':
        this.spawnProjectile(t, 'missile', t.a, cfg.homingSpeed, cfg.homingLife, 4);
        t.weapon = null;
        break;
      case 'shield':
        t.shieldT = cfg.shieldDuration;
        t.weapon = null;
        break;
    }
  }

  fireLaser(t) {
    const cfg = this.cfg;
    const p = { x: t.x, y: t.y, vx: Math.cos(t.a), vy: Math.sin(t.a) };
    const pts = [[p.x, p.y]];
    let victim = null, bestT = Infinity, bounced = false;
    const R = cfg.tankRadius;
    advanceBouncing(p, cfg.laserRange, this.walls, 1, 64, (x0, y0, x1, y1, ta, tb) => {
      pts.push([x1, y1]);
      for (const o of this.tanks) {
        if (!o.alive || (o.id === t.id && !bounced)) continue;
        const q = {};
        if (segPointDist2(x0, y0, x1, y1, o.x, o.y, q) < R * R) {
          const tt = ta + q.u * (tb - ta);
          if (tt < bestT && !(o.id === t.id && tt < R + 2)) { bestT = tt; victim = o; }
        }
      }
      bounced = true;
    });
    t.frozenT = cfg.laserFreeze;
    this.beams.push({ owner: t.id, pts, t: this.time });
    if (victim) {
      if (victim.shieldT > 0) return;
      this.kill(victim, t.id, 'laser', pts.length - 2);
    }
  }

  kill(victim, killerId, kind, bounces = 0) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.stats.deaths++;
    victim.stats.killedBy = killerId;
    if (killerId === victim.id) victim.stats.selfKills++;
    else if (killerId >= 0) this.tanks[killerId].stats.kills++;
    this.events.push({ type: 'kill', victim: victim.id, killer: killerId, kind, bounces, x: victim.x, y: victim.y });
  }

  // actions[i] = {drive:-1|0|1, turn:-1|0|1, fire:bool}
  step(actions) {
    if (this.over) return;
    const cfg = this.cfg, dt = cfg.dt;
    this.events = [];

    // 1. Tanks: rotate, move, collide.
    for (const t of this.tanks) {
      if (!t.alive) continue;
      const a = actions[t.id] || {};
      const drive = Math.sign(a.drive || 0), turn = Math.sign(a.turn || 0);
      t.lastDrive = drive; t.lastTurn = turn;
      t.cooldown = Math.max(0, t.cooldown - dt);
      t.shieldT = Math.max(0, t.shieldT - dt);
      const ox = t.x, oy = t.y;
      if (t.frozenT > 0) { t.frozenT = Math.max(0, t.frozenT - dt); }
      else {
        t.a += turn * cfg.tankTurnRate * dt;
        if (t.a > Math.PI) t.a -= 2 * Math.PI; else if (t.a < -Math.PI) t.a += 2 * Math.PI;
        const sp = drive > 0 ? cfg.tankSpeed : drive < 0 ? -cfg.tankReverseSpeed : 0;
        t.x += Math.cos(t.a) * sp * dt; t.y += Math.sin(t.a) * sp * dt;
        resolveCircleWalls(t, cfg.tankRadius, this.walls);
      }
      t.vx = (t.x - ox) / dt; t.vy = (t.y - oy) / dt;
      t.stats.distance += Math.hypot(t.x - ox, t.y - oy);
      t.stats.timeAlive += dt;
    }
    // Tank–tank separation.
    for (let i = 0; i < this.tanks.length; i++) for (let j = i + 1; j < this.tanks.length; j++) {
      const A = this.tanks[i], B = this.tanks[j];
      if (!A.alive || !B.alive) continue;
      const dx = B.x - A.x, dy = B.y - A.y, d = Math.hypot(dx, dy), min = 2 * cfg.tankRadius;
      if (d < min && d > 1e-9) {
        const push = (min - d) / 2;
        A.x -= dx / d * push; A.y -= dy / d * push; B.x += dx / d * push; B.y += dy / d * push;
        resolveCircleWalls(A, cfg.tankRadius, this.walls); resolveCircleWalls(B, cfg.tankRadius, this.walls);
      }
    }

    // 2. Firing.
    for (const t of this.tanks) {
      const a = actions[t.id];
      if (a && a.fire && this.canFire(t)) this.fire(t);
    }

    // 3. Projectiles.
    this.stepProjectiles(dt);

    // 4. Power-ups.
    this.stepPowerups();

    // 5. Round state.
    this.time += dt; this.tick++;
    this.beams = this.beams.filter((b) => this.time - b.t < 0.25);
    const alive = this.tanks.filter((t) => t.alive);
    if (this.graceT < 0 && alive.length <= 1) this.graceT = this.time;
    if (this.graceT >= 0 && (this.time - this.graceT >= cfg.postDeathGrace || alive.length === 0)) {
      this.over = true;
      this.winner = alive.length === 1 ? alive[0].id : null;
      this.endReason = alive.length === 1 ? 'kill' : 'mutual';
    } else if (this.time >= cfg.roundTimeLimit) {
      this.over = true; this.winner = null; this.endReason = 'timeout';
    }
  }

  stepProjectiles(dt) {
    const cfg = this.cfg, R = cfg.tankRadius, keep = [];
    for (const p of this.projectiles) {
      p.age += dt;
      if (p.age >= p.life) continue;
      if (p.kind === 'missile' && p.age >= cfg.homingDelay) this.steerMissile(p, dt);
      let hitTank = null, hitT = Infinity, hitX = 0, hitY = 0;
      const segs = [];
      const b = advanceBouncing(p, dt, this.walls, p.r, cfg.maxBouncesPerStep, (x0, y0, x1, y1, ta, tb) => segs.push([x0, y0, x1, y1, ta, tb]));
      const q = {};
      let bouncesSoFar = p.bounces;
      for (let s = 0; s < segs.length && !hitTank; s++) {
        const [x0, y0, x1, y1, ta, tb] = segs[s];
        if (s > 0) bouncesSoFar++;
        for (const t of this.tanks) {
          if (!t.alive) continue;
          const armed = p.armed || bouncesSoFar > 0 || t.id !== p.owner;
          const rr = R + p.r;
          const d2 = segPointDist2(x0, y0, x1, y1, t.x, t.y, q);
          if (armed && d2 < rr * rr) {
            const tt = ta + q.u * (tb - ta);
            if (tt < hitT) { hitT = tt; hitTank = t; hitX = x0 + q.u * (x1 - x0); hitY = y0 + q.u * (y1 - y0); }
          } else if (t.id !== p.owner || p.armed) {
            const nr = rr + 8;
            if (d2 < nr * nr) {
              p.near = p.near || new Set();
              if (!p.near.has(t.id)) { p.near.add(t.id); t.stats.nearMisses++; }
            }
          }
        }
      }
      p.bounces += b;
      if (!p.armed && (p.bounces > 0 || p.owner < 0 || Math.hypot(p.x - this.tanks[p.owner].x, p.y - this.tanks[p.owner].y) > R + p.r + 1)) p.armed = true;
      if (hitTank) {
        if (hitTank.shieldT > 0) {
          // Deflect off the shield.
          let nx = hitX - hitTank.x, ny = hitY - hitTank.y;
          const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
          const dot = p.vx * nx + p.vy * ny;
          if (dot < 0) { p.vx -= 2 * dot * nx; p.vy -= 2 * dot * ny; }
          p.x = hitTank.x + nx * (R + p.r + 0.5); p.y = hitTank.y + ny * (R + p.r + 0.5);
          resolveCircleWalls(p, p.r, this.walls);
          keep.push(p);
          continue;
        }
        // A close pass on an earlier tick that ends in a hit is not a near miss.
        if (p.near && p.near.has(hitTank.id)) hitTank.stats.nearMisses--;
        this.kill(hitTank, p.owner, p.kind, bouncesSoFar);
        continue; // projectile consumed
      }
      keep.push(p);
    }
    this.projectiles = keep;
  }

  steerMissile(p, dt) {
    const cfg = this.cfg, m = this.maze, D = m.cellDist();
    const mc = m.cellOf(p.x, p.y);
    let best = null, bd = Infinity;
    for (const t of this.tanks) {
      if (!t.alive) continue;
      const tc = m.cellOf(t.x, t.y);
      const d = D[mc][tc] * 1000 + Math.hypot(t.x - p.x, t.y - p.y);
      if (d < bd) { bd = d; best = t; }
    }
    if (!best) return;
    p.target = best.id;
    let gx = best.x, gy = best.y;
    if (!segmentClear(p.x, p.y, gx, gy, this.walls, p.r)) {
      const path = m.path(mc, m.cellOf(best.x, best.y));
      if (path.length > 1) { const c = m.center(path[1]); gx = c.x; gy = c.y; }
    }
    const want = Math.atan2(gy - p.y, gx - p.x), cur = Math.atan2(p.vy, p.vx);
    let d = want - cur;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const maxTurn = cfg.homingTurnRate * dt;
    const na = cur + Math.max(-maxTurn, Math.min(maxTurn, d));
    const sp = Math.hypot(p.vx, p.vy);
    p.vx = Math.cos(na) * sp; p.vy = Math.sin(na) * sp;
  }

  stepPowerups() {
    const cfg = this.cfg;
    if (!cfg.powerups) return;
    if (this.time >= this.nextPowerupT) {
      this.nextPowerupT = this.time + this.rng.range(...cfg.powerupInterval);
      if (this.powerups.length < cfg.powerupMaxOnMap) {
        for (let k = 0; k < 30; k++) {
          const c = this.maze.center(this.rng.int(this.maze.nCells));
          const free = this.tanks.every((t) => !t.alive || Math.hypot(t.x - c.x, t.y - c.y) > 3 * cfg.tankRadius)
            && this.powerups.every((b) => Math.hypot(b.x - c.x, b.y - c.y) > 1);
          if (free) { this.powerups.push({ id: this.nextId++, type: this.rng.pick(cfg.powerupTypes), x: c.x, y: c.y }); break; }
        }
      }
    }
    for (const t of this.tanks) {
      if (!t.alive || t.weapon) continue;
      for (let i = 0; i < this.powerups.length; i++) {
        const b = this.powerups[i];
        if (Math.hypot(b.x - t.x, b.y - t.y) < cfg.tankRadius + cfg.powerupPickupRadius) {
          t.weapon = { type: b.type, shots: b.type === 'shotgun' ? cfg.shotgunShots : b.type === 'double' ? cfg.doubleShots : 1 };
          t.stats.powerups++;
          this.events.push({ type: 'pickup', tank: t.id, kind: b.type });
          this.powerups.splice(i, 1);
          break;
        }
      }
    }
  }
}
