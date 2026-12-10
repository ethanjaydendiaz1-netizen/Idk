// The advanced agent: world model → threat prediction, shot planning, tactics
// → motion planner → arbiter. See docs/ARCHITECTURE.md.
import { Rng } from '../../sim/rng.js';
import { segmentClear, angleWrap } from '../../sim/geometry.js';
import { IDLE, traceProjectile } from '../common.js';
import { NavGrid } from './navgrid.js';
import { predictThreats, filterNear } from './threats.js';
import { OpponentModel, CONTROLS } from './opponent.js';
import { weaponSpec, evaluateWeapon, evaluateRay, scoreShot } from './shots.js';
import { Planner, C_COLL } from './planner.js';
import { Tactics } from './tactics.js';

export const DEFAULT_PARAMS = Object.freeze({
  // planner
  horizon: 60, tail: 30, k1: [3, 8, 16, 28, 45],
  comfort: 10, wClear: 0.6, safety: 1.0, wTail: 3000, wMove: 0.15, wSwitch: 3,
  wOpen: 15, emergencySamples: 250,
  refineAbove: 2000, beam: 8, k2: [6, 14, 26],
  // tactics
  tacticsEvery: 12, standoff: 130, retreatDist: 260, hysteresis: 1.2, powerupGain: 1.6,
  wGoal: 1.0, wExposureAttack: 20, wExposureRetreat: 70, wExposurePowerup: 35,
  // aiming / firing
  aimEvery: 3, aimMaxT: 3.0, hypTicks: 180, wAim: 60, wPreAim: 10,
  minAimScore: 0.12, rotPenalty: 0.25,
  fireThr: [0.3, 0.42, 0.6], doubleThr: 0.25, shotgunThr: 0.5,
  shieldTrigger: 15, homingMaxCells: 2,
});

const navCache = new WeakMap();

export class Agent {
  constructor(id, params = {}, seed = 1) {
    this.id = id;
    this.name = params.name || 'agent';
    this.P = { ...DEFAULT_PARAMS, ...params };
    this.rng = new Rng(seed);
    this.opp = new OpponentModel();
    this.tactics = new Tactics(this.P);
    this.planner = null;
    this.maze = null;
    this.aim = null;
    this.debug = {};
  }

  reset(world) {
    this.maze = world.maze;
    let nav = navCache.get(world.maze);
    if (!nav) { nav = new NavGrid(world.maze, world.cfg); navCache.set(world.maze, nav); }
    this.nav = nav;
    this.planner = new Planner(world.cfg, this.P);
    this.tactics = new Tactics(this.P);
    this.opp = new OpponentModel();
    this.aim = null;
  }

  act(world) {
    const me = world.tanks[this.id];
    if (!me.alive) return IDLE;
    if (this.maze !== world.maze) this.reset(world);
    const cfg = world.cfg, P = this.P, dt = cfg.dt;

    // --- World model ---------------------------------------------------
    const opp = this.pickOpponent(world, me);
    const inferred = opp ? this.opp.infer(world, opp) : null;
    const ammo = me.weapon ? 1 : world.ammo(me);
    const oppAmmo = opp ? world.ammo(opp) : 0;
    const reach = (P.horizon + P.tail) * dt * cfg.tankSpeed + cfg.tankRadius + 20;
    const localWalls = world.walls.filter((w) => w.x1 > me.x - reach && w.x0 < me.x + reach && w.y1 > me.y - reach && w.y0 < me.y + reach);
    const tracks = filterNear(predictThreats(world, this.id, P.horizon + P.tail), me.x, me.y, reach + 40);

    // --- Tactics -------------------------------------------------------
    if (world.tick % P.tacticsEvery === 0 || !this.tactics.goal) this.tactics.update(world, me, opp, this.nav, ammo, oppAmmo);

    // --- Aim search ----------------------------------------------------
    const spec = weaponSpec(cfg, me.weapon);
    let hyps = null;
    if (opp) {
      const oppWalls = world.walls; // opponent may be anywhere
      hyps = this.opp.hypotheses(world, opp, P.hypTicks, inferred, oppWalls);
    }
    const selfPath = this.planner.path || { xs: [me.x], ys: [me.y], n: 0 };
    const shotCtx = { walls: world.walls, cfg, hyps: hyps || [], hypTicks: P.hypTicks, self: selfPath, maxT: P.aimMaxT };
    if (opp && spec.type !== 'shield' && (world.tick % P.aimEvery === 0 || !this.aim)) this.aim = this.searchAim(world, me, opp, spec, shotCtx);

    let aimHeading = null, wAim = 0;
    if (opp && this.aim && this.aim.score >= P.minAimScore) { aimHeading = this.aim.ang; wAim = P.wAim * (0.5 + this.aim.score); }
    else if (opp) { aimHeading = this.preAim(world, me, opp); wAim = P.wPreAim; }

    // --- Motion plan ---------------------------------------------------
    const exposure = opp && oppAmmo > 0 && me.shieldT < 1 ? { x: opp.x, y: opp.y, w: this.tactics.wExposure ?? P.wExposureAttack } : null;
    const holding = this.aim && this.aim.score >= 0.3;
    const plan = this.planner.plan({
      me, tracks, walls: localWalls, nav: this.nav, rng: this.rng,
      goal: this.tactics.goal, wGoal: holding ? P.wGoal * 0.3 : P.wGoal,
      aim: aimHeading, wAim, exposure,
      wMoveScale: holding ? 3 : 1,
      frozenTicks: Math.ceil(me.frozenT / dt),
    });
    const ctrl = plan.tail && plan.k1 < 1 ? CONTROLS[plan.tail[0]] : CONTROLS[plan.i1];
    const out = { drive: ctrl[0], turn: ctrl[1], fire: false };

    // --- Fire decision (arbiter) ----------------------------------------
    if (opp && world.canFire(me)) out.fire = this.decideFire(world, me, opp, spec, shotCtx, plan, ammo);
    this.debug = { mode: this.tactics.mode, cost: plan.cost, coll: plan.coll, aim: this.aim, threats: tracks.length };
    return out;
  }

