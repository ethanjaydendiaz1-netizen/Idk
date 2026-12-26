import { Rng } from '../../sim/rng.js';
import { segmentClear, angleWrap, resolveCircleWalls } from '../../sim/geometry.js';
import { IDLE, traceProjectile, turnToward } from '../common.js';
import { NavGrid } from './navgrid.js';
import { predictThreats, filterNear, burst } from './threats.js';
import { OpponentModel, CONTROLS } from './opponent.js';
import { weaponSpec, evaluateWeapon, evaluateRay, scoreShot } from './shots.js';
import { Planner, C_COLL } from './planner.js';
import { Tactics } from './tactics.js';
import { MazeInfo } from './mazeinfo.js';
import { GapPlanner } from './gaps.js';
import { adaptToRules, ruleBase } from './rules.js';

export const DEFAULT_PARAMS = Object.freeze({
  horizon: 60, tail: 30, k1: [3, 8, 16, 28, 45], k1Calm: [3, 12, 30],
  comfort: 10, wClear: 0.6, safety: 0.5, wTail: 3000, wMove: 0.15, wSwitch: 3,
  wOpen: 15, emergencySamples: 250, wEscape: 700, escapeTop: 6,
  refineAbove: 2000, beam: 8, k2: [6, 14, 26],
  tacticsEvery: 12, standoff: 130, retreatDist: 260, hysteresis: 1.2, powerupGain: 1.6,
  pressureDelay: 4, pressureRamp: 20, trapMaxPocket: 4, wPocket: 40, wAmbushAim: 30,
  wGoal: 1.0, wExposureAttack: 20, wExposureRetreat: 70, wExposurePowerup: 35,
  aimEvery: 3, aimMaxT: 3.0, hypTicks: 180, wAim: 60, wPreAim: 10,
  minAimScore: 0.12, rotPenalty: 0.25,
  fireThr: [0.22, 0.32, 0.5], doubleThr: 0.25, shotgunThr: 0.5,
  shieldTrigger: 15, homingMaxCells: 2, wLaserDanger: 250,
  gatlingThr: 0.2, fragThr: 0.35, fragBlast: 75, deathrayThr: 0.55,
  rcMaxCells: 6, sideTargets: 0, ramDist: 60, wRam: 400, wPB: 0, pbDist: 120, pbFacing: true, doomBoost: 6, phantom: true, kbEvery: 6, kbDelay: 10, phantomMax: 1, phantomCost: 600, kbStrike: 0.6, kbTarget: true, ruleAdapt: true, ruleDistance: false, trapFire: false, sureShot: 0, trapAim: 0, fireBase: 0.85, mineSpacing: 2, wBlastDanger: 400, blastPredict: true,
  reactTicks: 0, maxTracks: 64, calmSkip: true, squeeze: true, deepBeam: 40, deepSeg: 5, longTicks: 150, longBeam: 10, longSeg: 10,
  wSpace: 60, spaceDist: 115, zoneMargin: 30, wZone: 4,
  gapTiming: true, gapCount: 6, gapEvery: 6, wSched: 2.5, replanEvery: 2, clearTicks: 15, wBump: 40, weaponPatience: 4, maxIdle: 30, idleQuick: 15,
  wPress: 0.04, wClutter: 0.15, maxOwnNear: 3, maxClutter: 0.6,
  pressShots: true, pressAmmo: 0.6, pressMinDist: 200, pressMin: 0.6,
  foresee: 150, wHeat: 18, heatEvery: 3, heatRadius: 340, heatStep: 3, heatTau: 45,
  stormHold: true, stormCount: 5, stormPerShell: 0.8, stormRadius: 160, stormTicks: 90, holdRadius: 150, holdEvery: 10, holdMax: 180, holdCooldown: 120,
});

export const STYLES = {
  balanced: { adaptive: true, fireThr: [0.17, 0.25, 0.4], minAimScore: 0.08 },
  flex: { comfort: 3, wClear: 0.25, safety: 0.5, wMove: 0.45 },
  attack: {
    attackBias: 2, retreatBias: -3, ambushBias: -3, powerupGain: 0.8, spaceDist: 85,
    armedAttack: 0.6, wDeadEnd: 0, wHeat: 8, pressMinDist: 160, pressAmmo: 0.5,
    standoff: 115, minStandoff: 90, tooCloseCost: 2, wGoal: 2, wExposureAttack: 4, wPocket: 0, wMove: 0.05,
    pressureDelay: 0, pressureRamp: 1,
    fireThr: [0.15, 0.22, 0.35], doubleThr: 0.15, shotgunThr: 0.35, gatlingThr: 0.12, fragThr: 0.25, deathrayThr: 0.45, minAimScore: 0.08,
    comfort: 4, wClear: 0.3, stormHold: false,
  },
  sniper: {
    standoff: 260, minStandoff: 200, tooCloseCost: 2, attackBias: 0.3, retreatBias: 0.2,
    wExposureAttack: 30, fireThr: [0.5, 0.6, 0.72], minAimScore: 0.25, aimMaxT: 4.5, hypTicks: 240, wAim: 90, pressureDelay: 14,
    aimEvery: 1, keepAim: true, anticipate: 30, trapAim: 3, trapFire: true,
    // Caught at close range: drop the long game, close in and fire on looser shots for a few seconds.
    revenge: 3, revengeThr: 0.7, caughtClose: 130,
    caughtMode: { standoff: 100, minStandoff: 50, tooCloseCost: 0.3, attackBias: 1.5, retreatBias: -1, fireThr: [0.2, 0.28, 0.4], minAimScore: 0.08, trapFire: false, pressureDelay: 2 },
  },
  trapper: {
    trapBias: 1.2, trapMaxPocket: 7, attackBias: 0.2, standoff: 120, minStandoff: 80,
    mineSpacing: 1, fireThr: [0.25, 0.35, 0.5],
  },
  ambusher: {
    alwaysAmbush: true, smartAmbush: true, ambushBias: 1.2, wAmbushAim: 60, attackBias: -0.4, pressureDelay: 20,
    fireThr: [0.3, 0.4, 0.55], wExposureRetreat: 120,
  },
  collector: {
    powerupGain: 4, wExposurePowerup: 15, attackBias: -0.2, armedAttack: 1.2,
    powerupValues: { laser: 1.0, shield: 0.95, deathray: 0.9, double: 0.8, gatling: 0.75, shotgun: 0.7, frag: 0.55, homing: 0.45, mine: 0.4, rc: 0.35 },
    shieldUrgency: 1.4, boxCaution: 0.85, boxPocketMul: 0.45,
    gatlingThr: 0.15, doubleThr: 0.15, shotgunThr: 0.3,
  },
  trickster: {
    trickBonus: 0.35, comfort: 4, wClear: 0.3, safety: 0.6, wMove: 0.4,
    fireThr: [0.25, 0.35, 0.5], aimMaxT: 4, hypTicks: 240,
  },
  hunter: {
    target: 'leader', attackBias: 0.6, retreatBias: -0.5, standoff: 140, minStandoff: 100, tooCloseCost: 1.5,
    pressureDelay: 3, pressureRamp: 10, fireThr: [0.22, 0.32, 0.5], wHeat: 12, searchMemory: 14,
  },
  vulture: {
    target: 'weak', attackBias: 0.2, ambushBias: 0.3, standoff: 170, wExposureAttack: 30,
    fireThr: [0.28, 0.38, 0.52], pressureDelay: 12, strike: true, revenge: 3.5, revengeThr: 0.55,
  },
  flexer: {
    wHeat: -75, comfort: 3, wClear: 0.1, safety: 0.5, stormHold: false, wMove: 0.02, wOpen: 5, wSpace: 30, spaceDist: 70,
    noLighten: true, horizon: 60, tail: 30, k1: [3, 8, 16, 28, 45], k2: [6, 14, 26], beam: 8, maxTracks: 120, emergencySamples: 300,
    longTicks: 200, longBeam: 16, deepBeam: 100, escapeTop: 8,
    wExposureAttack: 6, attackBias: 0.4, retreatBias: -1, pressureDelay: 4, flexOnlyImpossible: true, flexRetreatHeat: 45, wPB: 400, pbDist: 100, pbBusy: 0.2, duelHeat: 1.5, ramDist: 40, wRam: 200,
  },
  ghost: {
    wExposureAttack: 70, wExposureRetreat: 150, trickBonus: 0.25, wMove: 0.04, comfort: 13, wClear: 0.8,
    wHeat: 30, standoff: 190, fireThr: [0.3, 0.42, 0.6], minAimScore: 0.14, pressShots: false,
  },
  defense: {
    attackBias: 0.3, retreatBias: 0.2, ambushBias: 0.4, strike: true,
    standoff: 180, retreatDist: 280, wExposureAttack: 35, wExposureRetreat: 100,
    pressureDelay: 6, fireThr: [0.26, 0.36, 0.52],
    comfort: 14, wClear: 0.9, wOpen: 40, maxOwnNear: 2,
    tail: 45, wEscape: 2500, escapeTop: 10, stormCount: 3, wHeat: 45, foresee: 180, longTicks: 200, longBeam: 14, deepBeam: 80,
    wPocket: 220, wDeadEnd: 120, pocketAlways: true, trapMaxPocket: 6, trapBias: 0.3,
    powerupValues: { shield: 1.2, laser: 0.9, deathray: 0.7, double: 0.7, shotgun: 0.6, gatling: 0.6, homing: 0.5, frag: 0.4, rc: 0.2, mine: 0.6 },
  },
};

const navCache = new WeakMap();
const REPOS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];

