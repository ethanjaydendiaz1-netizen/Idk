// The advanced agent: world model → threat prediction, shot planning, tactics
// → motion planner → arbiter. See docs/ARCHITECTURE.md.
import { Rng } from '../../sim/rng.js';
import { segmentClear, angleWrap } from '../../sim/geometry.js';
import { IDLE, traceProjectile, turnToward } from '../common.js';
import { NavGrid } from './navgrid.js';
import { predictThreats, filterNear } from './threats.js';
import { OpponentModel, CONTROLS } from './opponent.js';
import { weaponSpec, evaluateWeapon, evaluateRay, scoreShot } from './shots.js';
import { Planner, C_COLL } from './planner.js';
import { Tactics } from './tactics.js';
import { MazeInfo } from './mazeinfo.js';
import { GapPlanner } from './gaps.js';

export const DEFAULT_PARAMS = Object.freeze({
  // planner
  horizon: 60, tail: 30, k1: [3, 8, 16, 28, 45], k1Calm: [3, 12, 30],
  comfort: 10, wClear: 0.6, safety: 0.5, wTail: 3000, wMove: 0.15, wSwitch: 3,
  wOpen: 15, emergencySamples: 250, wEscape: 700, escapeTop: 6,
  refineAbove: 2000, beam: 8, k2: [6, 14, 26],
  // tactics
  tacticsEvery: 12, standoff: 130, retreatDist: 260, hysteresis: 1.2, powerupGain: 1.6,
  pressureDelay: 4, pressureRamp: 20, trapMaxPocket: 4, wPocket: 40, wAmbushAim: 30,
  wGoal: 1.0, wExposureAttack: 20, wExposureRetreat: 70, wExposurePowerup: 35,
  // aiming / firing
  aimEvery: 3, aimMaxT: 3.0, hypTicks: 180, wAim: 60, wPreAim: 10,
  minAimScore: 0.12, rotPenalty: 0.25,
  fireThr: [0.22, 0.32, 0.5], doubleThr: 0.25, shotgunThr: 0.5,
  shieldTrigger: 15, homingMaxCells: 2, wLaserDanger: 250,
  gatlingThr: 0.2, fragThr: 0.35, fragBlast: 75, deathrayThr: 0.55,
  rcMaxCells: 6, mineSpacing: 2, wBlastDanger: 400,
  // storm hold: when many projectiles will sweep our area, stop advancing and
  // wait in the quietest reachable spot until a gap opens
  reactTicks: 0, maxTracks: 64, calmSkip: true, escapeTicks: 15, squeeze: true, deepBeam: 40, deepSeg: 5, longTicks: 150, longBeam: 10, longSeg: 10,
  wSpace: 60, spaceDist: 115, zoneMargin: 30, wZone: 4,
  // gap timing (space-time search) in storms
  gapTiming: true, gapCount: 6, gapEvery: 6, wSched: 2.5, replanEvery: 2, clearTicks: 15, wBump: 40, weaponPatience: 4, maxIdle: 45,
  // foresight heat map: shells predicted foresee ticks ahead
  // shell management
  wPress: 0.04, wClutter: 0.15, maxOwnNear: 3, maxClutter: 0.6,
  pressShots: true, pressAmmo: 0.6, pressMinDist: 200, pressMin: 0.6,
  foresee: 150, wHeat: 18, heatEvery: 3, heatRadius: 340, heatStep: 3, heatTau: 45,
  stormHold: true, stormCount: 5, stormPerShell: 0.8, stormRadius: 160, stormTicks: 90, holdRadius: 150, holdEvery: 10, holdMax: 180, holdCooldown: 120,
});