  pickOpponent(world, me) {
    const m = world.maze, D = m.cellDist(), mc = m.cellOf(me.x, me.y);
    let best = null, bd = Infinity;
    for (const t of world.tanks) {
      if (!t.alive || t.id === me.id) continue;
      const d = D[mc][m.cellOf(t.x, t.y)] * 1000 + Math.hypot(t.x - me.x, t.y - me.y);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  // Sweep every heading the tank can actually reach: turning moves the heading
  // in fixed steps (turnRate·dt), so candidates are a + n·step. Rotation time
  // to reach a candidate is |n| ticks and is added to its time-to-hit.
  searchAim(world, me, opp, spec, ctx) {
    const P = this.P, cfg = world.cfg, dt = cfg.dt;
    if (spec.type === 'homing') return null;
    const step = cfg.tankTurnRate * dt;
    const half = Math.ceil(Math.PI / step);
    const stride = spec.type === 'shotgun' ? 3 : 1;
    let best = null;
    for (let n = -half; n <= half; n += stride) {
      const ang = me.a + n * step;
      const r = evaluateWeapon(ctx, me.x, me.y, ang, spec, opp);
      const rot = Math.abs(n) * dt;
      const score = scoreShot({ ...r, tHit: r.tHit + rot }) - P.rotPenalty * rot * 0.1;
      if (!best || score > best.score) best = { ang, n, score, p: r.p };
    }
    return best;
  }

  // Heading toward where the opponent will appear: direct if visible, else
  // toward the furthest visible cell on the maze path to it.
  preAim(world, me, opp) {
    if (segmentClear(me.x, me.y, opp.x, opp.y, world.walls, 2.5)) return Math.atan2(opp.y - me.y, opp.x - me.x);
    const m = world.maze, path = m.path(m.cellOf(me.x, me.y), m.cellOf(opp.x, opp.y));
    for (let i = path.length - 1; i >= 1; i--) {
      const c = m.center(path[i]);
      if (segmentClear(me.x, me.y, c.x, c.y, world.walls, 2.5)) return Math.atan2(c.y - me.y, c.x - me.x);
    }
    return null;
  }

  decideFire(world, me, opp, spec, ctx, plan, ammo) {
    const P = this.P, path = this.planner.path, cfg = world.cfg;
    if (spec.type === 'shield') {
      return plan.coll >= 0 && plan.coll <= P.shieldTrigger;
    }
    // State after this tick's movement (the world moves tanks before firing).
    const x = path.xs[1], y = path.ys[1], a = path.as[1];
    const self = { xs: path.xs.subarray(1), ys: path.ys.subarray(1), n: path.n - 1 };
    const fctx = { ...ctx, self };
    if (spec.type === 'homing') return this.homingOk(world, me, opp, spec, fctx, x, y, a);
    const r = evaluateWeapon(fctx, x, y, a, spec, opp);
    if (r.veto) return false;
    if (opp.shieldT > r.tHit) return false;
    let thr;
    if (spec.type === 'laser') return r.p >= 1;
    if (spec.type === 'shotgun') thr = P.shotgunThr;
    else if (spec.type === 'double') thr = P.doubleThr;
    else thr = ammo >= 4 ? P.fireThr[0] : ammo >= 2 ? P.fireThr[1] : P.fireThr[2];
    return scoreShot(r) >= thr * 0.5 && r.p >= thr;
  }

  // Fire a homing missile only if, when it starts homing, it will be clearly
  // closer (in maze distance) to the opponent than to us.
  homingOk(world, me, opp, spec, ctx, x, y, a) {
    const cfg = world.cfg, m = world.maze, D = m.cellDist();
    const r = evaluateRay({ ...ctx, maxT: cfg.homingDelay }, x, y, a, { ...spec, life: cfg.homingDelay });
    if (r.veto) return false;
    const segs = traceProjectile(world.walls, x, y, a, spec.speed, spec.r, cfg.homingDelay, cfg);
    const last = segs[segs.length - 1];
    const mc = m.cellOf(last[2], last[3]);
    const dOpp = D[mc][m.cellOf(opp.x, opp.y)], dMe = D[mc][m.cellOf(ctx.self.xs[ctx.self.n], ctx.self.ys[ctx.self.n])];
    return dOpp <= this.P.homingMaxCells && dOpp + 1 < dMe;
  }
}
