// Receding-horizon motion planner (sampled model-predictive control).
// Candidates are two-segment action sequences: action a1 held for k1 ticks,
// then a2 until the horizon. Each is simulated with the exact tank kinematics
// and wall collision, and checked against every predicted projectile at the
// SAME future tick (a time-aware velocity-obstacle test that handles bounces).
import { resolveCircleWalls, segPointDist2, segmentClear, angleWrap } from '../../sim/geometry.js';
import { CONTROLS } from './opponent.js';
import { nextSpeed } from '../../sim/kinematics.js';

export const C_COLL = 1e5;

export class Planner {
  constructor(cfg, params) {
    this.cfg = cfg;
    this.P = params;
    this.H = params.horizon;            // planning horizon (ticks)
    this.H2 = params.horizon + params.tail; // + stationary tail check
    this.K1 = params.k1;                // first-segment durations
    this.prev = null;                   // previous chosen plan {a1,k1,a2}
    const n = this.H + 1;
    this.checkpoints = [Math.round(this.H / 3), Math.round((2 * this.H) / 3), this.H];
    this.cw = [0.25, 0.25, 0.5];
    this.isCheckpoint = new Uint8Array(n);
    for (const k of this.checkpoints) this.isCheckpoint[k] = 1;
    this.trace = Array.from({ length: n }, () => ({ x: 0, y: 0, a: 0 }));
    this.bx = new Float32Array(n); this.by = new Float32Array(n); this.ba = new Float32Array(n);
    this.cx = new Float32Array(n); this.cy = new Float32Array(n); this.ca = new Float32Array(n);
    // prefix buffers per first action
    this.px = CONTROLS.map(() => new Float32Array(n));
    this.py = CONTROLS.map(() => new Float32Array(n));
    this.pa = CONTROLS.map(() => new Float32Array(n));
    this.pv = CONTROLS.map(() => new Float32Array(n));
    this.pc = CONTROLS.map(() => new Float64Array(n));  // cumulative cost
    this.pk = CONTROLS.map(() => new Int32Array(1));     // collision tick (or -1)
    this.pm = CONTROLS.map(() => new Int32Array(n));     // cumulative moving ticks
    // per-tick lists of the tracks the tank could possibly touch (culling)
    this.active = Array.from({ length: this.H2 + 1 }, () => []);
  }

