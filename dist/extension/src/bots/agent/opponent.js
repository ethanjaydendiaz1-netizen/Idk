import { nextSpeed } from '../../sim/kinematics.js';
import { resolveCircleWalls, segmentClear, angleWrap } from '../../sim/geometry.js';

export const CONTROLS = [];
for (const d of [1, 0, -1]) for (const t of [0, 1, -1]) CONTROLS.push([d, t]);

const TYPES = ['inferred', 'c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'pursue', 'flee', 'powerup'];
const PRIOR = { inferred: 0.3, pursue: 0.15, flee: 0.1, powerup: 0.15 };

export class OpponentModel {
  constructor({ lag = 30, sigma = 14, forget = 0.985 } = {}) {
    this.prev = new Map();
    this.lag = lag; this.sigma = sigma; this.forget = forget;
    this.logw = new Map();
    this.history = new Map();
    this.profile = new Map();
  }

  infer(world, t) {
    const cfg = world.cfg;
    const p = this.prev.get(t.id);
    let drive = 0, turn = 0;
    if (p && p.tick === world.tick - 1) {
      const da = angleWrap(t.a - p.a);
      if (Math.abs(da) > cfg.tankTurnRate * cfg.dt * 0.5) turn = Math.sign(da);
      if (cfg.tankAccel) {
        let best = 1e9;
        for (const d of [1, 0, -1]) { const e = Math.abs(nextSpeed(cfg, p.sp, d) - (t.sp || 0)); if (e < best - 1e-6) { best = e; drive = d; } }
      } else {
        const along = Math.cos(t.a) * (t.x - p.x) + Math.sin(t.a) * (t.y - p.y);
        if (Math.abs(along) > cfg.tankReverseSpeed * cfg.dt * 0.4) drive = Math.sign(along);
      }
    }
    this.prev.set(t.id, { x: t.x, y: t.y, a: t.a, sp: t.sp || 0, tick: world.tick });
    return { drive, turn };
  }

  learn(world, t) {
    const hist = this.history.get(t.id);
    if (!this.logw.has(t.id)) this.logw.set(t.id, new Float64Array(TYPES.length));
    const lw = this.logw.get(t.id);
    if (!hist) return;
    while (hist.length && hist[0].tick < world.tick - this.lag) hist.shift();
    if (hist.length && hist[0].tick === world.tick - this.lag) {
      const preds = hist[0].preds;
      const s2 = 2 * this.sigma * this.sigma;
      let sum = 0, n = 0;
      for (let i = 0; i < TYPES.length; i++) {
        if (!preds[i]) continue;
        const e2 = (preds[i][0] - t.x) ** 2 + (preds[i][1] - t.y) ** 2;
        lw[i] = this.forget * lw[i] + Math.log(Math.exp(-e2 / s2) + 0.02);
        sum += lw[i]; n++;
      }
      for (let i = 0; i < TYPES.length; i++) if (!preds[i] && n) lw[i] = sum / n;
      this.scored = this.scored || new Map();
      this.scored.set(t.id, preds.map(Boolean));
    }
  }

  weights(id, available) {
    const lw = this.logw.get(id) || new Float64Array(TYPES.length);
    let max = -Infinity;
    for (let i = 0; i < TYPES.length; i++) if (available[i] && lw[i] > max) max = lw[i];
    const w = new Float64Array(TYPES.length);
    let sum = 0;
    for (let i = 0; i < TYPES.length; i++) {
      if (!available[i]) continue;
      const prior = PRIOR[TYPES[i]] ?? 0.3 / 9;
      w[i] = prior * Math.exp(Math.max(-30, lw[i] - max));
      sum += w[i];
    }
    for (let i = 0; i < TYPES.length; i++) w[i] /= sum || 1;
    return w;
  }

  dominant(id) {
    const avail = (this.scored && this.scored.get(id)) || TYPES.map(() => true);
    const w = this.weights(id, avail);
    let best = 0;
    for (let i = 1; i < TYPES.length; i++) if (w[i] > w[best]) best = i;
    return { type: TYPES[best], w: w[best], pursue: w[10], flee: w[11] };
  }

  hypotheses(world, t, ticks, inferred, me) {
    const cfg = world.cfg, dt = cfg.dt, R = cfg.tankRadius, walls = world.walls, m = world.maze;
    const nav = this.nav && this.nav.maze === m ? this.nav : null;
    this.learn(world, t);
    const frozen = Math.ceil(t.frozenT / dt);
    const rollouts = new Array(TYPES.length).fill(null);

    const run = (policy) => {
      const xs = new Float32Array(ticks + 1), ys = new Float32Array(ticks + 1);
      const s = { x: t.x, y: t.y, a: t.a, v: frozen ? 0 : t.sp || 0 };
      xs[0] = s.x; ys[0] = s.y;
      for (let k = 1; k <= ticks; k++) {
        if (k > frozen) {
          const [d, tr] = policy(s, k);
          s.a += tr * cfg.tankTurnRate * dt;
          const sp = s.v = nextSpeed(cfg, s.v, d);
          if (sp) { s.x += Math.cos(s.a) * sp * dt; s.y += Math.sin(s.a) * sp * dt; resolveCircleWalls(s, R, nav ? nav.wallsNear(s.x, s.y) : walls); }
        }
        xs[k] = s.x; ys[k] = s.y;
      }
      return { xs, ys };
    };
    const follower = (targetCell, aimAt) => {
      const path = m.path(m.cellOf(t.x, t.y), targetCell);
      let idx = 1;
      return (s) => {
        if (aimAt && Math.hypot(aimAt.x - s.x, aimAt.y - s.y) < 170 && segmentClear(s.x, s.y, aimAt.x, aimAt.y, walls, 2.5)) {
          const d = angleWrap(Math.atan2(aimAt.y - s.y, aimAt.x - s.x) - s.a);
          return [0, Math.abs(d) < 0.035 ? 0 : Math.sign(d)];
        }
        const cur = m.cellOf(s.x, s.y);
        while (idx < path.length - 1 && (path[idx] === cur || path.indexOf(cur) >= idx)) idx = Math.max(idx + 1, path.indexOf(cur) + 1);
        const c = idx < path.length ? m.center(path[idx]) : m.center(targetCell);
        if (Math.hypot(c.x - s.x, c.y - s.y) < 4) return [0, 0];
        const d = angleWrap(Math.atan2(c.y - s.y, c.x - s.x) - s.a);
        return [Math.abs(d) < 0.6 ? 1 : 0, Math.abs(d) < 0.035 ? 0 : Math.sign(d)];
      };
    };

    rollouts[0] = run(() => [inferred.drive, inferred.turn]);
    for (let i = 0; i < 9; i++) rollouts[1 + i] = run(() => CONTROLS[i]);
    if (me) {
      rollouts[10] = run(follower(m.cellOf(me.x, me.y), me));
      const D = m.cellDist(), mc = m.cellOf(me.x, me.y);
      let far = m.cellOf(t.x, t.y);
      for (let c = 0; c < m.nCells; c++) if (D[mc][c] > D[mc][far]) far = c;
      rollouts[11] = run(follower(far, null));
    }
    if (world.powerups.length && !t.weapon) {
      let best = null, bd = Infinity;
      for (const b of world.powerups) { const d = Math.hypot(b.x - t.x, b.y - t.y); if (d < bd) { bd = d; best = b; } }
      rollouts[12] = run(follower(m.cellOf(best.x, best.y), null));
    }

    if (!this.history.has(t.id)) this.history.set(t.id, []);
    const lag = Math.min(this.lag, ticks);
    this.history.get(t.id).push({ tick: world.tick, preds: rollouts.map((r) => (r ? [r.xs[lag], r.ys[lag]] : null)) });

    const w = this.weights(t.id, rollouts.map((r) => !!r));
    const out = [];
    for (let i = 0; i < TYPES.length; i++) if (rollouts[i]) out.push({ ...rollouts[i], w: w[i], type: TYPES[i] });

    if (me) {
      const D = m.cellDist(), d = D[m.cellOf(me.x, me.y)][m.cellOf(t.x, t.y)];
      const p = this.profile.get(t.id) || { lastD: d, approach: 0 };
      if (world.tick - (p.t || 0) >= 30) { p.approach = 0.8 * p.approach + 0.2 * Math.sign(p.lastD - d); p.lastD = d; p.t = world.tick; }
      this.profile.set(t.id, p);
    }
    return out;
  }
}
