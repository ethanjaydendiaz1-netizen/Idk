// Shot evaluation: trace a would-be projectile with every bounce, then test it
// against the opponent's motion hypotheses (hit probability) and our own
// planned trajectory (self-risk).
import { traceProjectile } from '../common.js';
import { segPointDist2 } from '../../sim/geometry.js';

export function weaponSpec(cfg, weapon) {
  const type = weapon ? weapon.type : 'bullet';
  switch (type) {
    case 'double': return { type, speed: cfg.bulletSpeed, r: cfg.bulletRadius, life: cfg.doubleLife };
    case 'shotgun': return { type, speed: cfg.shotgunSpeed, r: 1.5, life: cfg.shotgunLife, pellets: cfg.shotgunPellets, spread: cfg.shotgunSpread };
    case 'homing': return { type, speed: cfg.homingSpeed, r: 4, life: cfg.homingLife };
    case 'laser': return { type, speed: Infinity, r: 1, life: 0 };
    case 'shield': return { type };
    case 'gatling': return { type, speed: cfg.gatlingSpeed, r: cfg.gatlingRadius, life: cfg.gatlingLife };
    // a frag bomb only has to get near: we detonate it when it is close
    case 'frag': return { type, speed: cfg.fragSpeed, r: cfg.fragRadius, life: cfg.fragLife, pad: 40 };
    case 'deathray': return { type, speed: Infinity, delay: Math.ceil(cfg.deathrayCharge / cfg.dt) };
    case 'rc': return { type, speed: cfg.rcSpeed, r: cfg.rcRadius, life: cfg.rcLife };
    case 'mine': return { type };
    default: return { type: 'bullet', speed: cfg.bulletSpeed, r: cfg.bulletRadius, life: cfg.bulletLife };
  }
}

// ctx: { walls, cfg, hyps:[{xs,ys,w}], hypTicks, self:{xs,ys,n}, maxT }
// Returns { p, tHit, veto, risk } for a single projectile.
export function evaluateRay(ctx, x, y, angle, spec) {
  const { walls, cfg, hyps, self } = ctx;
  const dt = cfg.dt, R = cfg.tankRadius;
  const maxT = Math.min(spec.life, ctx.maxT);
  const segs = traceProjectile(walls, x, y, angle, spec.speed, spec.r, maxT, cfg);
  const hitR2 = (R + spec.r - 0.5 + (spec.pad || 0)) ** 2;
  const selfR2 = (R + spec.r + 3) ** 2;
  const selfTailR2 = (R + spec.r + 8) ** 2;
  const nH = hyps.length;
  const hitAt = new Int32Array(nH).fill(-1);
  let remaining = nH, veto = false, risk = 0, bSum = 0, bW = 0, near = 0, press = 0;
  // shell management: ticks this shell spends close to us (clutter we must
  // later dodge) and close to the opponent's likeliest future (pressure)
  const clutR2 = (ctx.clutterR || 60) ** 2, pressR2 = (ctx.pressR || 110) ** 2;
  let top = null;
  for (const H of hyps) if (!top || H.w > top.w) top = H;
  const K = Math.min(Math.floor(maxT / dt), ctx.hypTicks);
  let si = 0;
  for (let k = 1; k <= K; k++) {
    const t = k * dt;
    while (si < segs.length - 1 && segs[si][5] < t) si++;
    const s = segs[si];
    if (!s || t > s[5] + 1e-9) break;
    const u = s[5] > s[4] ? (t - s[4]) / (s[5] - s[4]) : 1;
    const bx = s[0] + (s[2] - s[0]) * u, by = s[1] + (s[3] - s[1]) * u;
    // self-risk (our planned path, then our end position)
    if (k > 3 || s[6] > 0) {
      let sx, sy;
      // after k ticks the shell is at trace time k·dt and we are at self[k]
      // (self[0] = where we are now; the firing tick moves us to self[1])
      const ks = k;
      if (ks <= self.n) { sx = self.xs[ks]; sy = self.ys[ks]; } else { sx = self.xs[self.n]; sy = self.ys[self.n]; }
      const d2 = (bx - sx) ** 2 + (by - sy) ** 2;
      if (ks <= self.n ? d2 < selfR2 : d2 < selfTailR2) {
        if (ks <= self.n || t < 1.5) { veto = true; break; }
        risk += 1;
      } else if (k > 6 && d2 < clutR2) near++;
    }
    if (top && (bx - top.xs[k]) ** 2 + (by - top.ys[k]) ** 2 < pressR2) press++;
    for (let h = 0; h < nH; h++) {
      if (hitAt[h] >= 0) continue;
      const H = hyps[h];
      const d2 = (bx - H.xs[k]) ** 2 + (by - H.ys[k]) ** 2;
      if (d2 < hitR2) { hitAt[h] = k; remaining--; bSum += H.w * s[6]; bW += H.w; }
    }
    if (remaining === 0 && k > self.n) break;
  }
  // p = probability mass newly covered by this shot: futures that bullets
  // already in flight will hit earlier do not count again (joint coverage).
  // pAll = total mass covered by this shot and the bullets in flight.
  const cov = ctx.covered;
  let p = 0, tSum = 0, pAll = 0;
  for (let h = 0; h < nH; h++) {
    const prior = cov && cov[h] >= 0 ? cov[h] : -1;
    if (hitAt[h] >= 0 && (prior < 0 || hitAt[h] < prior)) { p += hyps[h].w; tSum += hyps[h].w * hitAt[h] * dt; }
    if (hitAt[h] >= 0 || prior >= 0) pAll += hyps[h].w;
  }
  const tHit = p > 0 ? tSum / p : Infinity;
  // bounces: average number of wall bounces before the hit (trick shots)
  return { p, pAll, tHit, veto, risk, hitAt, bounces: bW > 0 ? bSum / bW : 0, clutter: near * dt, press: press * dt };
}