export function boxGoal(nav, b, cfg) {
  const r = cfg.tankRadius + cfg.powerupPickupRadius - 4;
  return { key: 'box' + b.id, field: nav.field([{ x: b.x, y: b.y }]), cost: (d) => 2 * d, extra: (x, y) => (Math.hypot(x - b.x, y - b.y) > r ? 80 : 0), pickup: { x: b.x, y: b.y, r } };
}

export class Agent {
  constructor(id, params = {}, seed = 1) {
    this.id = id;
    this.name = params.name || 'agent';
    this.P = { ...DEFAULT_PARAMS, ...(STYLES[params.style] || {}), ...params };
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
    this.planner.K1 = this.P.k1;
    this.tactics = new Tactics(this.P);
    this.opp = new OpponentModel();
    this.opp.nav = nav;
    this.aim = null;
  }

  setQuality(level) {
    level = this.P.noLighten ? 0 : Math.max(0, level + (this.P.qualityBias || 0));
    if (level === this.quality) return;
    this.quality = level;
    if (!this.baseQ) this.baseQ = { k1: this.P.k1, aimEvery: this.P.aimEvery, beam: this.P.beam, emergencySamples: this.P.emergencySamples, hypTicks: this.P.hypTicks, maxTracks: this.P.maxTracks, escapeTop: this.P.escapeTop, heatEvery: this.P.heatEvery, longBeam: this.P.longBeam, deepBeam: this.P.deepBeam, replanEvery: this.P.replanEvery, doomBoost: this.P.doomBoost, trapAim: this.P.trapAim, duelHeat: this.P.duelHeat, phantom: this.P.phantom };
    const b = this.baseQ;
    const q = level >= 1 ? { k1: b.k1.filter((_, i) => i % 2 === 0 || i === b.k1.length - 1), aimEvery: b.aimEvery + 3 * level, beam: Math.max(2, b.beam - 2), emergencySamples: Math.round(b.emergencySamples / 2), hypTicks: Math.min(b.hypTicks, 120), maxTracks: Math.min(b.maxTracks, 44), longBeam: Math.max(6, Math.round(b.longBeam * 0.7)), deepBeam: Math.round(b.deepBeam / 2), replanEvery: Math.max(b.replanEvery, 3) } : b;
    if (level >= 1) q.phantom = level >= 2 ? false : b.phantom;
    if (level >= 2) Object.assign(q, { k1: [b.k1[0], b.k1[Math.floor(b.k1.length / 2)], b.k1[b.k1.length - 1]], hypTicks: Math.min(b.hypTicks, 90), maxTracks: Math.min(b.maxTracks, 32), escapeTop: Math.min(b.escapeTop, 3), heatEvery: b.heatEvery * 2, longBeam: Math.min(b.longBeam, 6), deepBeam: Math.min(b.deepBeam, 20), replanEvery: Math.max(b.replanEvery, 4) });
    if (level >= 3) Object.assign(q, { k1: [b.k1[0], b.k1[b.k1.length - 1]], aimEvery: b.aimEvery + 9, hypTicks: Math.min(b.hypTicks, 60), maxTracks: Math.min(b.maxTracks, 24), longBeam: 4, deepBeam: 12, replanEvery: Math.max(b.replanEvery, 6), emergencySamples: 40, heatEvery: b.heatEvery * 3 });
    if (this.P.keepAim) { q.aimEvery = b.aimEvery; q.hypTicks = b.hypTicks; }
    if (level >= 1) Object.assign(q, { doomBoost: level >= 2 ? 0 : Math.min(b.doomBoost || 0, 3), trapAim: level >= 2 ? 0 : Math.min(b.trapAim || 0, 2) });
    Object.assign(this.P, q);
    if (this.planner) this.planner.K1 = this.P.k1;
  }

  fogView(world) {
    const me = world.tanks[this.id], cfg = world.cfg, F = world.fog;
    const view = Object.create(world);
    view.tanks = world.tanks.map((t) => {
      if (t.id === this.id || !t.alive) return t;
      const d = Math.hypot(t.x - me.x, t.y - me.y);
      const seen = d < F.near || (d < F.sight && segmentClear(me.x, me.y, t.x, t.y, world.walls, 1));
      return seen ? t : { ...t, alive: false, hidden: true };
    });
    view.projectiles = world.projectiles.filter((p) => p.owner === this.id || Math.hypot(p.x - me.x, p.y - me.y) < F.shells);
    view.mines = world.mines.filter((mm) => mm.owner === this.id || Math.hypot(mm.x - me.x, mm.y - me.y) < F.near);
    return view;
  }

  // Cheap tick: keep following the last plan (used when the match's thinking budget is spent).
  // Returns null when a full think is required.
  coast(world) {
    const me = world.tanks[this.id], pl = this.planner;
    // Calm bots may ride their plan up to 4 ticks, endangered ones 1, and nobody coasts past a shell fired
    // nearby since its last think (that shell is not in the plan).
    const cap = this.danger >= 3 ? 1 : this.danger >= 2 ? 2 : 4;
    if (!me.alive || world.fog || me.rcId >= 0 || (this.coasted || 0) >= cap || !pl || !pl.seq || !pl.last || pl.lastTick !== world.tick - 1 || this.maze !== world.maze) return null;
    if (pl.cfg !== world.cfg) return null;
    const fresh = ((this.coasted || 0) + 1) * world.cfg.dt + 1e-6;
    for (const p of world.projectiles) if (p.age <= fresh && p.owner !== this.id && Math.abs(p.x - me.x) < 260 && Math.abs(p.y - me.y) < 260) return null;
    this.coasted = (this.coasted || 0) + 1;
    const plan = pl.follow();
    pl.lastTick = world.tick;
    const ctrl = CONTROLS[plan.i1];
    return { drive: ctrl[0], turn: ctrl[1], fire: false };
  }