  // For each future tick keep only the tracks that come within reach of where
  // the tank could be by then (plus comfort margin). Most bullets in a busy
  // free-for-all are far away at any given tick; this removes them from the
  // inner loop of every candidate plan.
  cull(me, tracks) {
    const cfg = this.cfg, P = this.P, R = cfg.tankRadius;
    const v = Math.max(cfg.tankSpeed, cfg.tankReverseSpeed) * cfg.dt;
    for (let k = 1; k <= this.H2; k++) {
      const list = this.active[k];
      list.length = 0;
      const reach = v * Math.min(k, this.H) + R + P.safety + P.comfort + 2;
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (k > t.end || k < t.lethalFrom) continue;
        const x0 = t.xs[k - 1], y0 = t.ys[k - 1], x1 = t.xs[k], y1 = t.ys[k];
        const lim = reach + t.r + t.grow * k + Math.abs(x1 - x0) + Math.abs(y1 - y0);
        const dx = x1 - me.x, dy = y1 - me.y;
        if (dx * dx + dy * dy <= lim * lim) list.push(t);
      }
    }
  }

  // tickCost over the culled per-tick lists (used inside plan()).
  costAt(x, y, k) {
    return this.tickCost(x, y, k, this.active[k]);
  }

  // Cost of being at (x,y) after k ticks. Returns -1 cost on collision.
  tickCost(x, y, k, tracks) {
    const R = this.cfg.tankRadius, comfort = this.P.comfort, wc = this.P.wClear;
    let c = 0;
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (k > t.end || k < t.lethalFrom) continue;
      const rr = R + t.r + t.grow * k + this.P.safety;
      const d2 = segPointDist2(t.xs[k - 1], t.ys[k - 1], t.xs[k], t.ys[k], x, y);
      if (d2 < rr * rr) return -1;
      const d = Math.sqrt(d2) - rr;
      if (d < comfort) c += wc * (comfort - d) * (comfort - d);
    }
    // static hazards (known mines): driving onto one is as bad as a hit
    const hz = this.hazards;
    if (hz) for (let i = 0; i < hz.length; i++) {
      const h = hz[i];
      if ((x - h.x) ** 2 + (y - h.y) ** 2 < h.r * h.r) return -1;
    }
    return c;
  }

  step(s, ctrl, walls) {
    const cfg = this.cfg, dt = cfg.dt;
    s.a += ctrl[1] * cfg.tankTurnRate * dt;
    const sp = s.v = nextSpeed(cfg, s.v || 0, ctrl[0]);
    if (sp) {
      s.x += Math.cos(s.a) * sp * dt; s.y += Math.sin(s.a) * sp * dt;
      resolveCircleWalls(s, cfg.tankRadius, this.nav ? this.nav.wallsNear(s.x, s.y) : walls);
    }
  }

  // ctx: { me, tracks, walls, nav, goal:{field, cost(d)}, wGoal, aim, wAim,
  //        exposure:{x,y,w} | null, wMove, frozenTicks }
  plan(ctx) {
    const { me, tracks, walls } = ctx;
    const H = this.H, P = this.P;
    const frozen = ctx.frozenTicks || 0;
    this.nav = ctx.nav;
    this.walls = walls;
    // hazards we already stand in are ignored (every plan would "collide")
    this.hazards = ctx.hazards ? ctx.hazards.filter((h) => (me.x - h.x) ** 2 + (me.y - h.y) ** 2 >= h.r * h.r) : null;
    // Nothing to dodge → a coarser set of timings is enough.
    const K1 = tracks.length || (this.hazards && this.hazards.length) ? this.K1 : this.P.k1Calm;
    let maxK1 = 0;
    for (const k of this.K1) if (k > maxK1) maxK1 = k;
    this.cull(me, tracks);

    // 1. First-segment prefixes.
    for (let i = 0; i < CONTROLS.length; i++) {
      const s = { x: me.x, y: me.y, a: me.a, v: frozen ? 0 : me.sp || 0 };
      const px = this.px[i], py = this.py[i], pa = this.pa[i], pc = this.pc[i], pm = this.pm[i], pv = this.pv[i];
      px[0] = s.x; py[0] = s.y; pa[0] = s.a; pv[0] = s.v; pc[0] = 0; pm[0] = 0;
      this.pk[i][0] = -1;
      for (let k = 1; k <= maxK1; k++) {
        if (k > frozen) this.step(s, CONTROLS[i], walls);
        px[k] = s.x; py[k] = s.y; pa[k] = s.a; pv[k] = s.v;
        pm[k] = pm[k - 1] + (CONTROLS[i][0] !== 0 && k > frozen ? 1 : 0);
        if (this.pk[i][0] >= 0) { pc[k] = pc[k - 1]; continue; }
        const c = this.costAt(s.x, s.y, k);
        if (c < 0) { this.pk[i][0] = k; pc[k] = pc[k - 1]; } else pc[k] = pc[k - 1] + c;
      }
    }

    // 2. Candidates.
    let best = null;
    const pool = [];
    const consider = (i1, k1, i2) => {
      const r = this.evaluate(ctx, i1, k1, i2);
      pool.push(r);
      if (!best || r.cost < best.cost) best = r;
    };
    for (let i1 = 0; i1 < CONTROLS.length; i1++) {
      for (const k1 of K1) for (let i2 = 0; i2 < CONTROLS.length; i2++) {
        if (i2 === i1 && k1 !== K1[0]) continue; // same plan as the shortest k1
        consider(i1, k1, i2);
      }
    }
    if (this.prev && this.prev.k1 > 1) consider(this.prev.i1, this.prev.k1 - 1, this.prev.i2);
    else if (this.prev) consider(this.prev.i2, this.K1[0], this.prev.i2);

    // 3. Danger → beam refinement: extend the best few two-step plans with a
    // third step (a2 held for k2, then a3). This expresses manoeuvres such as
    // "back off, turn, then sprint" that two steps cannot.
    if (best.cost >= P.refineAbove) {
      pool.sort((a, b) => a.cost - b.cost);
      const seen = new Set();
      let used = 0;
      for (const r of pool) {
        const key = r.i1 * 100 + r.k1 * 10 + r.i2;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const k2 of P.k2) {
          const t2 = r.k1 + k2;
          if (t2 >= H) continue;
          for (let i3 = 0; i3 < CONTROLS.length; i3++) {
            if (i3 === r.i2) continue;
            const c = this.evaluate(ctx, r.i1, r.k1, r.i2, (k) => (k <= t2 ? CONTROLS[r.i2] : CONTROLS[i3]));
            if (c.cost < best.cost) best = { ...c, tail: [r.i2, t2, i3] };
          }
        }
        if (++used >= P.beam) break;
      }
    }

    // 3b. Think ahead: a plan is only as good as the options it leaves. From
    // the end state of the best few plans, try every control for the tail
    // window; plans whose end leaves few (or no) ways to survive what is
    // still coming are penalised. This keeps the tank out of spots where
    // ricochets close in from several sides (getting cornered by bullets).
    if (P.wEscape && best.cost < C_COLL && this.tailBusy()) {
      if (best.cost < P.refineAbove) pool.sort((a, b) => a.cost - b.cost);
      const cands = [];
      for (const r of pool) { if (r.coll < 0) cands.push(r); if (cands.length >= P.escapeTop) break; }
      if (!cands.includes(best)) cands.push(best);
      let nb = null;
      for (const r of cands) {
        const c = r.cost + this.escapeCost(r);
        if (!nb || c < nb.cost) nb = { ...r, cost: c };
      }
      best = nb;
    }

    // 4. Emergency: no collision-free candidate → wider random search.
    if (best.cost >= C_COLL && ctx.rng) {
      const extra = this.emergency(ctx, best);
      if (extra && extra.cost < best.cost) best = extra;
    }

    // 5. Squeeze: nothing survives with the safety margin → plan again on
    // the exact hitbox (circle against circle, zero margin). Gaps that are
    // only just wide enough are real gaps.
    if (best.cost >= C_COLL && P.squeeze && !this.squeezing && P.safety > 0) {
      const sf = P.safety, cm = P.comfort;
      this.squeezing = true; P.safety = 0; P.comfort = Math.min(cm, 3);
      try { const sq = this.plan(ctx); if (sq.cost < best.cost) best = sq; }
      finally { P.safety = sf; P.comfort = cm; this.squeezing = false; }
    }

    this.prev = { i1: best.i1, k1: best.k1, i2: best.i2 };
    // Store the chosen trajectory for shot self-checks.
    this.chosen(ctx, best);
    return best;
  }

  // Simulate (prefix i1 for k1 ticks) + (i2 to the horizon) and score it.
  evaluate(ctx, i1, k1, i2, tailCtrls = null) {
    const { tracks, walls } = ctx;
    const H = this.H, P = this.P, frozen = ctx.frozenTicks || 0;
    const kStart = Math.min(k1, H);
    const s = { x: this.px[i1][kStart], y: this.py[i1][kStart], a: this.pa[i1][kStart], v: this.pv[i1][kStart] };
    let cost = this.pc[i1][kStart];
    let moving = this.pm[i1][kStart];
    let coll = this.pk[i1][0] >= 0 && this.pk[i1][0] <= kStart ? this.pk[i1][0] : -1;
    if (coll < 0) {
      for (let k = kStart + 1; k <= H; k++) {
        const ctrl = tailCtrls ? tailCtrls(k) : CONTROLS[i2];
        if (k > frozen) this.step(s, ctrl, walls);
        if (ctrl[0] !== 0 && k > frozen) moving++;
        if (this.isCheckpoint[k]) { const t = this.trace[k]; t.x = s.x; t.y = s.y; t.a = s.a; }
        const c = this.costAt(s.x, s.y, k);
        if (c < 0) { coll = k; break; }
        cost += c;
      }
    }
    if (coll >= 0) {
      cost += C_COLL * (1 + (this.H2 - coll) / this.H2);
      return { cost, i1, k1, i2, coll, x: s.x, y: s.y, a: s.a, v: s.v };
    }
    // Stationary tail: is the end state in the path of something arriving soon after?
    for (let k = H + 1; k <= this.H2; k++) {
      const c = this.costAt(s.x, s.y, k);
      if (c < 0) { cost += P.wTail * (1 + (this.H2 - k) / (this.H2 - H)); break; }
      cost += c * 0.5;
    }
    // Goal / aim / exposure are scored at checkpoints along the plan, not only
    // at its end: otherwise "wait, then act" ties with "act now" and the
    // receding-horizon loop procrastinates forever.
    for (let c = 0; c < this.checkpoints.length - 1; c++) {
      const kc = this.checkpoints[c];
      if (kc <= kStart) cost += this.cw[c] * this.endCost(ctx, { x: this.px[i1][kc], y: this.py[i1][kc], a: this.pa[i1][kc] });
      else cost += this.cw[c] * this.endCost(ctx, this.trace[kc]);
    }
    cost += this.cw[this.cw.length - 1] * this.endCost(ctx, s);
    cost += P.wMove * ctx.wMoveScale * moving;
    if (this.prev && i1 !== (this.prev.k1 > 1 ? this.prev.i1 : this.prev.i2)) cost += P.wSwitch;
    return { cost, i1, k1, i2, coll: -1, x: s.x, y: s.y, a: s.a, v: s.v };
  }

  // Anything predicted to be lethal after the horizon?
  tailBusy() {
    const end = Math.min(this.H2, this.H + (this.P.escapeTicks || this.H2));
    for (let k = this.H + 1; k <= end; k++) if (this.active[k].length) return true;
    return false;
  }

  // Penalty for how few continuations survive from a plan's end state.
  escapeCost(r) {
    const P = this.P;
    let fails = 0;
    // a short look past the plan only: further out, waiting and weaving
    // through gaps (which straight continuations cannot express) matter
    const end = Math.min(this.H2, this.H + (P.escapeTicks || this.H2));
    for (let i = 0; i < CONTROLS.length; i++) {
      const s = { x: r.x, y: r.y, a: r.a, v: r.v };
      for (let k = this.H + 1; k <= end; k++) {
        this.step(s, CONTROLS[i], this.walls);
        if (this.costAt(s.x, s.y, k) < 0) { fails++; break; }
      }
    }
    if (fails === CONTROLS.length) return P.wEscape * 3;
    return P.wEscape * (fails / CONTROLS.length) ** 2;
  }

  endCost(ctx, s) {
    const P = this.P;
    let c = 0;
    if (ctx.goal) c += ctx.wGoal * ctx.goal.cost(ctx.nav.at(ctx.goal.field, s.x, s.y));
    if (ctx.aim !== null && ctx.aim !== undefined) c += ctx.wAim * Math.abs(angleWrap(s.a - ctx.aim));
    if (ctx.exposure) {
      const e = ctx.exposure;
      const d = Math.hypot(s.x - e.x, s.y - e.y);
      if (d < 600 && segmentClear(e.x, e.y, s.x, s.y, ctx.walls, 2.5)) c += e.w * (1 + 120 / Math.max(d, 40));
    }
    if (ctx.pocket) c += ctx.pocket(s.x, s.y);
    if (ctx.danger) c += ctx.danger(s.x, s.y);
    if (ctx.heat) { const n = ctx.nav; c += ctx.wHeat * ctx.heat[n.node(s.x, s.y)]; }
    const open = ctx.nav.opennessAt(s.x, s.y);
    c += P.wOpen * (1 - open);
    return c;
  }

  emergency(ctx, best) {
    const rng = ctx.rng, H = this.H;
    let out = null;
    for (let n = 0; n < this.P.emergencySamples; n++) {
      const a = rng.int(9), b = rng.int(9), c = rng.int(9);
      const t1 = 1 + rng.int(H / 2), t2 = t1 + 1 + rng.int(H - t1);
      const r = this.evaluate(ctx, a, Math.min(t1, this.K1[this.K1.length - 1]), b, (k) => (k <= t2 ? CONTROLS[b] : CONTROLS[c]));
      if (!out || r.cost < out.cost) out = { ...r, tail: [b, t2, c] };
    }
    return out;
  }

  // Re-simulate the chosen plan to expose its trajectory.
  chosen(ctx, best) {
    const frozen = ctx.frozenTicks || 0;
    const s = { x: ctx.me.x, y: ctx.me.y, a: ctx.me.a, v: frozen ? 0 : ctx.me.sp || 0 };
    this.cx[0] = s.x; this.cy[0] = s.y; this.ca[0] = s.a;
    if (!this.seq) this.seq = new Int8Array(this.H + 1);
    for (let k = 1; k <= this.H; k++) {
      let ci;
      if (k <= best.k1) ci = best.i1;
      else if (best.tail) ci = k <= best.tail[1] ? best.tail[0] : best.tail[2];
      else ci = best.i2;
      this.seq[k] = ci;
      const ctrl = CONTROLS[ci];
      if (k > frozen) this.step(s, ctrl, ctx.walls);
      this.cx[k] = s.x; this.cy[k] = s.y; this.ca[k] = s.a;
    }
    this.path = { xs: this.cx, ys: this.cy, as: this.ca, n: this.H };
    this.last = best;
  }

  // Calm ticks (nothing to dodge): keep executing the plan chosen one tick ago
  // instead of re-planning. Shifts the stored trajectory by one tick.
  follow() {
    const H = this.H;
    this.cx.copyWithin(0, 1); this.cy.copyWithin(0, 1); this.ca.copyWithin(0, 1); this.seq.copyWithin(1, 2);
    const i = this.seq[1];
    this.prev = { i1: i, k1: 1, i2: this.seq[Math.min(2, H)] };
    return { cost: this.last.cost, coll: -1, i1: i, k1: 1, i2: i };
  }
}