// Optional "flex" style: lets bullets pass much closer and moves less, for
// show-off dodges. Off by default (it is measurably riskier; see REPORT.md).
export const STYLES = {
  flex: { comfort: 3, wClear: 0.25, safety: 0.5, wMove: 0.45 },
  // All-out attack: always hunting, holds a close firing range, fires on
  // thin chances, takes tight gaps and pushes through storms. Collisions stay
  // hard constraints in the planner, so it still dodges every shell it can:
  // it only stops pushing when no way through exists.
  attack: {
    attackBias: 2, retreatBias: -3, ambushBias: -3, powerupGain: 0.8, spaceDist: 85,
    // keeps a firing range (not ramming): close enough to pressure, far
    // enough to have time to dodge the return fire and to bank shots
    armedAttack: 0.6, wDeadEnd: 0, wHeat: 8, pressMinDist: 160, pressAmmo: 0.5,
    standoff: 115, minStandoff: 90, tooCloseCost: 2, wGoal: 2, wExposureAttack: 4, wPocket: 0, wMove: 0.05,
    pressureDelay: 0, pressureRamp: 1,
    fireThr: [0.15, 0.22, 0.35], doubleThr: 0.15, shotgunThr: 0.35, gatlingThr: 0.12, fragThr: 0.25, deathrayThr: 0.45, minAimScore: 0.08,
    comfort: 4, wClear: 0.3, stormHold: false,
  },
  // Sniper: long sight lines, long bank shots (4 s of prediction), and only
  // high-quality shots; backs off when someone gets close.
  sniper: {
    standoff: 260, minStandoff: 200, tooCloseCost: 2, attackBias: 0.3, retreatBias: 0.2,
    wExposureAttack: 30, fireThr: [0.45, 0.55, 0.7], minAimScore: 0.2, aimMaxT: 4, hypTicks: 240, wAim: 90, pressureDelay: 14,
  },
  // Trapper: hunts tanks into dead ends and covers the exit with spread
  // shots (joint coverage); lays booby traps more readily.
  trapper: {
    trapBias: 1.2, trapMaxPocket: 7, attackBias: 0.2, standoff: 120, minStandoff: 80,
    mineSpacing: 1, fireThr: [0.25, 0.35, 0.5],
  },
  // Ambusher: holds an unexposed spot pre-aimed where the enemy will appear,
  // and waits for it, whatever the enemy does.
  ambusher: {
    alwaysAmbush: true, ambushBias: 1.2, wAmbushAim: 60, attackBias: -0.4, pressureDelay: 20,
    fireThr: [0.3, 0.4, 0.55], wExposureRetreat: 120,
  },
  // Collector: power-ups first (and races for them), fights with the weapons.
  // Power ranking (strongest/safest first): laser, shield, death ray,
  // double, gatling, shotgun, frag, homing, mine, RC (locks the tank in
  // place). The shield rises in value while the opponent is armed; boxes on
  // exposed routes or inside dead ends are skipped; armed, it goes to work.
  collector: {
    powerupGain: 4, wExposurePowerup: 15, attackBias: -0.2, armedAttack: 1.2,
    powerupValues: { laser: 1.0, shield: 0.95, deathray: 0.9, double: 0.8, gatling: 0.75, shotgun: 0.7, frag: 0.55, homing: 0.45, mine: 0.4, rc: 0.35 },
    shieldUrgency: 1.4, boxCaution: 0.85, boxPocketMul: 0.45,
    gatlingThr: 0.15, doubleThr: 0.15, shotgunThr: 0.3,
  },
  // Trickster: prefers multi-bounce bank shots and close, flashy dodges —
  // made for highlight reels; still never takes a hit it can avoid.
  trickster: {
    trickBonus: 0.35, comfort: 4, wClear: 0.3, safety: 0.6, wMove: 0.4,
    fireThr: [0.25, 0.35, 0.5], aimMaxT: 4, hypTicks: 240,
  },
  // Hunter: always goes after the tank with the most kills, presses hard.
  hunter: {
    target: 'leader', attackBias: 0.6, retreatBias: -0.5, standoff: 140, minStandoff: 100, tooCloseCost: 1.5,
    pressureDelay: 3, pressureRamp: 10, fireThr: [0.22, 0.32, 0.5], wHeat: 12,
  },
  // Vulture: lets others fight, then preys on the tank that is low on
  // shells or busy with someone else.
  vulture: {
    target: 'weak', attackBias: 0.2, ambushBias: 0.3, standoff: 170, wExposureAttack: 30,
    fireThr: [0.3, 0.4, 0.55], pressureDelay: 12,
  },
  // Ghost: never stays in anyone's line of fire, keeps moving, wins with
  // bank shots from cover.
  // Flexer: goes where the shells are and weaves through them on purpose
  // (it is drawn to the busiest lanes of the foresight map and lets shells
  // pass close), while the collision checks and the long look-ahead stay as
  // strict as everyone else's. Fights when it has a shot.
  flexer: {
    wHeat: -40, comfort: 3, wClear: 0.1, safety: 0.5, stormHold: false, wMove: 0.02, wOpen: 5, wSpace: 30, spaceDist: 70,
    noLighten: true, horizon: 60, tail: 30, k1: [3, 8, 16, 28, 45], k2: [6, 14, 26], beam: 8, maxTracks: 120, emergencySamples: 300,
    longTicks: 200, longBeam: 16, deepBeam: 100, escapeTop: 8,
    wExposureAttack: 6, attackBias: 0.4, retreatBias: -1, pressureDelay: 4,
  },
  ghost: {
    wExposureAttack: 70, wExposureRetreat: 150, trickBonus: 0.25, wMove: 0.04, comfort: 13, wClear: 0.8,
    wHeat: 30, standoff: 190, fireThr: [0.3, 0.42, 0.6], minAimScore: 0.14, pressShots: false,
  },
  // Full defence: keeps its distance and cover, never gets impatient, fires
  // only on high-probability shots, and gives every shell a wide berth.
  defense: {
    attackBias: -0.6, retreatBias: 0.7, ambushBias: 0.6,
    standoff: 230, retreatDist: 320, wExposureAttack: 60, wExposureRetreat: 110,
    pressureDelay: 1e9, fireThr: [0.3, 0.42, 0.6],
    comfort: 14, wClear: 0.9, safety: 2, wOpen: 40,
    // thinks further ahead: longer look past the plan, and a plan must leave
    // several ways out of every ricochet still in flight
    tail: 45, wEscape: 2500, escapeTop: 10, escapeTicks: 20, stormCount: 4, wHeat: 45, foresee: 180,
    // never let itself be cornered: dead ends and pockets are heavily
    // penalised everywhere, and the retreat runs to junctions it reaches first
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

  // Adaptive quality: when the host cannot keep up (many tanks, slow
  // machine), plan with fewer timings and search aim less often. Dodging
  // still re-plans every tick against every nearby projectile.
  setQuality(level) {
    if (this.P.noLighten) level = 0;
    if (level === this.quality) return;
    this.quality = level;
    if (!this.baseQ) this.baseQ = { k1: this.P.k1, aimEvery: this.P.aimEvery, beam: this.P.beam, emergencySamples: this.P.emergencySamples, hypTicks: this.P.hypTicks, maxTracks: this.P.maxTracks, escapeTop: this.P.escapeTop, heatEvery: this.P.heatEvery, longBeam: this.P.longBeam, deepBeam: this.P.deepBeam, replanEvery: this.P.replanEvery };
    const b = this.baseQ;
    const q = level >= 1 ? { k1: b.k1.filter((_, i) => i % 2 === 0 || i === b.k1.length - 1), aimEvery: b.aimEvery + 3 * level, beam: Math.max(2, b.beam - 2), emergencySamples: Math.round(b.emergencySamples / 2), hypTicks: Math.min(b.hypTicks, 120), maxTracks: Math.min(b.maxTracks, 44), longBeam: Math.max(6, Math.round(b.longBeam * 0.7)), deepBeam: Math.round(b.deepBeam / 2), replanEvery: Math.max(b.replanEvery, 3) } : b;
    if (level >= 2) Object.assign(q, { k1: [b.k1[0], b.k1[Math.floor(b.k1.length / 2)], b.k1[b.k1.length - 1]], hypTicks: Math.min(b.hypTicks, 90), maxTracks: Math.min(b.maxTracks, 32), escapeTop: Math.min(b.escapeTop, 3), heatEvery: b.heatEvery * 2, longBeam: Math.min(b.longBeam, 6), deepBeam: Math.min(b.deepBeam, 20), replanEvery: Math.max(b.replanEvery, 4) });
    // level 3: the device cannot keep up even so; keep the game at full
    // speed and think less often (dodging is still checked every tick)
    if (level >= 3) Object.assign(q, { k1: [b.k1[0], b.k1[b.k1.length - 1]], aimEvery: b.aimEvery + 9, hypTicks: Math.min(b.hypTicks, 60), maxTracks: Math.min(b.maxTracks, 24), longBeam: 4, deepBeam: 12, replanEvery: Math.max(b.replanEvery, 6), emergencySamples: 40, heatEvery: b.heatEvery * 3 });
    Object.assign(this.P, q);
    if (this.planner) this.planner.K1 = this.P.k1;
  }

  // Fog of war: the agent only perceives tanks in its line of sight (or very
  // close) and shells near it. Its own shells are always known.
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

  act(world) {
    if (world.fog) world = this.fogView(world);
    const me = world.tanks[this.id];
    if (!me.alive) return IDLE;
    if (this.maze !== world.maze) this.reset(world);
    // rules can change mid-round (overtime): follow them everywhere
    if (this.planner.cfg !== world.cfg) this.planner.cfg = world.cfg;
    const cfg = world.cfg, P = this.P, dt = cfg.dt;
    if (me.rcId >= 0) return this.steerRc(world, me);

    // --- World model ---------------------------------------------------
    const opp = this.pickOpponent(world, me);
    // Nobody in sight (fog, or a big maze): search the last known position,
    // then roam between junctions instead of idling.
    if (opp) this.lastSeen = { x: opp.x, y: opp.y, t: world.time };
    else {
      const m = world.maze;
      // a search point is done once we can see it from close by (driving to
      // its exact centre made tanks circle around it)
      const sd = this.search ? Math.hypot(this.search.x - me.x, this.search.y - me.y) : 0;
      const reached = this.search && (sd < m.cell || (sd < 150 && segmentClear(me.x, me.y, this.search.x, this.search.y, world.walls, 2)));
      if (!this.search || reached || world.time - this.search.t > 5) {
        if (this.lastSeen && world.time - this.lastSeen.t < 6 && !reached) this.search = { ...this.lastSeen, t: world.time };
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
    // no one in view: an aim computed earlier is stale (holding still for a
    // shot that no longer exists was the "stands still while searching" bug)
    if (!opp) this.aim = null;
    const inferred = opp ? this.opp.infer(world, opp) : null;
    const ammo = me.weapon ? 1 : world.ammo(me);
    const oppAmmo = opp ? world.ammo(opp) : 0;
    const reach = Math.max(P.horizon + P.tail, P.longTicks || 0) * dt * cfg.tankSpeed + cfg.tankRadius + 20;
    const localWalls = world.walls.filter((w) => w.x1 > me.x - reach && w.x0 < me.x + reach && w.y1 > me.y - reach && w.y0 < me.y + reach);
    // Reaction-time handicap (difficulty levels): enemy projectiles younger than
    // reactTicks are not yet noticed. Our own shots are always known.
    const seen = P.reactTicks > 0 ? world.projectiles.filter((p) => p.owner === this.id || p.age * 60 >= P.reactTicks) : world.projectiles;
    const all = predictThreats(world, this.id, Math.max(P.horizon + P.tail, P.foresee || 0), seen);
    // Foresight: where shells will pass over the next seconds, as a heat map
    // the planner always tries to end its plans away from (drifting to safer
    // ground before any gap closes, not only dodging what is about to hit).
    if (P.wHeat && ((world.tick + 3 * this.id) % P.heatEvery === 0 || !this.heat)) this.heat = this.heatMap(world, me, all);
    let tracks = filterNear(all, me.x, me.y, reach + 40);
    // Bullet floods: plan around the shells that come closest (bounded cost).
    if (tracks.length > P.maxTracks) {
      const md = new Map();
      for (const t of tracks) { let m = Infinity; for (let k = Math.max(0, t.lethalFrom); k <= t.end; k += 3) m = Math.min(m, Math.hypot(t.xs[k] - me.x, t.ys[k] - me.y)); md.set(t, m); }
      tracks = tracks.sort((a, b) => md.get(a) - md.get(b)).slice(0, P.maxTracks);
    }
    this.lastTracks = tracks;

    // --- Tactics -------------------------------------------------------
    // "Something happened" resets the patience clock: any shot in a duel, but
    // in a free-for-all only kills (others' constant firing must not keep a
    // camper comfortable forever).
    const duel = world.tanks.length === 2;
    if (world.events.some((e) => e.type === 'kill' || (duel && e.type === 'fire')) || world.tick === 0) this.tactics.noteAction(world.time);
    if ((world.tick + this.id) % P.tacticsEvery === 0 || !this.tactics.goal) {
      const profile = opp ? { ...this.opp.dominant(opp.id), approach: this.opp.profile.get(opp.id)?.approach ?? 0 } : null;
      this.tactics.update(world, me, opp, this.nav, ammo, oppAmmo, profile);
    }

    // --- Storm hold ----------------------------------------------------
    let goal = this.tactics.goal;
    // Shrinking zone: near or past its edge, head for the middle first.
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
    // Never park for long: a tank that has not moved for maxIdle ticks
    // without a shot lined up repositions to a nearby junction for a while
    // (standing still reads as frozen, and a still tank is easy to read).
    const mvd = this.lastPos ? Math.hypot(me.x - this.lastPos.x, me.y - this.lastPos.y) : 1;
    this.lastPos = { x: me.x, y: me.y };
    this.idle = mvd < 0.2 ? (this.idle || 0) + 1 : 0;
    if (this.idle > P.maxIdle && !P.alwaysAmbush && !(this.aim && this.aim.score >= 0.3) && !this.timing) {
      this.nudge = this.reposition(world, me, opp, goal, zone ? { x: zone.x, y: zone.y, r: zoneSafe } : null);
      this.idle = 0;
    }
    if (this.nudge && world.tick < this.nudge.until && Math.hypot(me.x - this.nudge.x, me.y - this.nudge.y) > 10) goal = this.nudge.goal; else this.nudge = null;
    const box = this.nearBox(world, me, opp);
    if (box && !this.hold) goal = box;
    // A storm is judged against the arena's normal density (10-shell or
    // 30-shell magazines fill the maze), holds are capped in time and
    // followed by a cooldown, so a tank never waits forever.
    const storm = this.stormCount(tracks, me);
    const need = Math.max(P.stormCount, Math.ceil(P.stormPerShell * cfg.maxBullets));
    // Gap timing: in a storm, plan over space and time where to wait and
    // when to go so the way to the goal opens up (see gaps.js). The motion
    // planner then follows that schedule (still checking every shell).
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

    // --- Aim search ----------------------------------------------------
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
    const shotCtx = { walls: world.walls, cfg, hyps: hyps || [], hypTicks: P.hypTicks, self: selfPath, maxT: P.aimMaxT, covered, bounds: { w: world.maze.width, h: world.maze.height } };
    if (opp && spec.type !== 'shield' && ((world.tick + 2 * this.id) % P.aimEvery === 0 || !this.aim)) this.aim = this.searchAim(world, me, opp, spec, shotCtx);

    let aimHeading = null, wAim = 0;
    if (opp && this.aim && this.aim.score >= P.minAimScore) { aimHeading = this.aim.ang; wAim = P.wAim * (0.5 + this.aim.score); }
    else if (opp) { aimHeading = this.preAim(world, me, opp); wAim = this.tactics.ambush ? P.wAmbushAim : P.wPreAim; }

    // --- Motion plan ---------------------------------------------------
    const exposure = opp && oppAmmo > 0 && me.shieldT < 1 ? { x: opp.x, y: opp.y, w: this.tactics.wExposure ?? P.wExposureAttack } : null;
    const holding = this.aim && this.aim.score >= 0.3;
    // Calm (nothing incoming, no mines): re-plan every other tick only.
    const calm = !tracks.length && !world.mines.length && me.frozenT <= 0 && this.planner.last && this.planner.last.cost < C_COLL;
    this.planner.warmOk = this.planner.lastTick === world.tick - 1;
    // Re-plan only when needed: the plan from last tick is kept for up to
    // replanEvery ticks while no predicted shell comes near its path (checked
    // exactly, every tick, against every track). Any threat → full re-plan.
    const fresh = this.planner.lastTick === world.tick - 1 && this.planner.last && this.planner.last.cost < C_COLL;
    const skip = fresh && me.frozenT <= 0 && !this.hold && (
      (calm && P.calmSkip && (world.tick + this.id) % 2 === 1)
      || (P.replanEvery > 1 && (this.sinceReplan || 0) < P.replanEvery - 1 && this.pathClear(tracks)));
    this.sinceReplan = skip ? (this.sinceReplan || 0) + 1 : 0;
    const plan = skip ? this.planner.follow() : this.planner.plan({
      me, tracks, walls: localWalls, nav: this.nav, rng: this.rng,
      goal, wGoal: holding ? P.wGoal * 0.3 : P.wGoal,
      aim: aimHeading, wAim, exposure,
      wMoveScale: holding ? 3 : 1,
      frozenTicks: Math.ceil(me.frozenT / dt),
      pocket: opp && (oppAmmo > 1 || P.pocketAlways) ? this.pocketCost(world) : null,
      danger: this.weaponDanger(world, opp),
      // in a dense storm the exact dodge matters more than the long view
      schedule, wSched: P.wSched,
      heat: P.wHeat ? this.heat : null, wHeat: P.wHeat * (tracks.length > 12 ? 0.35 : 1) * (this.tactics.mode === 'hill' && P.wHeat > 0 ? 0.4 : 1),
      zone: zone ? { x: zone.x, y: zone.y, r: zoneSafe, w: P.wZone, field: this.zoneGoal.goal.field } : null,
      // keep some room from every other tank (rams, point-blank shots)
      crowd: P.wSpace && this.tactics.mode !== 'hill' ? world.tanks.filter((t) => t.alive && t.id !== this.id && Math.abs(t.x - me.x) < 300 && Math.abs(t.y - me.y) < 300) : null,
      hazards: world.mines.length ? world.mines.map((m) => ({ x: m.x, y: m.y, r: cfg.tankRadius + cfg.mineRadius + 3 })) : null,
    });
    this.planner.lastTick = world.tick;
    const ctrl = plan.tail && plan.k1 < 1 ? CONTROLS[plan.tail[0]] : CONTROLS[plan.i1];
    const out = { drive: ctrl[0], turn: ctrl[1], fire: false };

    // --- Fire decision (arbiter) ----------------------------------------
    if (opp && world.canFire(me)) out.fire = this.decideFire(world, me, opp, spec, shotCtx, plan, ammo);
    this.debug = { mode: this.hold ? 'hold' : this.timing ? 'timing' : this.tactics.mode, cost: plan.cost, coll: plan.coll, aim: this.aim, threats: tracks.length, pressure: this.tactics.pressure };
    return out;
  }

  reposition(world, me, opp, goal, zone) {
    const m = world.maze, nav = this.nav, D = m.cellDist(), mc = m.cellOf(me.x, me.y), P = this.P;
    const pocket = this.pocketCost(world), danger = this.weaponDanger(world, opp), off = m.cell * 0.28;
    let best = null, bs = Infinity;
    for (let c = 0; c < m.nCells; c++) {
      if (D[mc][c] > 2) continue;
      const p = m.center(c);
      for (const [ox, oy] of REPOS) {
        const x = p.x + ox * off, y = p.y + oy * off, n = nav.node(x, y);
        if (!nav.pass[n] || Math.hypot(x - me.x, y - me.y) < m.cell * 0.5) continue;
        if (zone && Math.hypot(x - zone.x, y - zone.y) > zone.r) continue;
        let sc = (goal ? goal.cost(nav.at(goal.field, x, y)) : 0) + Math.abs(P.wHeat) * (this.heat ? this.heat[n] : 0) + P.wOpen * (1 - nav.open[n]) + this.rng.next() * 25;
        if (pocket) sc += pocket(x, y);
        if (danger) sc += danger(x, y);
        if (opp && world.ammo(opp) > 0 && segmentClear(opp.x, opp.y, x, y, world.walls, 2.5)) sc += 0.5 * (this.tactics.wExposure ?? P.wExposureAttack);
        if (sc < bs) { bs = sc; best = { x, y }; }
      }
    }
    if (!best) return null;
    return { x: best.x, y: best.y, until: world.tick + 75, goal: { key: 'nudge', field: nav.field([best]), cost: (d) => 1.5 * d } };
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

  // Is last tick's planned path still free of every predicted hit, with
  // room to spare (nothing inside the comfort margin) for the next moments?
  pathClear(tracks) {
    const pl = this.planner, H = pl.H;
    if (!pl.cx) return false;
    for (let k = 1; k < H; k++) {
      const c = pl.tickCost(pl.cx[k + 1], pl.cy[k + 1], k, tracks);
      if (c < 0 || (k <= this.P.clearTicks && c > 0)) return false; // a hit anywhere, or a close pass soon
    }
    return true;
  }

  // Compact snapshot of what the agent is thinking, for the replay viewer:
  // its plan, the projectile paths it predicts, its aim and current tactic.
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
    return heat;
  }

  // Number of lethal projectiles that will pass near us soon.
  stormCount(tracks, me) {
    const P = this.P, r2 = P.stormRadius * P.stormRadius;
    let n = 0;
    for (const t of tracks) {
      if (t.owner === this.id) continue; // our own shells are dodged, never waited out
      const end = Math.min(t.end, P.stormTicks);
      for (let k = Math.max(t.lethalFrom, 0); k <= end; k += 3) {
        if ((t.xs[k] - me.x) ** 2 + (t.ys[k] - me.y) ** 2 < r2) { n++; break; }
      }
    }
    return n;
  }

  // The quietest reachable spot near us: a heat map of where predicted
  // projectiles will pass, plus a penalty for being in the opponent's sight.
  // The planner then waits there, dodging what still comes, and fires only
  // if a clean chance appears.
  holdSpot(world, me, opp, tracks, zone) {
    const P = this.P, nav = this.nav, res = nav.res, nx = nav.nx;
    const field = nav.field([{ x: me.x, y: me.y }], P.holdRadius + 40);
    // reuse the foresight heat map (where shells will pass, sooner = hotter)
    const heat = this.heat || this.heatMap(world, me, tracks);
    const info = MazeInfo.of(world.maze), m = world.maze;
    const cand = [];
    for (let n = 0; n < heat.length; n++) {
      const d = field[n];
      if (!(d <= P.holdRadius) || !nav.pass[n]) continue;
      const x = (n % nx + 0.5) * res, y = (((n / nx) | 0) + 0.5) * res;
      if (zone && Math.hypot(x - zone.x, y - zone.y) > zone.r) continue;
      const c = m.cellOf(x, y);
      // never wait in a dead end or a pocket: a storm there has no way out
      const sc = heat[n] * 40 + d * 0.3 + 25 * (1 - nav.open[n]) + (info.pocketSize[c] ? 60 : 0) + (info.degree[c] === 1 ? 60 : 0);
      cand.push([sc, n, x, y]);
    }
    if (!cand.length) return null;
    // line-of-sight checks only for the best few (they are the costly part)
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

  // For each opponent hypothesis, the earliest tick at which one of OUR
  // bullets already in flight hits it (-1 if none).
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

  // Danger from the opponent's special weapon at a position.
  //  laser: instant and bouncing, so we trace its beam from the opponent in
  //         every direction and avoid every spot it can light up;
  //  shotgun: short range, so close positions in its line of sight.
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

  // Places a burst of shrapnel may come from at any moment: frag bombs the
  // opponent can detonate, and mines someone is standing on.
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

  // Penalty for ending a plan inside a one-exit pocket (trap) while the
  // opponent can shoot: preserves escape routes.
  pocketCost(world) {
    const info = MazeInfo.of(world.maze), m = world.maze, w = this.P.wPocket;
    if (this.tactics.mode === 'powerup' || this.tactics.mode === 'hill' || !w) return null;
    const wd = this.P.wDeadEnd || 0;
    return (x, y) => { const c = m.cellOf(x, y); return w * info.trapValue(c) + (wd && info.degree[c] === 1 ? wd : 0); };
  }

  pickOpponent(world, me) {
    const m = world.maze, D = m.cellDist(), mc = m.cellOf(me.x, me.y);
    let best = null, bd = Infinity;
    for (const t of world.tanks) {
      if (!t.alive || t.id === me.id) continue;
      if (world.teams && world.teams[t.id] === world.teams[me.id]) continue; // teammate
      let d = D[mc][m.cellOf(t.x, t.y)] * 1000 + Math.hypot(t.x - me.x, t.y - me.y);
      // Hunter: goes after the most dangerous tank (most kills) on the map
      if (world.hill && Math.hypot(t.x - world.hill.x, t.y - world.hill.y) < world.hill.r + m.cell) d -= 1500;
      if (this.P.target === 'leader') d -= 2500 * (t.stats ? t.stats.kills : 0);
      // Vulture: preys on tanks that are low on shells or busy with someone else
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

  // Sweep every heading the tank can actually reach: turning moves the heading
  // in fixed steps (turnRate·dt), so candidates are a + n·step. Rotation time
  // to reach a candidate is |n| ticks and is added to its time-to-hit.
  searchAim(world, me, opp, spec, ctx) {
    const P = this.P, cfg = world.cfg, dt = cfg.dt;
    if (spec.type === 'homing' || spec.type === 'rc' || spec.type === 'mine') return null;
    const step = cfg.tankTurnRate * dt;
    const half = Math.ceil(Math.PI / step);
    // Coarse-to-fine: every 3rd reachable heading, then the neighbours of the
    // three best (and of the current heading, which costs no turning).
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
      // Trickster: rewards bank shots (up to 3 bounces) when they are real chances
      if (P.trickBonus && r.bounces && r.p >= 0.2) score *= 1 + P.trickBonus * Math.min(3, r.bounces);
      done.set(n, { ang, n, score, p: r.p });
    };
    for (let n = -half; n <= half; n += coarse) evalN(n);
    for (let n = -2; n <= 2; n++) evalN(n);
    const top = [...done.values()].sort((a, b) => b.score - a.score).slice(0, 3);
    for (const t of top) for (let d = 1 - coarse; d < coarse; d++) evalN(t.n + d);
    ctx.extraDelay = 0;
    let best = null;
    for (const v of done.values()) if (!best || v.score > best.score) best = v;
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
    // Use it or lose it: a power-up held without a good chance becomes worth
    // less than the normal shells it replaces, so the bar drops with time.
    if (me.weapon !== this.wSeen) { this.wSeen = me.weapon; this.wSince = world.time; }
    const held = me.weapon ? world.time - this.wSince : 0;
    const urgency = Math.max(0.35, Math.min(1, 1 - (held - P.weaponPatience) / 8));
    this.weaponHeld = held;
    if (spec.type === 'shield') {
      // Raise the shield when a hit is coming, or when a bullet is about to
      // graze us and the best plan is already strained.
      if (plan.coll >= 0 && plan.coll <= P.shieldTrigger) return true;
      if (plan.cost >= P.refineAbove) for (const t of this.lastTracks) for (let k = 1; k <= Math.min(20, t.end); k++) {
        if (Math.hypot(t.xs[k] - this.planner.cx[k], t.ys[k] - this.planner.cy[k]) < cfg.tankRadius + t.r + 6) return true;
      }
      return false;
    }
    // State after this tick's movement (the world moves tanks before firing).
    const x = path.xs[1], y = path.ys[1], a = path.as[1];
    // never fire point-blank into a wall: the shell bounces straight back
    const reachWall = cfg.tankRadius + 4 + 3 * cfg.bulletSpeed * cfg.dt;
    if (!segmentClear(x, y, x + Math.cos(a) * reachWall, y + Math.sin(a) * reachWall, world.walls, cfg.bulletRadius + 0.5)) return false;
    // self[k] = our position after k ticks; the shell fired this tick has
    // moved for k ticks by then (verified against the simulator in tests)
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
    const r = evaluateWeapon(fctx, x, y, a, spec, opp);
    if (r.veto) return false;
    // Do not flood our own area: with several of our shells already passing
    // close by, only clear chances are worth another one.
    const ownNear = this.ownNear(me);
    if (ownNear >= P.maxOwnNear && r.p < 0.6) return false;
    if ((r.clutter || 0) > P.maxClutter && r.p < 0.5) return false;
    if (spec.type === 'bullet' && r.p < (P.fireThr[2]) && this.pressureShot(world, me, opp, r, ammo, ownNear)) return true;
    if (opp.shieldT > r.tHit) return false;
    let thr;
    if (spec.type === 'laser') return r.p >= (urgency < 1 ? 0.75 : 1) && this.safeWhileFrozen(world, x, y);
    if (spec.type === 'shotgun') thr = P.shotgunThr;
    else if (spec.type === 'double') thr = P.doubleThr;
    else if (spec.type === 'gatling') thr = P.gatlingThr;
    else if (spec.type === 'frag') thr = P.fragThr;
    else {
      // thresholds follow the share of the magazine left, so the agent fits
      // any rule set (5 shells, 10, a 30-shell frenzy)
      const max = world.cfg.maxBullets, f = ammo / max;
      thr = f >= 0.8 || ammo >= max - 1 && max <= 5 ? P.fireThr[0] : f >= 0.4 ? P.fireThr[1] : P.fireThr[2];
    }
    thr *= 1 - 0.35 * this.tactics.pressure;
    if (Math.hypot(opp.x - me.x, opp.y - me.y) < 220 && segmentClear(me.x, me.y, opp.x, opp.y, world.walls, 2)) thr *= 0.8;
    if (spec.type !== 'bullet') thr *= urgency;
    return scoreShot(r) >= thr * 0.5 && r.p >= thr;
  }

  // Our own lethal shells that will pass near us in the next ~1.5 s.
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

  // Long-range pressure: with a full magazine and a far opponent, a shell
  // that will linger around its likely path (and not around us) is worth
  // firing even without a clean hit: it closes routes and forces dodges.
  pressureShot(world, me, opp, r, ammo, ownNear) {
    const P = this.P;
    if (!P.pressShots || ownNear > 0 || r.veto) return false;
    if (this.tactics.pressure < 0.5 && world.tanks.filter((t) => t.alive).length <= 2) return false; // duels: aimed shots only
    if (ammo / world.cfg.maxBullets < P.pressAmmo) return false;
    if (Math.hypot(opp.x - me.x, opp.y - me.y) < P.pressMinDist) return false;
    return (r.press || 0) >= P.pressMin && (r.clutter || 0) < 0.15 && r.risk === 0;
  }

  // Firing a laser locks the tank briefly: only fire if nothing reaches us
  // while we cannot move.
  safeWhileFrozen(world, x, y, n = Math.ceil(world.cfg.laserFreeze / world.cfg.dt) + 12) {
    for (let k = 1; k <= Math.min(n, this.planner.H2); k++) if (this.planner.tickCost(x, y, k, this.lastTracks) < 0) return false;
    return true;
  }

  // Remote-controlled missile: the tank is locked while it flies, so launch
  // only from cover (no line of sight to the opponent, nothing incoming) and
  // when the opponent is within reach through the maze.
  rcOk(world, me, opp) {
    const m = world.maze, D = m.cellDist(), dc = D[m.cellOf(me.x, me.y)][m.cellOf(opp.x, opp.y)];
    if (dc < 2 || dc > this.P.rcMaxCells + ((this.weaponHeld || 0) > this.P.weaponPatience ? 4 : 0)) return false;
    // steering locks the tank in place: only when standing still is safe
    if (!this.safeWhileFrozen(world, me.x, me.y, 90)) return false;
    if (segmentClear(me.x, me.y, opp.x, opp.y, world.walls, 2.5)) return false;
    const nose = 20, nx = me.x + Math.cos(me.a) * nose, ny = me.y + Math.sin(me.a) * nose;
    return segmentClear(me.x, me.y, nx, ny, world.walls, world.cfg.rcRadius); // not into a wall at point blank
  }

  // Steer our RC missile along the maze route to the opponent, leading its
  // motion, and never back toward ourselves.
  steerRc(world, me) {
    const p = world.projectiles.find((q) => q.id === me.rcId);
    if (!p) return IDLE;
    const opp = this.pickOpponent(world, me);
    if (!opp) return IDLE;
    const m = world.maze, lead = 0.25;
    let gx = opp.x + opp.vx * lead, gy = opp.y + opp.vy * lead;
    if (!segmentClear(p.x, p.y, gx, gy, world.walls, p.r + 1)) {
      const path = m.path(m.cellOf(p.x, p.y), m.cellOf(opp.x, opp.y));
      // furthest path cell centre in clear view of the missile
      for (let i = path.length - 1; i >= 1; i--) {
        const c = m.center(path[i]);
        if (segmentClear(p.x, p.y, c.x, c.y, world.walls, p.r + 2) || i === 1) { gx = c.x; gy = c.y; break; }
      }
    }
    const cur = Math.atan2(p.vy, p.vx);
    let want = Math.atan2(gy - p.y, gx - p.x);
    // if the straight course passes through us, bend away
    const toMe = Math.atan2(me.y - p.y, me.x - p.x), dMe = Math.hypot(me.x - p.x, me.y - p.y);
    if (dMe < 90 && Math.abs(angleWrap(cur - toMe)) < 0.6) want = toMe + Math.sign(angleWrap(cur - toMe) || 1) * 1.2;
    return { drive: 0, turn: turnToward(cur, want, 0.03), fire: false };
  }

  // Booby traps: lay one in a corridor the opponent is likely to use (on the
  // maze route between us while it is coming, or at a pocket mouth), away
  // from our own mines.
  mineOk(world, me, opp) {
    const m = world.maze, D = m.cellDist(), cfg = world.cfg;
    const mc = m.cellOf(me.x, me.y), oc = m.cellOf(opp.x, opp.y), dc = D[mc][oc];
    if (dc < 2) return false;
    const info = MazeInfo.of(m);
    for (const k of world.mines) if (k.owner === this.id && D[mc][m.cellOf(k.x, k.y)] < this.P.mineSpacing) return false;
    const mx = me.x - Math.cos(me.a) * (cfg.tankRadius + cfg.mineRadius + 2), my = me.y - Math.sin(me.a) * (cfg.tankRadius + cfg.mineRadius + 2);
    const cell = m.cellOf(mx, my);
    const corridor = info.degree[cell] <= 2;
    const onRoute = D[oc][cell] < dc && D[oc][cell] + D[cell][mc] <= dc + 1; // between it and us
    const approach = (this.opp.profile.get(opp.id)?.approach ?? 0) > 0.2;
    const late = (this.weaponHeld || 0) > this.P.weaponPatience + 3;
    return corridor && (onRoute && approach || info.pocketMouth.includes(cell) || this.tactics.pressure > 0.5 || late);
  }

  // Detonate our frag bomb when its burst covers the opponent and not us.
  detonateOk(world, me, opp) {
    const p = world.projectiles.find((q) => q.id === me.weapon.bomb);
    if (!p || p.age < world.cfg.fragArm) return false;
    const cfg = world.cfg, reach = cfg.fragShardSpeed * cfg.fragShardLife;
    const dOpp = Math.hypot(opp.x - p.x, opp.y - p.y), dMe = Math.hypot(me.x - p.x, me.y - p.y);
    const seesOpp = dOpp < Math.min(this.P.fragBlast, reach) && segmentClear(p.x, p.y, opp.x, opp.y, world.walls, 1.5);
    const seesMe = dMe < reach + cfg.tankRadius + 10 && segmentClear(p.x, p.y, me.x, me.y, world.walls, 1.5);
    return seesOpp && !seesMe;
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