  act(world) {
    this.coasted = 0;
    if (world.fog) world = this.fogView(world);
    const me = world.tanks[this.id];
    if (!me.alive) return IDLE;
    if (this.maze !== world.maze) this.reset(world);
    if (this.planner.cfg !== world.cfg) this.planner.cfg = world.cfg;
    if (this.P.ruleAdapt && this.ruleCfg !== world.cfg) { this.ruleCfg = world.cfg; if (!this.ruleBase) this.ruleBase = ruleBase(this.P); this.threat = adaptToRules(this.P, this.ruleBase, world.cfg); }
    const cfg = world.cfg, P = this.P, dt = cfg.dt;
    if (me.rcId >= 0) return this.steerRc(world, me);

    if ((P.revenge || P.caughtMode) && this.allTracks) {
      // Caught: an enemy shell is about to pass close by. Remember who fired it.
      const R = cfg.tankRadius + 26;
      for (const t of this.allTracks) {
        if (t.owner < 0 || t.owner === this.id || !world.tanks[t.owner] || !world.tanks[t.owner].alive) continue;
        for (let k = Math.max(1, t.lethalFrom); k <= Math.min(t.end, 24); k += 3) if ((t.xs[k] - me.x) ** 2 + (t.ys[k] - me.y) ** 2 < R * R) { this.caughtBy = t.owner; this.caughtT = world.time; break; }
      }
    }
    if (P.caughtClose) for (const t of world.tanks) {
      if (!t.alive || t.id === this.id || world.teams && world.teams[t.id] === world.teams[this.id]) continue;
      if ((t.x - me.x) ** 2 + (t.y - me.y) ** 2 < P.caughtClose ** 2 && segmentClear(me.x, me.y, t.x, t.y, world.walls, 2)) { this.caughtBy = t.id; this.caughtT = world.time; break; }
    }
    if (P.caughtMode) {
      // Caught: switch to this personality's close-range answer until the revenge window ends.
      const c = this.caughtBy !== undefined && world.time - this.caughtT < (P.revenge || 3) ? world.tanks[this.caughtBy] : null;
      const on = !!(c && c.alive);
      if (on && !this.caughtSave) { this.caughtSave = {}; for (const k in P.caughtMode) { this.caughtSave[k] = P[k]; P[k] = P.caughtMode[k]; } }
      else if (!on && this.caughtSave) { Object.assign(P, this.caughtSave); this.caughtSave = null; }
    }
    const opp = this.pickOpponent(world, me);
    if (opp) this.lastSeen = { x: opp.x, y: opp.y, t: world.time };
    else {
      const m = world.maze;
      const sd = this.search ? Math.hypot(this.search.x - me.x, this.search.y - me.y) : 0;
      const reached = this.search && (sd < m.cell || (sd < 150 && segmentClear(me.x, me.y, this.search.x, this.search.y, world.walls, 2)));
      if (!this.search || reached || world.time - this.search.t > 5) {
        if (this.lastSeen && world.time - this.lastSeen.t < (P.searchMemory || 6) && !reached) this.search = { ...this.lastSeen, t: world.time };
        else {
          const info = MazeInfo.of(m);
          let c = 0;
          const D = m.cellDist(), mc = m.cellOf(me.x, me.y);
          for (let k = 0; k < 30; k++) { c = this.rng.int(m.cols * m.rows); if (info.degree[c] >= 3 && D[mc][c] >= 2) break; }
          const p = m.center(c);
          this.search = { x: p.x, y: p.y, t: world.time };
        }
        this.lastSeen = null;
      }
    }
    this.tactics.search = opp ? null : this.search;
    if (!opp) this.aim = null;
    const inferred = opp ? this.opp.infer(world, opp) : null;
    const ammo = me.weapon ? 1 : world.ammo(me);
    const oppAmmo = opp ? world.ammo(opp) : 0;
    const reach = Math.max(P.horizon + P.tail, P.longTicks || 0) * dt * cfg.tankSpeed + cfg.tankRadius + 20;
    const localWalls = world.walls.filter((w) => w.x1 > me.x - reach && w.x0 < me.x + reach && w.y1 > me.y - reach && w.y0 < me.y + reach);
    const seen = P.reactTicks > 0 ? world.projectiles.filter((p) => p.owner === this.id || p.age * 60 >= P.reactTicks) : world.projectiles;
    const all = predictThreats(world, this.id, Math.max(P.horizon + P.tail, P.foresee || 0), seen);
    if (P.blastPredict) this.blastTracks(world, me, all, Math.max(P.horizon + P.tail, P.foresee || 0));
    if (P.wHeat && ((world.tick + 3 * this.id) % P.heatEvery === 0 || !this.heat)) this.heat = this.heatMap(world, me, all);
    let tracks = filterNear(all, me.x, me.y, reach + 40);
    if (tracks.length > P.maxTracks) {
      const md = new Map();
      for (const t of tracks) { let m = Infinity; for (let k = Math.max(0, t.lethalFrom); k <= t.end; k += 3) m = Math.min(m, Math.hypot(t.xs[k] - me.x, t.ys[k] - me.y)); md.set(t, m); }
      tracks = tracks.sort((a, b) => md.get(a) - md.get(b)).slice(0, P.maxTracks);
    }
    this.lastTracks = tracks; this.allTracks = all;

    const duel = world.tanks.length === 2;
    if (world.events.some((e) => e.type === 'kill' || (duel && e.type === 'fire')) || world.tick === 0) this.tactics.noteAction(world.time);
    if ((world.tick + this.id) % P.tacticsEvery === 0 || !this.tactics.goal) {
      const profile = opp ? { ...this.opp.dominant(opp.id), approach: this.opp.profile.get(opp.id)?.approach ?? 0 } : null;
      this.tactics.update(world, me, opp, this.nav, ammo, oppAmmo, profile);
    }

    let goal = this.tactics.goal;
    const zone = world.zone;
    let zoneSafe = 0;
    if (zone) {
      const m = world.maze;
      if (this.zPrev && world.time > this.zPrev.t) this.zRate = Math.max(0, (this.zPrev.r - zone.r) / (world.time - this.zPrev.t));
      this.zPrev = { r: zone.r, t: world.time };
      const rf = Math.max(m.cell * 1.1, zone.r - (this.zRate || 0) * 3);
      zoneSafe = Math.max(m.cell * 0.35, rf - Math.max(P.zoneMargin, m.cell * 0.6));
      if (!this.zoneGoal || this.zoneGoal.nav !== this.nav || this.zoneGoal.x !== zone.x || this.zoneGoal.y !== zone.y) this.zoneGoal = { nav: this.nav, x: zone.x, y: zone.y, goal: { key: 'zone', field: this.nav.field([{ x: zone.x, y: zone.y }]), cost: (d) => d } };
      if (Math.hypot(me.x - zone.x, me.y - zone.y) > zoneSafe - 30) goal = this.zoneGoal.goal;
    }
    const mvd = this.lastPos ? Math.hypot(me.x - this.lastPos.x, me.y - this.lastPos.y) : 1;
    this.lastPos = { x: me.x, y: me.y };
    this.idle = mvd < 0.2 ? (this.idle || 0) + 1 : 0;
    // Stand-still knowledge: standing is fine while it does something (a shell is about to pass close by,
    // waiting for a gap or out a storm, a lined-up shot, an ambush). Pointless standing gets a nudge quickly.
    const why = this.idle ? this.stillReason(world, me, tracks) : null;
    this.stillWhy = why;
    const limit = why === 'dodge' ? 6 * P.maxIdle : why === 'gap' || why === 'hold' ? 4 * P.maxIdle : why === 'ambush' ? 3 * P.maxIdle : why === 'aim' ? 1.5 * P.maxIdle : P.idleQuick;
    if (this.idle > limit) {
      this.nudge = this.reposition(world, me, opp, goal, zone ? { x: zone.x, y: zone.y, r: zoneSafe } : null);
      this.idle = 0;
    }
    // A nudge lasts its full time: once there the bot holds the new spot instead of being pulled straight back.
    if (this.nudge && world.tick < this.nudge.until) goal = this.nudge.goal; else this.nudge = null;
    const box = this.nearBox(world, me, opp);
    if (box && !this.hold) goal = box;
    const storm = this.stormCount(tracks, me);
    const need = Math.max(P.stormCount, Math.ceil(P.stormPerShell * cfg.maxBullets));
    let schedule = null;
    if (P.gapTiming && goal && storm >= Math.min(need, P.gapCount)) {
      if (!this.gapPlan || world.tick - this.gapPlan.tick >= P.gapEvery || this.gapPlan.goal !== goal) {
        if (!this.gaps || this.gaps.nav !== this.nav || this.gaps.cfgSpeed !== cfg.tankSpeed) { this.gaps = new GapPlanner(this.nav, cfg); this.gaps.cfgSpeed = cfg.tankSpeed; }
        const g = this.gaps.plan(me, tracks, cfg.tankRadius, goal.field);
        this.gapPlan = { tick: world.tick, goal, g };
      }
      const gp = this.gapPlan, el = world.tick - gp.tick;
      if (gp.g.progress >= 2 * this.gaps.res) {
        schedule = (k) => {
          const u = (k + el) / gp.g.S, s0 = Math.floor(u), f = u - s0;
          const a = gp.g.at(s0), b = gp.g.at(s0 + 1);
          return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        };
        this.gapWait = gp.g.wait - el;
      }
    } else this.gapPlan = null;
    this.timing = !!schedule;
    const outside = zone && Math.hypot(me.x - zone.x, me.y - zone.y) > zoneSafe;
    if (P.stormHold && !schedule && !outside && this.tactics.mode !== 'hill' && world.tick >= (this.holdBlockedUntil || 0) && storm >= need) {
      if (!this.hold) this.holdStart = world.tick;
      if (world.tick - this.holdStart > P.holdMax) { this.hold = null; this.holdBlockedUntil = world.tick + P.holdCooldown; }
      else {
        if (!this.hold || world.tick - this.hold.tick >= P.holdEvery) this.hold = this.holdSpot(world, me, opp, tracks, zone ? { x: zone.x, y: zone.y, r: zoneSafe } : null);
        if (this.hold) goal = this.hold.goal;
      }
    } else this.hold = null;

    this.duel = world.tanks.filter((t) => t.alive).length <= 2;
    const spec = weaponSpec(cfg, me.weapon);
    let hyps = null;
    if (opp) {
      const hc = this.hypCache, n = P.hypTicks + 1;
      if (hc && hc.id === opp.id && hc.tick === world.tick - 1 && !hc.shifted && hc.n === n) {
        hyps = hc.hyps.map((h) => ({ ...h, xs: h.xs.subarray(1), ys: h.ys.subarray(1) }));
        this.hypCache = { id: opp.id, tick: world.tick, n, hyps, shifted: true };
      } else {
        hyps = this.opp.hypotheses(world, opp, n, inferred, me);
        this.hypCache = { id: opp.id, tick: world.tick, n, hyps, shifted: false };
      }
    }
    const selfPath = this.planner.path || { xs: [me.x], ys: [me.y], n: 0 };
    const covered = hyps ? this.coverage(world, hyps) : null;
    const shotCtx = { walls: world.walls, cfg, hyps: hyps || [], hypTicks: P.hypTicks, self: selfPath, maxT: P.aimMaxT, covered, bounds: { w: world.maze.width, h: world.maze.height }, pressR: P.pressR, pressLos: P.pressLos !== false, side: P.sideTargets ? this.sideTargets(world, me, opp) : null };
    if (opp && spec.type !== 'shield' && ((world.tick + 2 * this.id) % (this.duel ? 1 : P.aimEvery) === 0 || !this.aim)) { this.aim = this.searchAim(world, me, opp, spec, shotCtx); if (P.aimNoise) this.err = (this.rng.next() + this.rng.next() - 1) * P.aimNoise; }

    let aimHeading = null, wAim = 0;
    if (opp && this.aim && this.aim.score >= P.minAimScore) { aimHeading = this.aim.ang - (this.err || 0); wAim = P.wAim * (0.5 + this.aim.score); }
    else if (opp) { aimHeading = this.preAim(world, me, opp); wAim = this.tactics.ambush ? P.wAmbushAim : P.wPreAim; }

    if (aimHeading !== null) {
      if (this.aimHold !== undefined && this.aimHold !== null && Math.abs(angleWrap(aimHeading - this.aimHold)) < 0.1) aimHeading = this.aimHold;
      this.aimHold = aimHeading;
    } else this.aimHold = null;
    const exposure = opp && oppAmmo > 0 && me.shieldT < 1 ? { x: opp.x, y: opp.y, w: (this.tactics.wExposure ?? P.wExposureAttack) * (this.nudge ? 0.5 : 1) } : null;
    const holding = this.aim && this.aim.score >= 0.3 && !this.nudge;
    if (this.nudge) wAim *= 0.2;
    let ptracks = tracks;
    if (P.phantom) {
      if ((world.tick + this.id) % P.kbEvery === 0) this.phantoms = world.fog || me.frozenT > 0 ? [] : this.killBox(world, me, me.x, me.y, Math.max(2, P.phantomMax)).slice(0, P.phantomMax).map((q) => ({ ...q, t0: world.tick }));
      if (this.phantoms && this.phantoms.length && P.phantomCost > 0) { ptracks = tracks.concat(this.phantoms.map((ph) => this.phantomTrack(world, ph))); this.kbN = (this.kbN || 0) + 1; }
    }
    const calm = !ptracks.length && !world.mines.length && me.frozenT <= 0 && this.planner.last && this.planner.last.cost < C_COLL;
    this.planner.warmOk = this.planner.lastTick === world.tick - 1;
    const fresh = this.planner.lastTick === world.tick - 1 && this.planner.last && this.planner.last.cost < C_COLL;
    const skip = fresh && me.frozenT <= 0 && !this.hold && (
      (calm && P.calmSkip && (world.tick + this.id) % 2 === 1)
      || (P.replanEvery > 1 && (this.sinceReplan || 0) < P.replanEvery - 1 && this.pathClear(ptracks)));
    this.sinceReplan = skip ? (this.sinceReplan || 0) + 1 : 0;
    const plan = skip ? this.planner.follow() : this.planner.plan({
      me, tracks: ptracks, walls: localWalls, nav: this.nav, rng: this.rng,
      goal, wGoal: holding ? P.wGoal * 0.3 : P.wGoal,
      aim: aimHeading, wAim, exposure,
      wMoveScale: holding ? 3 : 1,
      frozenTicks: Math.ceil(me.frozenT / dt),
      pocket: opp && (oppAmmo > 1 || P.pocketAlways) ? this.pocketCost(world) : null,
      danger: this.weaponDanger(world, opp),
      schedule, wSched: P.wSched,
      heat: P.wHeat ? this.heat : null, wHeat: (P.flexOnlyImpossible ? (this.planner.last && this.planner.last.coll >= 0 ? P.flexRetreatHeat : P.wHeat) : P.wHeat < 0 && storm >= (P.flexRetreat || Infinity) ? P.flexRetreatHeat : P.wHeat < 0 && storm >= (P.flexMax || Infinity) ? P.flexCalm : P.wHeat) * (tracks.length > 12 && !P.flexOnlyImpossible ? 0.35 : 1) * (this.tactics.mode === 'hill' && P.wHeat > 0 ? 0.4 : 1),
      zone: zone ? { x: zone.x, y: zone.y, r: zoneSafe, w: P.wZone, field: this.zoneGoal.goal.field } : null,
      pb: P.wPB ? world.tanks.filter((t) => t.alive && t.id !== this.id && !(world.teams && world.teams[t.id] === world.teams[this.id]) && Math.abs(t.x - me.x) < 260 && Math.abs(t.y - me.y) < 260 && world.ammo(t) > 0)
        .map((t) => ({ x: t.x, y: t.y, vx: t.vx, vy: t.vy, a: t.a, los: segmentClear(t.x, t.y, me.x, me.y, world.walls, 1), busy: this.dueling(world, t) })) : null,
      rams: world.tanks.filter((t) => t.alive && t.id !== this.id && Math.abs(t.x - me.x) < 200 && Math.abs(t.y - me.y) < 200),
      foes: P.wLearn > 0 || this.riskLog ? world.tanks.filter((t) => t.alive && t.id !== this.id && !(world.teams && world.teams[t.id] === world.teams[this.id]) && world.ammo(t) > 0 && Math.abs(t.x - me.x) < 420 && Math.abs(t.y - me.y) < 420).map((t) => ({ x: t.x, y: t.y, a: t.a })) : null,
      crowd: P.wSpace && this.tactics.mode !== 'hill' ? world.tanks.filter((t) => t.alive && t.id !== this.id && Math.abs(t.x - me.x) < 300 && Math.abs(t.y - me.y) < 300) : null,
      hazards: world.mines.length ? world.mines.map((m) => ({ x: m.x, y: m.y, r: cfg.tankRadius + cfg.mineRadius + 1.5 })) : null,
    });
    this.planner.lastTick = world.tick;
    // How much this bot needs to think next tick (the engine's budget serves the most endangered first):
    // 3 = no clean escape, 2 = shell within ~1 s of driving, 1 = shells around, 0 = calm.
    let near = 0;
    for (const t of tracks) { const k = Math.max(0, t.lethalFrom); if (k <= t.end && Math.abs(t.xs[k] - me.x) < 170 && Math.abs(t.ys[k] - me.y) < 170) { near = 1; break; } }
    this.danger = plan.cost >= C_COLL || plan.coll >= 0 ? 3 : near ? 2 : tracks.length ? 1 : 0;
    const ctrl = plan.tail && plan.k1 < 1 ? CONTROLS[plan.tail[0]] : CONTROLS[plan.i1];
    const out = { drive: ctrl[0], turn: ctrl[1], fire: false };

    if (opp && world.canFire(me)) out.fire = this.decideFire(world, me, opp, spec, shotCtx, plan, ammo);
    if (out.fire) { this.shotLog = (this.shotLog || []).filter((q) => world.time - q.t < 0.7); this.shotLog.push({ a: this.planner.path.as[1], t: world.time, at: opp.id }); }
    this.debug = { mode: this.hold ? 'hold' : this.timing ? 'timing' : this.tactics.mode, cost: plan.cost, coll: plan.coll, aim: this.aim, threats: tracks.length, pressure: this.tactics.pressure };
    return out;
  }

