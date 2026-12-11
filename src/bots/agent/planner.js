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
    this.HL = Math.max(this.H2, params.longTicks || 0);
    this.active = Array.from({ length: this.HL + 1 }, () => []);
  }

  // For each future tick keep only the tracks that come within reach of where
  // the tank could be by then (plus comfort margin). Most bullets in a busy
  // free-for-all are far away at any given tick; this removes them from the
  // inner loop of every candidate plan.
  cull(me, tracks) {
    const cfg = this.cfg, P = this.P, R = cfg.tankRadius;
    const v = Math.max(cfg.tankSpeed, cfg.tankReverseSpeed) * cfg.dt;
    this.cullEnd = this.H2;
    for (let k = 1; k <= this.HL; k++) {
      const list = this.active[k];
      list.length = 0;
      const reach = v * k + R + P.safety + P.comfort + 2;
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (k > t.end || k < t.lethalFrom) continue;
        const x0 = t.xs[k - 1], y0 = t.ys[k - 1], x1 = t.xs[k], y1 = t.ys[k];
        const lim = reach + t.r + t.grow * k + Math.abs(x1 - x0) + Math.abs(y1 - y0);
        const dx = x1 - me.x, dy = y1 - me.y;
        if (dx * dx + dy * dy <= lim * lim) list.push(t);
      }
      if (list.length && k > this.cullEnd) this.cullEnd = k;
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
    s.bump = 0;
    if (sp) {
      const x = s.x += Math.cos(s.a) * sp * dt, y = s.y += Math.sin(s.a) * sp * dt;
      resolveCircleWalls(s, cfg.tankRadius, this.nav ? this.nav.wallsNear(s.x, s.y) : walls);
      if (s.x !== x || s.y !== y) s.bump = 1; // scraping a wall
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
    if (!this.squeezing) { if (!this.expCache) this.expCache = new Map(); else this.expCache.clear(); }
    // hazards we already stand in are ignored (every plan would "collide")
    this.hazards = ctx.hazards ? ctx.hazards.filter((h) => (me.x - h.x) ** 2 + (me.y - h.y) ** 2 >= h.r * h.r) : null;
    // Nothing to dodge → a coarser set of timings is enough.
    this.cull(me, tracks);
    const pick = this.pick = ctx.goal && ctx.goal.pickup;
    if (!this.pg) this.pg = new Float64Array(CONTROLS.length);
    let near = this.hazards && this.hazards.length > 0;
    for (let k = 1; k <= this.H2 && !near; k++) if (this.active[k].length) near = true;
    const K1 = near ? this.K1 : this.P.k1Calm;
    let maxK1 = 0;
    for (const k of this.K1) if (k > maxK1) maxK1 = k;

    // 1. First-segment prefixes.
    for (let i = 0; i < CONTROLS.length; i++) {
      const s = { x: me.x, y: me.y, a: me.a, v: frozen ? 0 : me.sp || 0 };
      const px = this.px[i], py = this.py[i], pa = this.pa[i], pc = this.pc[i], pm = this.pm[i], pv = this.pv[i];
      px[0] = s.x; py[0] = s.y; pa[0] = s.a; pv[0] = s.v; pc[0] = 0; pm[0] = 0;
      this.pk[i][0] = -1;
      this.pg[i] = Infinity;
      for (let k = 1; k <= maxK1; k++) {
        if (k > frozen) this.step(s, CONTROLS[i], walls);
        if (pick && this.pg[i] === Infinity && (s.x - pick.x) ** 2 + (s.y - pick.y) ** 2 < pick.r * pick.r) this.pg[i] = k;
        px[k] = s.x; py[k] = s.y; pa[k] = s.a; pv[k] = s.v;
        pm[k] = pm[k - 1] + (CONTROLS[i][0] !== 0 && k > frozen ? 1 : 0);
        if (this.pk[i][0] >= 0) { pc[k] = pc[k - 1]; continue; }
        const c = this.costAt(s.x, s.y, k);
        if (c < 0) { this.pk[i][0] = k; pc[k] = pc[k - 1]; } else pc[k] = pc[k - 1] + c + (s.bump && k > frozen ? P.wBump : 0);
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
    // Warm start: the whole control sequence chosen one tick ago, shifted by
    // a tick. An escape found by the deep search (any number of control
    // changes) stays on the table instead of having to be found again.
    if (this.warmOk && this.seq && !this.squeezing) {
      const src = this.longSeq || this.seq, n = src.length - 1;
      const sq = new Int8Array(H + 1);
      for (let k = 1; k <= H; k++) sq[k] = src[Math.min(k + 1, n)];
      const r = this.evaluateSeq(ctx, sq, maxK1);
      if (this.longSeq) { const cont = new Int8Array(this.HL + 1); for (let k = H + 1; k <= this.HL; k++) cont[k] = src[Math.min(k + 1, n)]; r.cont = cont; }
      pool.push(r);
      if (r.cost < best.cost) best = r;
    }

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

    // 3b. Think ahead: a plan is only as good as the options it leaves.
    // From the end state of the best few plans, a small beam search (which
    // can weave, wait and turn, not only drive straight) checks that some
    // way through still exists for the shells predicted after the horizon.
    // Plans that lead into a spot every continuation dies in are penalised
    // by how soon that death comes.
    if (P.longTicks && best.cost < C_COLL && this.cullEnd > H) {
      if (best.cost < P.refineAbove) pool.sort((a, b) => a.cost - b.cost);
      const cands = [];
      for (const r of pool) { if (r.coll < 0) cands.push(r); if (cands.length >= P.escapeTop) break; }
      if (!cands.includes(best)) cands.push(best);
      cands.sort((a, b) => a.cost - b.cost);
      let nb = null;
      const span = this.cullEnd - H;
      for (const r of cands) {
        let d = 0, cont = null;
        // the continuation committed to last tick, if it still works
        if (r.cont) { d = this.rollout(r, r.cont, H, this.cullEnd); if (d >= this.cullEnd) cont = r.cont; }
        // fast path: holding one control is often enough
        if (!cont) for (let i = 0; i < CONTROLS.length && !cont; i++) {
          const dd = this.rolloutConst(r, i, H, this.cullEnd);
          if (dd > d) d = dd;
          if (dd >= this.cullEnd) { cont = this.constSeq(i); }
        }
        if (!cont) {
          const b = this.beamSearch({ x: r.x, y: r.y, a: r.a, v: r.v }, H, this.cullEnd, P.longBeam, P.longSeg, this.HL);
          if (b.depth > d) { d = b.depth; cont = b.nodes.length ? b.nodes[0].sq : null; }
        }
        const miss = 1 - (d - H) / span;
        const c = r.cost + (miss > 0 ? P.wEscape * (1 + 30 * miss * miss) : 0);
        if (!nb || c < nb.cost) nb = { ...r, cost: c, longOk: miss <= 0, longDepth: d, cont };
        // the penalty only adds cost: the first safe plan (cheapest first)
        // beats every later candidate
        if (miss <= 0) break;
      }
      best = nb;
      // Every candidate dooms us later: search the whole long window.
      if (!best.longOk && P.deepBeam > 0) {
        const d = this.deepSearch(ctx, maxK1, this.cullEnd);
        if (d && d.longDepth > (best.longDepth || 0) && d.cost < C_COLL) best = d;
      }
    }

    // 4. Emergency: no collision-free candidate → wider random search.
    if (best.cost >= C_COLL && ctx.rng) {
      const extra = this.emergency(ctx, best);
      if (extra && extra.cost < best.cost) best = extra;
    }

    // 4b. Deep search: still no way out → beam search over control
    // sequences that may change every few ticks (weaving between shells).
    // (with squeezing on, this runs once, on the exact hitbox)
    if (best.cost >= C_COLL && P.deepBeam > 0 && (this.squeezing || !P.squeeze || !(P.safety > 0))) {
      const d = this.deepSearch(ctx, maxK1, Math.max(H, this.cullEnd));
      if (d && d.cost < best.cost) best = d;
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

    // 6. Last ditch: still hit → a wider, finer search on the exact hitbox
    // for any way out (the tank fights for it instead of waiting at a wall).
    if (best.cost >= C_COLL && !this.squeezing && P.deepBeam > 0) {
      const sf = P.safety, w0 = P.deepBeam, s0 = P.deepSeg;
      P.safety = 0; P.deepBeam = w0 * 3; P.deepSeg = 3;
      try { const d = this.deepSearch(ctx, maxK1, Math.max(H, this.cullEnd)); if (d && d.cost < best.cost) best = d; }
      finally { P.safety = sf; P.deepBeam = w0; P.deepSeg = s0; }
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
    const pick = this.pick;
    this.gotAt = pick && this.pg[i1] <= kStart ? this.pg[i1] : Infinity;
    if (coll < 0) {
      for (let k = kStart + 1; k <= H; k++) {
        const ctrl = tailCtrls ? tailCtrls(k) : CONTROLS[i2];
        if (k > frozen) this.step(s, ctrl, walls);
        if (pick && this.gotAt === Infinity && (s.x - pick.x) ** 2 + (s.y - pick.y) ** 2 < pick.r * pick.r) this.gotAt = k;
        if (ctrl[0] !== 0 && k > frozen) moving++;
        if (this.isCheckpoint[k]) { const t = this.trace[k]; t.x = s.x; t.y = s.y; t.a = s.a; }
        const c = this.costAt(s.x, s.y, k);
        if (c < 0) { coll = k; break; }
        cost += c + (s.bump && k > frozen ? P.wBump : 0);
      }
    }
    if (coll >= 0) {
      // later hits are better (shells expire, others change course); among
      // near-equal ones, prefer ending in open space over a corner
      cost += C_COLL * (1 + (this.H2 - coll) / this.H2) + 400 * (1 - ctx.nav.opennessAt(s.x, s.y));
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
      if (kc <= kStart) cost += this.cw[c] * this.endCost(ctx, { x: this.px[i1][kc], y: this.py[i1][kc], a: this.pa[i1][kc] }, kc);
      else cost += this.cw[c] * this.endCost(ctx, this.trace[kc], kc);
    }
    cost += this.cw[this.cw.length - 1] * this.endCost(ctx, s, H);
    cost += P.wMove * ctx.wMoveScale * moving;
    if (this.prev && i1 !== (this.prev.k1 > 1 ? this.prev.i1 : this.prev.i2)) cost += P.wSwitch;
    return { cost, i1, k1, i2, coll: -1, x: s.x, y: s.y, a: s.a, v: s.v };
  }

  // Evaluate an arbitrary control sequence sq[1..H].
  evaluateSeq(ctx, sq, maxK1) {
    const i1 = sq[1];
    let k1 = 1;
    while (k1 < maxK1 && k1 < this.H && sq[k1 + 1] === i1) k1++;
    const r = this.evaluate(ctx, i1, k1, sq[Math.min(k1 + 1, this.H)], (k) => CONTROLS[sq[k]]);
    r.sq = sq;
    return r;
  }

  // Follow controls seq[kFrom+1..kTo] from state s0; deepest safe tick.
  rollout(s0, seq, kFrom, kTo) {
    const s = { x: s0.x, y: s0.y, a: s0.a, v: s0.v };
    for (let k = kFrom + 1; k <= kTo; k++) {
      this.step(s, CONTROLS[seq[k]], this.walls);
      if (this.costAt(s.x, s.y, k) < 0) return k - 1;
    }
    return kTo;
  }

  rolloutConst(s0, i, kFrom, kTo) {
    const s = { x: s0.x, y: s0.y, a: s0.a, v: s0.v }, c = CONTROLS[i];
    for (let k = kFrom + 1; k <= kTo; k++) {
      this.step(s, c, this.walls);
      if (this.costAt(s.x, s.y, k) < 0) return k - 1;
    }
    return kTo;
  }

  constSeq(i) {
    if (!this.constSeqs) this.constSeqs = CONTROLS.map((_, j) => new Int8Array(this.HL + 1).fill(j));
    return this.constSeqs[i];
  }

  // Beam search from state s0 at tick kFrom to kTo over control blocks of L
  // ticks, collisions only (clearance comfort ranks). States reaching the
  // same spot, heading and speed are merged. Returns the deepest tick reached
  // and, if seqLen, the control sequences of the surviving nodes.
  beamSearch(s0, kFrom, kTo, W, L, seqLen, frozen = 0) {
    let nodes = [{ x: s0.x, y: s0.y, a: s0.a, v: s0.v, c: 0, sq: seqLen ? new Int8Array(seqLen + 1) : null }];
    let depth = kFrom;
    for (let k0 = kFrom; k0 < kTo; k0 += L) {
      const k1 = Math.min(kTo, k0 + L);
      const next = new Map();
      for (const n of nodes) {
        for (let i = 0; i < CONTROLS.length; i++) {
          const s = { x: n.x, y: n.y, a: n.a, v: n.v };
          let c = n.c, dead = false;
          for (let k = k0 + 1; k <= k1; k++) {
            if (k > frozen) this.step(s, CONTROLS[i], this.walls);
            const tc = this.costAt(s.x, s.y, k);
            if (tc < 0) { dead = true; break; }
            c += tc;
          }
          if (dead) continue;
          const key = ((s.x / 3) | 0) * 1e6 + ((s.y / 3) | 0) * 100 + (((angleWrap(s.a) + 4) * 3) | 0) * 3 + (s.v > 1 ? 2 : s.v < -1 ? 1 : 0);
          const o = next.get(key);
          if (o && o.c <= c) continue;
          let sq = null;
          if (seqLen) { sq = n.sq.slice(); for (let k = k0 + 1; k <= Math.min(k1, seqLen); k++) sq[k] = i; }
          next.set(key, { x: s.x, y: s.y, a: s.a, v: s.v, c, sq });
        }
      }
      if (!next.size) break;
      nodes = [...next.values()];
      if (nodes.length > W) { nodes.sort((a, b) => a.c - b.c); nodes.length = W; }
      depth = k1;
    }
    return { depth, nodes };
  }

  // No good plan: beam search control sequences that may change every few
  // ticks (weaving between shells) over the horizon, or the long window.
  deepSearch(ctx, maxK1, kTo = this.H) {
    const H = this.H, P = this.P, me = ctx.me;
    const { depth, nodes } = this.beamSearch({ x: me.x, y: me.y, a: me.a, v: ctx.frozenTicks ? 0 : me.sp || 0 }, 0, kTo, P.deepBeam, P.deepSeg || 5, Math.max(H, kTo), ctx.frozenTicks || 0);
    if (!nodes.length || depth === 0) return null;
    let out = null;
    const top = Math.min(nodes.length, 6), dH = Math.min(depth, H);
    for (let j = 0; j < top; j++) {
      const full = nodes[j].sq, sq = full.slice(0, H + 1);
      for (let k = dH + 1; k <= H; k++) sq[k] = sq[dH] || 4;
      const r = this.evaluateSeq(ctx, sq, maxK1);
      r.longDepth = depth;
      if (full.length > H + 1) r.cont = full;
      if (!out || r.cost < out.cost) out = r;
    }
    return out;
  }

  endCost(ctx, s, k = 0) {
    const P = this.P;
    let c = 0;
    // gap timing: be where the space-time schedule says, when it says
    if (ctx.schedule && k) { const q = ctx.schedule(k); c += ctx.wSched * Math.hypot(s.x - q[0], s.y - q[1]); }
    if (ctx.goal && !(ctx.goal.pickup && k >= this.gotAt)) { c += ctx.wGoal * ctx.goal.cost(ctx.nav.at(ctx.goal.field, s.x, s.y)); if (ctx.goal.extra) c += ctx.wGoal * ctx.goal.extra(s.x, s.y); }
    if (ctx.aim !== null && ctx.aim !== undefined) c += ctx.wAim * Math.abs(angleWrap(s.a - ctx.aim));
    if (ctx.exposure) {
      const e = ctx.exposure;
      const d = Math.hypot(s.x - e.x, s.y - e.y);
      if (d < 600) {
        // line-of-sight results cached per navigation cell for this tick
        const node = ctx.nav.node(s.x, s.y);
        let vis = this.expCache.get(node);
        if (vis === undefined) { vis = segmentClear(e.x, e.y, s.x, s.y, ctx.walls, 2.5); this.expCache.set(node, vis); }
        if (vis) c += e.w * (1 + 120 / Math.max(d, 40));
      }
    }
    if (ctx.pocket) c += ctx.pocket(s.x, s.y);
    if (ctx.danger) c += ctx.danger(s.x, s.y);
    if (ctx.heat) { const h = ctx.heat[ctx.nav.node(s.x, s.y)]; c += ctx.wHeat * (ctx.wHeat < 0 ? Math.min(h, 2.5) : h); }
    if (ctx.zone) { const z = ctx.zone, d = Math.hypot(s.x - z.x, s.y - z.y) - z.r; if (d > 0) c += 1500 + z.w * 8 * ctx.nav.at(z.field, s.x, s.y); }
    if (ctx.crowd) {
      const D = P.spaceDist;
      for (const t of ctx.crowd) { const d = Math.hypot(s.x - t.x, s.y - t.y); if (d < D) c += P.wSpace * (1 - d / D) * (1 - d / D) * 4; }
    }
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
      if (best.sq) ci = best.sq[k];
      else if (k <= best.k1) ci = best.i1;
      else if (best.tail) ci = k <= best.tail[1] ? best.tail[0] : best.tail[2];
      else ci = best.i2;
      this.seq[k] = ci;
      const ctrl = CONTROLS[ci];
      if (k > frozen) this.step(s, ctrl, ctx.walls);
      this.cx[k] = s.x; this.cy[k] = s.y; this.ca[k] = s.a;
    }
    this.path = { xs: this.cx, ys: this.cy, as: this.ca, n: this.H };
    this.last = best;
    // the long route: this plan, then the continuation that survives after it
    if (best.cont && best.longOk !== false) {
      const L = new Int8Array(this.HL + 1);
      for (let k = 1; k <= this.H; k++) L[k] = this.seq[k];
      for (let k = this.H + 1; k <= this.HL; k++) L[k] = best.cont[k];
      this.longSeq = L;
    } else this.longSeq = null;
  }

  // Calm ticks (nothing to dodge): keep executing the plan chosen one tick ago
  // instead of re-planning. Shifts the stored trajectory by one tick.
  follow() {
    const H = this.H;
    this.cx.copyWithin(0, 1); this.cy.copyWithin(0, 1); this.ca.copyWithin(0, 1); this.seq.copyWithin(1, 2);
    if (this.longSeq) this.longSeq.copyWithin(1, 2);
    const i = this.seq[1];
    this.prev = { i1: i, k1: 1, i2: this.seq[Math.min(2, H)] };
    return { cost: this.last.cost, coll: -1, i1: i, k1: 1, i2: i };
  }
}