// Laser: instant beam with bounces against the opponent's current position.
export function evaluateLaser(ctx, x, y, angle, target) {
  const { walls, cfg } = ctx;
  const R = cfg.tankRadius;
  const segs = traceProjectile(walls, x, y, angle, 1, 1, cfg.laserRange, cfg, 64);
  let p = 0, veto = false;
  for (const s of segs) {
    const selfHit = s[6] > 0 && segPointDist2(s[0], s[1], s[2], s[3], x, y) < (R + 1) ** 2;
    const hit = segPointDist2(s[0], s[1], s[2], s[3], target.x, target.y) < (R - 1) ** 2;
    if (hit) { p = 1; break; }
    if (selfHit) { veto = true; break; }
  }
  return { p, tHit: 0, veto, risk: 0 };
}

// Shotgun: a hypothesis counts as hit if any pellet hits it.
export function evaluateShotgun(ctx, x, y, angle, spec) {
  const n = spec.pellets, nH = ctx.hyps.length;
  const first = new Array(nH).fill(Infinity);
  for (let i = 0; i < n; i++) {
    const f = (i / (n - 1)) * 2 - 1;
    const r = evaluateRay(ctx, x, y, angle + f * spec.spread, spec);
    if (r.veto) return { p: 0, tHit: Infinity, veto: true, risk: 0 };
    for (let h = 0; h < nH; h++) if (r.hitAt[h] >= 0 && r.hitAt[h] < first[h]) first[h] = r.hitAt[h];
  }
  let p = 0, tSum = 0;
  for (let h = 0; h < nH; h++) if (first[h] < Infinity) { p += ctx.hyps[h].w; tSum += ctx.hyps[h].w * first[h] * ctx.cfg.dt; }
  return { p, tHit: p > 0 ? tSum / p : Infinity, veto: false, risk: 0 };
}

// Death ray: straight through interior walls, fired `delay` ticks from now
// (charge time + rotation). Hit mass = hypotheses on the beam at that tick.
export function evaluateDeathray(ctx, x, y, angle, delay) {
  const { cfg, hyps, bounds } = ctx;
  const k = Math.min(delay, ctx.hypTicks);
  const dx = Math.cos(angle), dy = Math.sin(angle);
  let L = Infinity;
  if (dx > 1e-9) L = Math.min(L, (bounds.w - x) / dx); else if (dx < -1e-9) L = Math.min(L, -x / dx);
  if (dy > 1e-9) L = Math.min(L, (bounds.h - y) / dy); else if (dy < -1e-9) L = Math.min(L, -y / dy);
  const reach = cfg.tankRadius + cfg.deathrayHalfWidth - 1;
  let p = 0;
  for (const H of hyps) if (segPointDist2(x, y, x + dx * L, y + dy * L, H.xs[k], H.ys[k]) < reach * reach) p += H.w;
  return { p, pAll: p, tHit: k * cfg.dt, veto: false, risk: 0 };
}

export function scoreShot(r) {
  if (r.veto || r.p <= 0) return 0;
  return r.p / (1 + r.tHit / 1.2) - 0.05 * r.risk;
}

// Evaluate the current weapon fired at `angle` from (x,y).
export function evaluateWeapon(ctx, x, y, angle, spec, opp) {
  switch (spec.type) {
    case 'laser': return evaluateLaser(ctx, x, y, angle, opp);
    case 'shotgun': return evaluateShotgun(ctx, x, y, angle, spec);
    case 'shield': case 'mine': case 'rc': return { p: 0, tHit: Infinity, veto: true, risk: 0 };
    case 'deathray': return evaluateDeathray(ctx, x, y, angle, spec.delay + (ctx.extraDelay || 0));
    default: return evaluateRay(ctx, x, y, angle, spec);
  }
}