  reposition(world, me, opp, goal, zone) {
    const m = world.maze, nav = this.nav, D = m.cellDist(), mc = m.cellOf(me.x, me.y), P = this.P;
    const pocket = this.pocketCost(world), danger = this.weaponDanger(world, opp), off = m.cell * 0.28;
    let best = null, bs = Infinity;
    const recent = (this.nudgeSpots || []).filter((q) => world.time - q.t < 8);
    this.nudgeSpots = recent;
    const here = goal ? goal.cost(nav.at(goal.field, me.x, me.y)) : 0;
    for (let c = 0; c < m.nCells; c++) {
      if (D[mc][c] > 2) continue;
      const p = m.center(c);
      for (const [ox, oy] of REPOS) {
        const x = p.x + ox * off, y = p.y + oy * off, n = nav.node(x, y);
        if (!nav.pass[n] || Math.hypot(x - me.x, y - me.y) < m.cell * 0.5) continue;
        if (zone && Math.hypot(x - zone.x, y - zone.y) > zone.r) continue;
        if (recent.some((q) => Math.hypot(q.x - x, q.y - y) < m.cell * 0.5)) continue;
        const gc = goal ? goal.cost(nav.at(goal.field, x, y)) : 0;
        // A spot clearly worse for the current goal would only pull the bot back afterwards (a round trip).
        if (goal && gc > here + 1.5 * m.cell) continue;
        let sc = gc + Math.abs(P.wHeat) * (this.heat ? this.heat[n] : 0) + P.wOpen * (1 - nav.open[n]);
        if (pocket) sc += pocket(x, y);
        if (danger) sc += danger(x, y);
        // Prefer a peek: a spot with a firing line to the opponent (when it has one, it can shoot from there).
        if (opp && segmentClear(opp.x, opp.y, x, y, world.walls, 2.5)) sc -= m.cell * 0.8;
        if (sc < bs) { bs = sc; best = { x, y }; }
      }
    }
    if (!best) return null;
    this.nudgeSpots.push({ x: best.x, y: best.y, t: world.time });
    return { x: best.x, y: best.y, until: world.tick + 120, goal: { key: 'nudge', field: nav.field([best]), cost: (d) => 1.5 * d } };
  }

  nearBox(world, me, opp) {
    if (me.weapon || !world.powerups.length) return null;
    const m = world.maze, cfg = world.cfg;
    let nb = null, nd = m.cell * 1.4;
    for (const b of world.powerups) {
      const d = Math.hypot(b.x - me.x, b.y - me.y);
      if (d >= nd || !segmentClear(me.x, me.y, b.x, b.y, world.walls, cfg.tankRadius * 0.7)) continue;
      if (opp && Math.hypot(opp.x - b.x, opp.y - b.y) < d * 0.5) continue;
      nd = d; nb = b;
    }
    if (!nb) return null;
    if (!this.boxGoals || this.boxGoals.maze !== m) this.boxGoals = { maze: m, map: new Map() };
    let g = this.boxGoals.map.get(nb.id);
    if (!g) { g = boxGoal(this.nav, nb, cfg); this.boxGoals.map.set(nb.id, g); }
    return g;
  }

  pathClear(tracks) {
    const pl = this.planner, H = pl.H;
    if (!pl.cx) return false;
    for (let k = 1; k < H; k++) {
      const c = pl.tickCost(pl.cx[k + 1], pl.cy[k + 1], k, tracks);
      if (c < 0 || (k <= this.P.clearTicks && c > 0)) return false;
    }
    return true;
  }

  debugFrame() {
    const r = (v) => Math.round(v);
    const out = { m: this.hold ? 'hold' : this.tactics.mode || '', pr: Math.round((this.tactics.pressure || 0) * 100) / 100 };
    const path = this.planner && this.planner.path;
    if (path) { out.plan = []; for (let k = 0; k <= path.n; k += 6) out.plan.push([r(path.xs[k]), r(path.ys[k])]); }
    if (this.aim && this.aim.score >= this.P.minAimScore) out.aim = [Math.round(this.aim.ang * 100) / 100, Math.round(this.aim.score * 100) / 100];
    out.thr = (this.lastTracks || []).slice(0, 10).map((t) => {
      const pts = [];
      for (let k = 0; k <= Math.min(t.end, 60); k += 6) pts.push([r(t.xs[k]), r(t.ys[k])]);
      return pts;
    });
    out.danger = this.debug.coll >= 0 ? 1 : 0;
    return out;
  }

  heatMap(world, me, tracks) {
    const P = this.P, nav = this.nav, res = nav.res, nx = nav.nx, ny = nav.ny, cfg = world.cfg;
    const heat = this.heatBuf && this.heatBuf.length === nx * ny ? this.heatBuf.fill(0) : (this.heatBuf = new Float32Array(nx * ny));
    const R2 = P.heatRadius * P.heatRadius, step = P.heatStep, tau = P.heatTau;
    for (const t of tracks) {
      const rad = Math.ceil((cfg.tankRadius + t.r + 8 + t.grow * 30) / res), rr = rad * rad;
      const end = Math.min(t.end, P.foresee);
      for (let k = Math.max(t.lethalFrom, 0); k <= end; k += step) {
        const x = t.xs[k], y = t.ys[k];
        if ((x - me.x) ** 2 + (y - me.y) ** 2 > R2) continue;
        const w = 1 / (1 + k / tau);
        const ci = Math.floor(x / res), cj = Math.floor(y / res);
        for (let j = Math.max(0, cj - rad); j <= Math.min(ny - 1, cj + rad); j++) {
          const dj = (j - cj) * (j - cj), row = j * nx;
          for (let i = Math.max(0, ci - rad); i <= Math.min(nx - 1, ci + rad); i++) {
            const d2 = (i - ci) * (i - ci) + dj;
            if (d2 <= rr) heat[row + i] += w * (1 - d2 / (rr + 1));
          }
        }
      }
    }
    if (P.duelHeat) {
      // Duel lanes: two enemies with a barrel lined up on each other. The lane between them is crossfire.
      const ts = world.tanks.filter((t) => t.alive && t.id !== this.id && world.ammo(t) > 0), rad = Math.ceil((cfg.tankRadius + 10) / res), rr = rad * rad;
      for (let a = 0; a < ts.length; a++) for (let b = a + 1; b < ts.length; b++) {
        const A = ts[a], B = ts[b], dx = B.x - A.x, dy = B.y - A.y, d = Math.hypot(dx, dy);
        if (d < 120 || d > 420) continue;
        const ang = Math.atan2(dy, dx);
        if (Math.abs(angleWrap(ang - A.a)) > 0.35 && Math.abs(angleWrap(ang + Math.PI - B.a)) > 0.35) continue;
        if (!segmentClear(A.x, A.y, B.x, B.y, world.walls, 1)) continue;
        for (let u = 0.15; u <= 0.85; u += res / d) {
          const x = A.x + dx * u, y = A.y + dy * u;
          if ((x - me.x) ** 2 + (y - me.y) ** 2 > R2) continue;
          const ci = Math.floor(x / res), cj = Math.floor(y / res);
          for (let j = Math.max(0, cj - rad); j <= Math.min(ny - 1, cj + rad); j++) for (let i = Math.max(0, ci - rad); i <= Math.min(nx - 1, ci + rad); i++) {
            const d2 = (i - ci) ** 2 + (j - cj) ** 2;
            if (d2 <= rr) heat[j * nx + i] += P.duelHeat * (1 - d2 / (rr + 1));
          }
        }
      }
    }
    return heat;
  }

  // Rough paths of the other enemies near me (standing, or keeping their current motion), so a shot
  // aimed at the main target also counts the tanks it would run into on the way.
  sideTargets(world, me, opp) {
    const P = this.P, dt = world.cfg.dt, K = P.hypTicks + 1, out = [];
    for (const t of world.tanks) {
      if (!t.alive || t.id === me.id || (opp && t.id === opp.id) || (world.teams && world.teams[t.id] === world.teams[me.id])) continue;
      if (Math.hypot(t.x - me.x, t.y - me.y) > 500) continue;
      for (const keep of [0, 1]) {
        const xs = new Float32Array(K), ys = new Float32Array(K);
        const vx = keep ? t.vx || 0 : 0, vy = keep ? t.vy || 0 : 0, n = Math.min(K, keep ? 40 : K);
        for (let k = 0; k < K; k++) { const kk = Math.min(k, n); xs[k] = t.x + vx * kk * dt; ys[k] = t.y + vy * kk * dt; }
        out.push({ xs, ys, w: P.sideTargets * 0.5, hit: -1 });
      }
    }
    return out.length ? out : null;
  }

  stillReason(world, me, tracks) {
    if (this.timing) return 'gap';
    if (this.hold) return 'hold';
    if (this.nudge && Math.hypot(me.x - this.nudge.x, me.y - this.nudge.y) <= 14) return 'hold';
    const R = world.cfg.tankRadius, r2 = (R + this.P.safety + 18) ** 2;
    for (const t of tracks) {
      for (let k = Math.max(1, t.lethalFrom); k <= Math.min(t.end, 30); k += 2) if ((t.xs[k] - me.x) ** 2 + (t.ys[k] - me.y) ** 2 < r2) return 'dodge';
    }
    if (this.aim && this.aim.score >= 0.3) return 'aim';
    if (this.tactics.ambush || this.P.alwaysAmbush) return 'ambush';
    return null;
  }

  stormCount(tracks, me) {
    const P = this.P, r2 = P.stormRadius * P.stormRadius;
    let n = 0;
    for (const t of tracks) {
      if (t.owner === this.id) continue;
      const end = Math.min(t.end, P.stormTicks);
      for (let k = Math.max(t.lethalFrom, 0); k <= end; k += 3) {
        if ((t.xs[k] - me.x) ** 2 + (t.ys[k] - me.y) ** 2 < r2) { n++; break; }
      }
    }
    return n;
  }

  holdSpot(world, me, opp, tracks, zone) {
    const P = this.P, nav = this.nav, res = nav.res, nx = nav.nx;
    const field = nav.field([{ x: me.x, y: me.y }], P.holdRadius + 40);
    const heat = this.heat || this.heatMap(world, me, tracks);
    const info = MazeInfo.of(world.maze), m = world.maze;
    const cand = [];
    for (let n = 0; n < heat.length; n++) {
      const d = field[n];
      if (!(d <= P.holdRadius) || !nav.pass[n]) continue;
      const x = (n % nx + 0.5) * res, y = (((n / nx) | 0) + 0.5) * res;
      if (zone && Math.hypot(x - zone.x, y - zone.y) > zone.r) continue;
      const c = m.cellOf(x, y);
      const sc = heat[n] * 40 + d * 0.3 + 25 * (1 - nav.open[n]) + (info.pocketSize[c] ? 60 : 0) + (info.degree[c] === 1 ? 60 : 0);
      cand.push([sc, n, x, y]);
    }
    if (!cand.length) return null;
    cand.sort((a, b) => a[0] - b[0]);
    let best = cand[0];
    if (opp) {
      let bs = Infinity;
      for (const c of cand.slice(0, 8)) {
        const sc = c[0] + (segmentClear(opp.x, opp.y, c[2], c[3], world.walls, 2.5) ? 30 : 0);
        if (sc < bs) { bs = sc; best = c; }
      }
    }
    const x = best[2], y = best[3];
    return { tick: world.tick, x, y, goal: { key: 'hold', field: nav.field([{ x, y }], P.holdRadius + 320), cost: (d) => Math.min(d, P.holdRadius + 320) } };
  }

  coverage(world, hyps) {
    const P = this.P, cfg = world.cfg, R = cfg.tankRadius;
    const covered = new Int32Array(hyps.length).fill(-1);
    const own = world.projectiles.filter((p) => p.owner === this.id && p.kind !== 'missile');
    if (!own.length) return covered;
    const tracks = predictThreats(world, -1, P.hypTicks, own);
    for (const t of tracks) {
      const r2 = (R + t.r - 0.5) ** 2;
      for (let h = 0; h < hyps.length; h++) {
        const H = hyps[h];
        for (let k = 1; k <= t.end; k++) {
          if (covered[h] >= 0 && k >= covered[h]) break;
          if ((t.xs[k] - H.xs[k]) ** 2 + (t.ys[k] - H.ys[k]) ** 2 < r2) { covered[h] = k; break; }
        }
      }
    }
    return covered;
  }

  weaponDanger(world, opp) {
    const fs = [];
    if (opp) { const f = this.oppWeaponDanger(world, opp); if (f) fs.push(f); }
    const blasts = this.blastSources(world);
    if (blasts.length) {
      const cfg = world.cfg, w = this.P.wBlastDanger;
      fs.push((x, y) => {
        let c = 0;
        for (const b of blasts) {
          const d = Math.hypot(x - b.x, y - b.y);
          if (d < b.r && segmentClear(b.x, b.y, x, y, world.walls, 1.5)) c += w * (1 - d / b.r);
        }
        return c;
      });
    }
    if (!fs.length) return null;
    return fs.length === 1 ? fs[0] : (x, y) => fs[0](x, y) + fs[1](x, y);
  }

  blastSources(world) {
    const cfg = world.cfg, out = [];
    for (const p of world.projectiles) if (p.kind === 'frag' && p.owner !== this.id) out.push({ x: p.x, y: p.y, r: cfg.fragShardSpeed * cfg.fragShardLife + cfg.tankRadius });
    for (const m of world.mines) if (m.trig >= 0) out.push({ x: m.x, y: m.y, r: cfg.mineShardSpeed * cfg.mineShardLife + cfg.tankRadius });
    return out;
  }

  oppWeaponDanger(world, opp) {
    const type = opp.weapon && opp.weapon.type, cfg = world.cfg, P = this.P;
    if (type === 'laser') {
      if (!this.laserLit || world.tick - this.laserLit.tick >= 6 || this.laserLit.id !== opp.id) {
        const nav = this.nav, lit = new Uint8Array(nav.nx * nav.ny);
        const rad = Math.ceil((cfg.tankRadius + 2) / nav.res);
        for (let i = 0; i < 120; i++) {
          const ang = (i / 120) * 2 * Math.PI;
          for (const sg of traceProjectile(world.walls, opp.x, opp.y, ang, 1, 1, cfg.laserRange, cfg, 16)) {
            const L = Math.hypot(sg[2] - sg[0], sg[3] - sg[1]), n = Math.ceil(L / nav.res);
            for (let j = 0; j <= n; j++) {
              const k = nav.node(sg[0] + (sg[2] - sg[0]) * j / n, sg[1] + (sg[3] - sg[1]) * j / n);
              const ci = k % nav.nx, cj = (k / nav.nx) | 0;
              for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
                const a = ci + di, b = cj + dj;
                if (a >= 0 && b >= 0 && a < nav.nx && b < nav.ny) lit[b * nav.nx + a] = 1;
              }
            }
          }
        }
        this.laserLit = { tick: world.tick, id: opp.id, lit };
      }
      const lit = this.laserLit.lit, nav = this.nav;
      return (x, y) => (lit[nav.node(x, y)] ? P.wLaserDanger : 0);
    }
    if (type === 'shotgun' || type === 'gatling') {
      const range = type === 'shotgun' ? 150 : 240;
      return (x, y) => {
        const d = Math.hypot(x - opp.x, y - opp.y);
        return d < range && segmentClear(opp.x, opp.y, x, y, world.walls, 1.5) ? P.wLaserDanger * (1 - d / range) : 0;
      };
    }
    return null;
  }

  // Can the target dodge a shell fired from (x, y) at angle ang? Tries constant controls and one switch,
  // against the new shell and the shells already flying near it (its own excluded).
  // Theory of mind: think like the shooter. Could an enemy fire a shot right now (at an angle its barrel can
  // reach quickly) that leaves the spot (x, y) with no escape at all? Deaths almost always start this way: the
  // bot is already doomed when the killing shell leaves the barrel. Returns the first such shot, or null.
  killBox(world, me, x, y, max = 1) {
    const found = [];
    const cfg = world.cfg, P = this.P, spec = weaponSpec(cfg, null);
    const fake = { x, y, a: me.a, sp: me.sp || 0, id: me.id }, reach = (P.kbTurn || 0.35) * cfg.tankTurnRate;
    const R2 = (P.kbRange || 320) ** 2, nA = P.kbAngles || 16;
    for (const t of world.tanks) {
      if (!t.alive || t.id === me.id || world.teams && world.teams[t.id] === world.teams[me.id]) continue;
      if ((t.x - x) ** 2 + (t.y - y) ** 2 > R2 || t.weapon || world.ammo(t) <= 0 || t.frozenT > 0 || t.rcId >= 0) continue;
      const base = Math.atan2(y - t.y, x - t.x), angs = [base, base - 0.1, base + 0.1, base - 0.22, base + 0.22];
      for (let i = 0; i < nA; i++) angs.push(t.a - reach + (2 * reach * (i + 0.5)) / nA);
      for (const a of angs) {
        if (Math.abs(angleWrap(a - t.a)) > reach + 0.3) continue;
        if (this.escapes(world, fake, t.x, t.y, a, spec, 1, true) === 0) { found.push({ by: t.id, x: t.x, y: t.y, ang: a }); if (found.length >= max) return max === 1 ? found[0] : found; break; }
      }
    }
    return max === 1 ? null : found;
  }

  // A phantom: the enemy's trap shot as if fired kbDelay ticks after it was spotted. The planner pays a big
  // (not fatal) price for touching it, so it moves where that shot could still be dodged, before it exists.
  phantomTrack(world, ph) {
    const cfg = world.cfg, dt = cfg.dt, P = this.P, K = this.planner.HL + 1;
    const d = Math.max(1, ph.t0 + P.kbDelay - world.tick);
    if (!ph.segs) ph.segs = traceProjectile(world.walls, ph.x, ph.y, ph.ang, cfg.bulletSpeed, cfg.bulletRadius, Math.min(cfg.bulletLife, K * dt), cfg);
    const xs = new Float32Array(K + 1), ys = new Float32Array(K + 1), segs = ph.segs;
    let si = 0, end = d;
    xs.fill(ph.x, 0, d + 1); ys.fill(ph.y, 0, d + 1);
    for (let k = d + 1; k <= K; k++) {
      const t = (k - d) * dt;
      while (si < segs.length - 1 && segs[si][5] < t) si++;
      const sg = segs[si];
      if (!sg || t > sg[5] + 1e-9) break;
      const u = sg[5] > sg[4] ? (t - sg[4]) / (sg[5] - sg[4]) : 1;
      xs[k] = sg[0] + (sg[2] - sg[0]) * u; ys[k] = sg[1] + (sg[3] - sg[1]) * u; end = k;
    }
    return { xs, ys, end, lethalFrom: d + 1, r: cfg.bulletRadius, grow: 0, owner: ph.by, kind: 'phantom', id: -1, soft: P.phantomCost };
  }

  canEscape(world, opp, x, y, ang, spec) { return this.escapes(world, opp, x, y, ang, spec, 1) > 0; }

  // How many of the target's 81 control sequences get away (counting stops at `stopAt`).
  escapes(world, opp, x, y, ang, spec, stopAt = 81, prefilter = false) {
    const cfg = world.cfg, dt = cfg.dt, K = this.P.escapeK || 60, R = cfg.tankRadius;
    const segs = traceProjectile(world.walls, x, y, ang, spec.speed, spec.r, Math.min(spec.life, K * dt + 0.1), cfg);
    const sx = this.escX || (this.escX = new Float32Array(121)), sy = this.escY || (this.escY = new Float32Array(121));
    let si = 0, last = 0;
    for (let k = 1; k <= K; k++) {
      const t = k * dt;
      while (si < segs.length - 1 && segs[si][5] < t) si++;
      const sg = segs[si];
      if (!sg || t > sg[5] + 1e-9) break;
      const u = sg[5] > sg[4] ? (t - sg[4]) / (sg[5] - sg[4]) : 1;
      sx[k] = sg[0] + (sg[2] - sg[0]) * u; sy[k] = sg[1] + (sg[3] - sg[1]) * u; last = k;
    }
    if (prefilter) {
      // This shot alone can only trap a tank it can reach: skip shells that never come within driving range.
      const v = Math.max(cfg.tankSpeed, cfg.tankReverseSpeed) * dt;
      let near = false;
      for (let k = 1; k <= last && !near; k++) { const lim = R + spec.r + v * k + 4; if ((sx[k] - opp.x) ** 2 + (sy[k] - opp.y) ** 2 < lim * lim) near = true; }
      if (!near) return stopAt;
    }
    const hit2 = (R + spec.r) ** 2, box = 170;
    const others = (this.allTracks || []).filter((t) => t.owner !== opp.id && t.end > 0 && Math.abs(t.xs[Math.min(t.end, 20)] - opp.x) < box && Math.abs(t.ys[Math.min(t.end, 20)] - opp.y) < box);
    const walls = world.walls.filter((w) => w.x1 > opp.x - box && w.x0 < opp.x + box && w.y1 > opp.y - box && w.y0 < opp.y + box);
    const pl = this.planner, n = CONTROLS.length, SW = 12;
    let found = 0;
    for (let c1 = 0; c1 < n; c1++) for (let c2 = -1; c2 < n; c2++) {
      if (c2 === c1) continue;
      const s = { x: opp.x, y: opp.y, a: opp.a, v: opp.sp || 0 };
      let ok = true;
      for (let k = 1; k <= K && ok; k++) {
        pl.step(s, CONTROLS[c2 < 0 || k <= SW ? c1 : c2], walls);
        if (k <= last && (s.x - sx[k]) ** 2 + (s.y - sy[k]) ** 2 < hit2) ok = false;
        for (let i = 0; i < others.length && ok; i++) {
          const t = others[i];
          if (k < t.lethalFrom || k > t.end) continue;
          if ((s.x - t.xs[k]) ** 2 + (s.y - t.ys[k]) ** 2 < (R + t.r) ** 2) ok = false;
        }
      }
      if (ok && ++found >= stopAt) return found;
    }
    return found;
  }

  // Is enemy t locked in a duel: its barrel lined up on another tank it can see? Its shots are meant for them.
  dueling(world, t) {
    for (const o of world.tanks) {
      if (!o.alive || o.id === t.id || o.id === this.id) continue;
      const dx = o.x - t.x, dy = o.y - t.y, d = Math.hypot(dx, dy);
      if (d > 420 || d < 30) continue;
      if (Math.abs(angleWrap(Math.atan2(dy, dx) - t.a)) > 0.35) continue;
      if (segmentClear(t.x, t.y, o.x, o.y, world.walls, 1)) return true;
    }
    return false;
  }

  pocketCost(world) {
    const info = MazeInfo.of(world.maze), m = world.maze, w = this.P.wPocket;
    if (this.tactics.mode === 'powerup' || this.tactics.mode === 'hill' || !w) return null;
    const wd = this.P.wDeadEnd || 0;
    return (x, y) => { const c = m.cellOf(x, y); return w * info.trapValue(c) + (wd && info.degree[c] === 1 ? wd : 0); };
  }

  pickOpponent(world, me) {
    if (this.P.kbTarget && this.phantoms && this.phantoms.length) {
      const t = world.tanks[this.phantoms[0].by];
      if (t && t.alive) return t;
    }
    if (this.P.revenge && this.caughtBy !== undefined && world.time - this.caughtT < this.P.revenge) {
      const t = world.tanks[this.caughtBy];
      if (t && t.alive) return t;
    }
    const m = world.maze, D = m.cellDist(), mc = m.cellOf(me.x, me.y);
    let best = null, bd = Infinity;
    for (const t of world.tanks) {
      if (!t.alive || t.id === me.id) continue;
      if (world.teams && world.teams[t.id] === world.teams[me.id]) continue;
      let d = D[mc][m.cellOf(t.x, t.y)] * 1000 + Math.hypot(t.x - me.x, t.y - me.y);
      if (world.hill && Math.hypot(t.x - world.hill.x, t.y - world.hill.y) < world.hill.r + m.cell) d -= 1500;
      if (this.P.target === 'leader') d -= 2500 * (t.stats ? t.stats.kills : 0);
      if (this.P.target === 'weak') {
        const low = world.ammo(t) <= Math.ceil(world.cfg.maxBullets * 0.3);
        let busy = false;
        for (const o of world.tanks) if (o.alive && o.id !== t.id && o.id !== me.id && Math.hypot(o.x - t.x, o.y - t.y) < 160) busy = true;
        d *= (low ? 0.45 : 1) * (busy ? 0.55 : 1);
      }
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  searchAim(world, me, opp, spec, ctx) {
    const P = this.P, cfg = world.cfg, dt = cfg.dt;
    if (spec.type === 'homing' || spec.type === 'rc' || spec.type === 'mine') return null;
    const step = cfg.tankTurnRate * dt;
    const half = Math.ceil(Math.PI / step);
    const coarse = spec.type === 'shotgun' ? 4 : 3;
    const done = new Map();
    const evalN = (n) => {
      if (n < -half || n > half || done.has(n)) return;
      const ang = me.a + n * step;
      ctx.extraDelay = Math.abs(n);
      const r = evaluateWeapon(ctx, me.x, me.y, ang, spec, opp);
      const rot = Math.abs(n) * dt;
      let score = scoreShot({ ...r, tHit: r.tHit + rot }) - P.rotPenalty * rot * 0.1;
      if (!r.veto) score += P.wPress * (r.press || 0) - P.wClutter * (r.clutter || 0);
      if (P.trickBonus && r.bounces && r.p >= 0.2) score *= 1 + P.trickBonus * Math.min(3, r.bounces);
      done.set(n, { ang, n, score, p: r.p });
    };
    for (let n = -half; n <= half; n += coarse) evalN(n);
    for (let n = -2; n <= 2; n++) evalN(n);
    const prev = this.aim && this.aim.ang !== undefined && world.tick - (this.aimTick || 0) < 20 ? Math.round(angleWrap(this.aim.ang - me.a) / step) : null;
    if (prev !== null) for (let d = -2; d <= 2; d++) evalN(prev + d);
    const top = [...done.values()].sort((a, b) => b.score - a.score).slice(0, 3);
    for (const t of top) for (let d = 1 - coarse; d < coarse; d++) evalN(t.n + d);
    ctx.extraDelay = 0;
    if (P.trapAim && (spec.type === 'bullet' || spec.type === 'double') && opp.shieldT <= 0) {
      const cand = [...done.values()].filter((v) => v.p >= 0.25 && Math.abs(v.n) <= 12).sort((a, b) => b.score - a.score).slice(0, P.trapAim);
      for (const v of cand) { const e = this.escapes(world, opp, me.x, me.y, v.ang, spec, 20); v.esc = e; v.score += 0.6 * (1 - e / 20); }
    }
    const spread = this.spreadOn(world) ? (this.shotLog || []).filter((q) => world.time - q.t < 0.7) : null;
    let best = null, be = -Infinity;
    for (const v of done.values()) {
      if (spread && spread.some((q) => Math.abs(angleWrap(q.a - v.ang)) < 0.1)) v.score -= 0.3;
      const e = v.score + (prev !== null && Math.abs(v.n - prev) <= 2 && v.score > 0 ? 0.08 + 0.15 * v.score : 0);
      if (e > be) { be = e; best = v; }
    }
    this.aimTick = world.tick;
    return best;
  }

  preAim(world, me, opp) {
    const hc = this.P.anticipate && this.hypCache && this.hypCache.id === opp.id ? this.hypCache.hyps : null;
    if (hc) {
      const k = this.P.anticipate;
      let x = 0, y = 0, w = 0;
      for (const h of hc) if (h.xs.length > k) { x += h.w * h.xs[k]; y += h.w * h.ys[k]; w += h.w; }
      if (w > 0 && segmentClear(me.x, me.y, x / w, y / w, world.walls, 2.5)) return Math.atan2(y / w - me.y, x / w - me.x);
    }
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
    if (me.weapon !== this.wSeen) { this.wSeen = me.weapon; this.wSince = world.time; }
    const held = me.weapon ? world.time - this.wSince : 0;
    const urgency = Math.max(0.35, Math.min(1, 1 - (held - P.weaponPatience) / 8));
    this.weaponHeld = held;
    if (spec.type === 'shield') {
      if (plan.coll >= 0 && plan.coll <= P.shieldTrigger) return true;
      if (plan.cost >= P.refineAbove) for (const t of this.lastTracks) for (let k = 1; k <= Math.min(20, t.end); k++) {
        if (Math.hypot(t.xs[k] - this.planner.cx[k], t.ys[k] - this.planner.cy[k]) < cfg.tankRadius + t.r + 6) return true;
      }
      return false;
    }
    const x = path.xs[1], y = path.ys[1], a = path.as[1];
    const reachWall = cfg.tankRadius + 4 + 3 * cfg.bulletSpeed * cfg.dt;
    if (!segmentClear(x, y, x + Math.cos(a) * reachWall, y + Math.sin(a) * reachWall, world.walls, cfg.bulletRadius + 0.5)) return false;
    const self = { xs: path.xs, ys: path.ys, n: path.n };
    const fctx = { ...ctx, self };
    if (spec.type === 'homing') return this.homingOk(world, me, opp, spec, fctx, x, y, a);
    if (spec.type === 'rc') return this.rcOk(world, me, opp);
    if (spec.type === 'mine') return this.mineOk(world, me, opp);
    if (spec.type === 'frag' && me.weapon.bomb >= 0) return this.detonateOk(world, me, opp);
    if (spec.type === 'deathray') {
      const r = evaluateWeapon(fctx, x, y, a, spec, opp);
      return r.p >= P.deathrayThr && opp.shieldT * 60 < spec.delay && this.safeWhileFrozen(world, x, y, spec.delay + 12);
    }
    const r = evaluateWeapon(fctx, x, y, a + (this.err || 0), spec, opp);
    if (r.veto) return false;
    if (this.spreadOn(world) && r.p < 0.5 && (this.shotLog || []).some((q) => world.time - q.t < 0.5 && Math.abs(angleWrap(q.a - a)) < 0.07)) return false;
    const ownNear = this.ownNear(me);
    const ownCap = cfg.tankSpeed < 70 ? Math.min(P.maxOwnNear, 2) : P.maxOwnNear;
    if (ownNear >= ownCap && r.p < 0.6) return false;
    if ((r.clutter || 0) > P.maxClutter && r.p < 0.5) return false;
    this.shotEval = { p: r.p, t: r.tHit, press: false };
    // Escape check: bots dodge almost every shell they see, so the shots that kill are the ones the
    // target cannot get away from (this shell plus everything already flying).
    if ((spec.type === 'bullet' || spec.type === 'double') && (P.trapFire || P.sureShot) && r.p >= 0.25 && opp.shieldT <= 0) {
      const esc = this.escapes(world, opp, x, y, a + (this.err || 0), spec, P.sureShot ? P.sureShot + 1 : 1);
      this.shotEval.trap = esc === 0; this.shotEval.esc = esc;
      if (esc === 0) return true;
      if (P.sureShot) return esc <= P.sureShot;
    } else if (P.sureShot && spec.type === 'bullet') return false;
    if (spec.type === 'bullet' && r.p < (P.fireThr[2]) && this.pressureShot(world, me, opp, r, ammo, ownNear)) { this.shotEval.press = true; return true; }
    if (opp.shieldT > r.tHit) return false;
    let thr;
    if (spec.type === 'laser') return r.p >= (urgency < 1 ? 0.55 : 0.75) && this.safeWhileFrozen(world, x, y, Math.ceil((cfg.laserFreeze + (cfg.laserCharge || 0)) / cfg.dt) + 12);
    if (spec.type === 'shotgun') thr = P.shotgunThr;
    else if (spec.type === 'double') thr = P.doubleThr;
    else if (spec.type === 'gatling') thr = P.gatlingThr;
    else if (spec.type === 'frag') thr = P.fragThr;
    else {
      const max = world.cfg.maxBullets, f = ammo / max;
      thr = f >= 0.8 || ammo >= max - 1 && max <= 5 ? P.fireThr[0] : f >= 0.4 ? P.fireThr[1] : P.fireThr[2];
    }
    thr *= 1 - 0.35 * this.tactics.pressure;
    if (Math.hypot(opp.x - me.x, opp.y - me.y) < 220 && segmentClear(me.x, me.y, opp.x, opp.y, world.walls, 2)) thr *= 0.8;
    if (P.strike) thr *= this.strikeWindow(world, me, opp) ? 0.6 : 1.25;
    if (P.revenge && opp.id === this.caughtBy && world.time - this.caughtT < P.revenge) thr *= P.revengeThr || 0.6;
    // Strike first: this enemy has a trap shot on us right now, so deny it the shot.
    if (P.kbStrike && this.phantoms && this.phantoms.some((ph) => ph.by === opp.id)) thr *= P.kbStrike;
    if (spec.type !== 'bullet') thr *= urgency;
    thr = Math.min(0.95, thr * (P.fireMul || 1) * (P.chaosFire ? 1 : P.fireBase ?? 1));
    return scoreShot(r) >= thr * 0.5 && r.p >= thr;
  }

  spreadOn(world) { return this.P.chaosFire || world.cfg.fireCooldown <= 0.06 && world.cfg.maxBullets >= 20; }

  strikeWindow(world, me, opp) {
    if (world.ammo(opp) <= 1 || opp.frozenT > 0 || opp.rcId >= 0) return true;
    if (Math.cos(opp.a - Math.atan2(me.y - opp.y, me.x - opp.x)) < -0.3) return true;
    return world.tanks.some((t) => t.alive && t.id !== opp.id && t.id !== me.id && Math.hypot(t.x - opp.x, t.y - opp.y) < 170);
  }

  ownNear(me) {
    let n = 0;
    const r2 = 70 * 70;
    for (const t of this.lastTracks || []) {
      if (t.owner !== this.id) continue;
      const end = Math.min(t.end, 90);
      for (let k = Math.max(1, t.lethalFrom); k <= end; k += 3) if ((t.xs[k] - me.x) ** 2 + (t.ys[k] - me.y) ** 2 < r2) { n++; break; }
    }
    return n;
  }

  pressureShot(world, me, opp, r, ammo, ownNear) {
    const P = this.P;
    if (r.veto || P.noPress) return false;
    if (P.chaosFire) return (r.press || 0) >= P.pressMin && (r.risk || 0) === 0 && ammo >= 2;
    if (!P.pressShots || ownNear > 0) return false;
    if (this.tactics.pressure < 0.5 && world.tanks.filter((t) => t.alive).length <= 2) return false;
    if (ammo / world.cfg.maxBullets < P.pressAmmo) return false;
    if (Math.hypot(opp.x - me.x, opp.y - me.y) < P.pressMinDist) return false;
    return (r.press || 0) >= P.pressMin && (r.clutter || 0) < 0.15 && r.risk === 0;
  }

  safeWhileFrozen(world, x, y, n = Math.ceil(world.cfg.laserFreeze / world.cfg.dt) + 12) {
    for (let k = 1; k <= Math.min(n, this.planner.H2); k++) if (this.planner.tickCost(x, y, k, this.lastTracks) < 0) return false;
    return true;
  }

  rcOk(world, me, opp) {
    const m = world.maze, D = m.cellDist(), dc = D[m.cellOf(me.x, me.y)][m.cellOf(opp.x, opp.y)];
    if (dc < 2 || dc > this.P.rcMaxCells + ((this.weaponHeld || 0) > this.P.weaponPatience ? 4 : 0)) return false;
    if (!this.safeWhileFrozen(world, me.x, me.y, 90)) return false;
    if (segmentClear(me.x, me.y, opp.x, opp.y, world.walls, 2.5)) return false;
    const nose = 20, nx = me.x + Math.cos(me.a) * nose, ny = me.y + Math.sin(me.a) * nose;
    return segmentClear(me.x, me.y, nx, ny, world.walls, world.cfg.rcRadius);
  }

  steerRc(world, me) {
    const p = world.projectiles.find((q) => q.id === me.rcId);
    if (!p) return IDLE;
    const opp = this.pickOpponent(world, me);
    if (!opp) return IDLE;
    const m = world.maze, lead = 0.25;
    let gx = opp.x + opp.vx * lead, gy = opp.y + opp.vy * lead;
    if (!segmentClear(p.x, p.y, gx, gy, world.walls, p.r + 1)) {
      const path = m.path(m.cellOf(p.x, p.y), m.cellOf(opp.x, opp.y));
      for (let i = path.length - 1; i >= 1; i--) {
        const c = m.center(path[i]);
        if (segmentClear(p.x, p.y, c.x, c.y, world.walls, p.r + 2) || i === 1) { gx = c.x; gy = c.y; break; }
      }
    }
    const cur = Math.atan2(p.vy, p.vx);
    let want = Math.atan2(gy - p.y, gx - p.x);
    const toMe = Math.atan2(me.y - p.y, me.x - p.x), dMe = Math.hypot(me.x - p.x, me.y - p.y);
    if (dMe < 90 && Math.abs(angleWrap(cur - toMe)) < 0.6) want = toMe + Math.sign(angleWrap(cur - toMe) || 1) * 1.2;
    return { drive: 0, turn: turnToward(cur, want, 0.03), fire: false };
  }

  mineOk(world, me, opp) {
    const m = world.maze, D = m.cellDist(), cfg = world.cfg;
    const mc = m.cellOf(me.x, me.y), oc = m.cellOf(opp.x, opp.y), dc = D[mc][oc];
    if (dc < 2) return false;
    const info = MazeInfo.of(m);
    for (const k of world.mines) if (k.owner === this.id && D[mc][m.cellOf(k.x, k.y)] < this.P.mineSpacing) return false;
    const mx = me.x - Math.cos(me.a) * (cfg.tankRadius + cfg.mineRadius + 2), my = me.y - Math.sin(me.a) * (cfg.tankRadius + cfg.mineRadius + 2);
    // Only drop it while driving forward at speed and where no wall nudges it back into the tank;
    // otherwise the tank sits on its own mine while it arms.
    if ((me.sp || 0) < 0.6 * cfg.tankSpeed || me.lastDrive !== 1) return false;
    const probe = { x: mx, y: my };
    resolveCircleWalls(probe, cfg.mineRadius + 2, world.walls);
    if (Math.hypot(probe.x - mx, probe.y - my) > 0.5) return false;
    const cell = m.cellOf(mx, my);
    const corridor = info.degree[cell] <= 2;
    const onRoute = D[oc][cell] < dc && D[oc][cell] + D[cell][mc] <= dc + 1;
    const approach = (this.opp.profile.get(opp.id)?.approach ?? 0) > 0.2;
    const late = (this.weaponHeld || 0) > this.P.weaponPatience + 3;
    return corridor && (onRoute && approach || info.pocketMouth.includes(cell) || this.tactics.pressure > 0.5 || late);
  }

  detonateOk(world, me, opp) {
    const p = world.projectiles.find((q) => q.id === me.weapon.bomb);
    if (!p || p.age < world.cfg.fragArm) return false;
    const cfg = world.cfg, reach = cfg.fragShardSpeed * cfg.fragShardLife;
    const dOpp = Math.hypot(opp.x - p.x, opp.y - p.y), dMe = Math.hypot(me.x - p.x, me.y - p.y);
    const seesOpp = dOpp < Math.min(this.P.fragBlast, reach) && segmentClear(p.x, p.y, opp.x, opp.y, world.walls, 1.5);
    const seesMe = dMe < reach + cfg.tankRadius + 10 && segmentClear(p.x, p.y, me.x, me.y, world.walls, 1.5);
    if (!seesOpp || seesMe) return false;
    if (dMe < reach + 60) {
      // Simulate the burst (twice the shards, for the random spread) and make sure none can reach me.
      const tr = [], n = Math.ceil(cfg.fragShardLife / cfg.dt) + 1, R = cfg.tankRadius + 6;
      burst(world, tr, p.x, p.y, 0, n, p.owner, cfg.fragShards * 2, cfg.fragShardSpeed, cfg.fragShardLife);
      for (const t of tr) for (let k = 1; k <= t.end; k++) if (Math.hypot(t.xs[k] - me.x, t.ys[k] - me.y) < R + k * cfg.dt * cfg.tankSpeed) return false;
    }
    return true;
  }

  // Shrapnel that can appear at any moment: an enemy frag its owner may set off once armed, and a mine
  // someone is standing on (it blows when they leave, or when the hold time runs out).
  blastTracks(world, me, tracks, ticks) {
    const cfg = world.cfg, dt = cfg.dt;
    for (const p of world.projectiles) {
      if (p.kind !== 'frag' || p.detonated || p.owner === this.id || p.owner < 0) continue;
      if (Math.hypot(p.x - me.x, p.y - me.y) > cfg.fragShardSpeed * cfg.fragShardLife + 160) continue;
      const k0 = Math.max(1, Math.ceil((cfg.fragArm - p.age) / dt));
      const ft = tracks.find((t) => t.id === p.id);
      for (const k of [k0, k0 + 12]) {
        if (k >= ticks) continue;
        const j = ft ? Math.min(k, ft.end) : 0;
        burst(world, tracks, ft ? ft.xs[j] : p.x, ft ? ft.ys[j] : p.y, k, ticks, p.owner, cfg.fragShards, cfg.fragShardSpeed, cfg.fragShardLife);
      }
    }
    for (const m of world.mines) {
      if (Math.hypot(m.x - me.x, m.y - me.y) > cfg.mineShardSpeed * cfg.mineShardLife + 120) continue;
      const reach = cfg.tankRadius + cfg.mineRadius;
      const on = m.trig >= 0 || world.tanks.some((t) => t.alive && t.id !== this.id && Math.hypot(t.x - m.x, t.y - m.y) < reach + 25);
      if (!on || world.time - m.t0 < cfg.mineArm - 0.3) continue;
      const left = m.trig >= 0 ? Math.max(1, Math.ceil((cfg.mineMaxHold - (world.time - m.trig)) / dt)) : 30;
      for (const k of [6, left]) if (k < ticks) burst(world, tracks, m.x, m.y, k, ticks, m.owner, cfg.mineShards, cfg.mineShardSpeed, cfg.mineShardLife);
    }
  }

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
