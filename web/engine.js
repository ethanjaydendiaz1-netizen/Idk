import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { RULESETS } from '../src/sim/rulesets.js';
import { hashSeed, Rng } from '../src/sim/rng.js';
import { segmentClear, advanceBouncing } from '../src/sim/geometry.js';
import { MAP_STYLES } from '../src/sim/maze.js';
import { Agent, STYLES } from '../src/bots/agent/index.js';
import { MazeInfo } from '../src/bots/agent/mazeinfo.js';

export const DIFFICULTY = {
  rookie: { label: 'Rookie', delay: 26, p: { aimNoise: 0.13, fireMul: 1.35, foresee: 90, longTicks: 90, pressureDelay: 10, doomBoost: 0, phantom: false }, light: true },
  normal: { label: 'Normal', delay: 15, p: { aimNoise: 0.07, fireMul: 1.2, foresee: 120, longTicks: 120, pressureDelay: 6, doomBoost: 0, phantom: false }, light: true },
  hard: { label: 'Hard', delay: 8, p: { aimNoise: 0.035, fireMul: 1.08, foresee: 140, doomBoost: 3 } },
  insane: { label: 'Insane', delay: 0, p: {} },
  untouchable: { label: 'Untouchable', delay: 0, p: {}, untouchable: true },
};

export const GAME = { bulletSpeed: 175, maxBullets: 14, fireCooldown: 0.01, bulletLife: 7 };

export const MODS = {
  frenzy: { maxBullets: 40, fireCooldown: 0.03 },
  fast: { bulletSpeed: 260 },
  momentum: { tankAccel: 170, tankBrake: 340 },
  turbo: { tankSpeed: 125, tankReverseSpeed: 95, tankTurnRate: 5.4 },
  tiny: { bulletRadius: 1.5 },
  slowmo: { bulletSpeed: 110, bulletRadius: 3.5, maxBullets: 14 },
  swarm: { maxBullets: 50, bulletLife: 3, bulletRadius: 2, fireCooldown: 0.03 },
  longlife: { bulletLife: 15 },
  big: { bulletRadius: 4.5 },
  rain: { powerups: true, powerupFirstSpawn: [0.5, 1], powerupInterval: [1.5, 3], powerupMaxOnMap: 5 },
  blitz: { fireCooldown: 0.01, maxBullets: 30 },
  bouncy: { bulletLife: 12, bulletSpeed: 220 },
  railgun: { bulletSpeed: 340, maxBullets: 5, bulletRadius: 2 },
  glacier: { tankSpeed: 60, tankReverseSpeed: 45, tankTurnRate: 2.6 },
};
// Modifiers that are safe to swap in the middle of a round (power-up rain needs a fresh spawn timer).
const SHIFTABLE = ['frenzy', 'fast', 'momentum', 'turbo', 'tiny', 'slowmo', 'swarm', 'longlife', 'big', 'blitz', 'bouncy', 'railgun', 'glacier'];
const SIZES = { 2: [8, 6], 3: [9, 6], 4: [10, 7], 5: [11, 7], 6: [12, 8], 7: [13, 8], 8: [14, 9] };
export const MAX_WATCH = 8;
export const MAX_TANKS = 8;
export const MAP_NAMES = { classic: 'Classic maze', labyrinth: 'Labyrinth', open: 'Open maze', rooms: 'Rooms', arena: 'Arena', mirror: 'Mirror', fortress: 'Fortress' };
export const GAME_MODES = ['classic', 'koth', 'fog', 'teams', 'zone', 'lives'];
const LIVES = 3;
const FOG = { near: 110, sight: 420, shells: 260 };
// Untouchable = Insane with the deepest look-ahead and the sharpest aim. Skill only: every
// personality keeps its own play style (Flexer still dives, Attack still charges).
const UNTOUCHABLE = {
  noLighten: true,
  hypTicks: 240, aimEvery: 2, emergencySamples: 400,
  // Flexer-grade dodge search and longer shell prediction for every personality.
  horizon: 60, tail: 30, beam: 10, maxTracks: 160, longTicks: 200, longBeam: 24, deepBeam: 160, escapeTop: 10, foresee: 180,
  replanEvery: 1, calmSkip: false,
};
// Raise search settings to at least the Untouchable level, never lower what a personality already has.
function maxSkill(params) {
  const out = { ...params };
  for (const [k, v] of Object.entries(UNTOUCHABLE)) {
    if (k === 'aimEvery' || k === 'replanEvery') out[k] = Math.min(out[k] ?? v, v);
    else if (typeof v === 'number' && typeof out[k] === 'number') out[k] = Math.max(out[k], v);
    else if (Array.isArray(v) && Array.isArray(out[k])) out[k] = out[k].length >= v.length ? out[k] : v;
    else out[k] = v;
  }
  return out;
}
export const MOD_NAMES = { frenzy: 'Bullet frenzy', fast: 'Very fast shells', momentum: 'Momentum', turbo: 'Turbo tanks', longlife: 'Long-life shells', big: 'Big shells', rain: 'Power-up rain', tiny: 'Tiny shells', slowmo: 'Heavy shells', swarm: 'Swarm', blitz: 'Blitz', bouncy: 'Bouncy shells', railgun: 'Railgun', glacier: 'Glacier' };
export const CUSTOM_KEYS = ['bulletSpeed', 'maxBullets', 'fireCooldown', 'bulletLife', 'tankSpeed', 'tankTurnRate'];
const KIND = { bullet: 0, double: 0, pellet: 1, missile: 2, gatling: 3, frag: 4, shard: 5, rc: 6 };
const BANNER_TICKS = 150;
export const STYLE_NAMES = { balanced: 'Balanced', attack: 'Attack', defense: 'Defense', sniper: 'Sniper', trapper: 'Trapper', ambusher: 'Ambusher', collector: 'Collector', trickster: 'Trickster', hunter: 'Hunter', vulture: 'Vulture', ghost: 'Ghost', flexer: 'Flexer' };
export const DEVICES = {
  low: { label: 'Low (2 cores)', lightAt: 3, q0: 1, hi: 7, lo: 2.5, lighten: true, budget: 6, pool: 0, dpr: 1, fx: 0.4 },
  mid: { label: 'Mid range', lightAt: 99, q0: 0, hi: 11, lo: 4.5, budget: 11, pool: 3, dpr: 1.5, fx: 0.8 },
  high: { label: 'High end', lightAt: 99, q0: 0, hi: 15, lo: 6, pool: 6, dpr: 3, fx: 1 },
};
export function autoDevice(cores) { return cores <= 2 ? 'low' : cores <= 4 ? 'mid' : 'high'; }
const CHAOS_FIRE = {
  chaosFire: true, fireThr: [0.03, 0.06, 0.12], doubleThr: 0.07, gatlingThr: 0.05, shotgunThr: 0.2, fragThr: 0.2, minAimScore: 0.03,
  maxOwnNear: 4, maxClutter: 9, wClutter: 0, wPress: 0.12, pressMin: 0.08, pressR: 70,
};
// Sniper keeps its own fire discipline in chaos modes: no spray, no pressure shots.
const CHAOS_PRECISE = { chaosFire: true, maxOwnNear: 4, maxClutter: 9, wClutter: 0, noPress: true };
const LIGHT = { longTicks: 120, longBeam: 8, deepBeam: 30, horizon: 45, tail: 24, escapeTop: 4, k1: [3, 10, 22, 36], k1Calm: [4, 16], hypTicks: 120, aimEvery: 5, emergencySamples: 120, beam: 4, k2: [8, 20] };

export class Match {
  constructor({ rules = 'modern', ais = 1, humans = 1, difficulty = 'hard', flex = false, seed = Date.now() % 1e9, watch = false, tanks = 4, styles = [], mods = [], roulette = false, custom = {}, mode = 'classic', untouchable = false, lowEnd = false, device = 'mid', map = 'classic', names = null } = {}) {
    const R = RULESETS[rules] || RULESETS.modern;
    this.rules = rules;
    this.watch = watch;
    this.humans = watch ? 0 : Math.max(1, Math.min(MAX_TANKS, humans | 0 || 1));
    this.n = watch ? Math.max(2, Math.min(MAX_WATCH, tanks)) : Math.max(2, Math.min(MAX_TANKS, this.humans + Math.max(0, ais | 0)));
    this.map = map === 'random' || map === 'cycle' || MAP_STYLES.includes(map) ? map : 'classic';
    this.view = -1;
    this.diff = DIFFICULTY[untouchable ? 'untouchable' : watch && difficulty !== 'untouchable' ? 'insane' : difficulty] || DIFFICULTY.hard;
    untouchable = untouchable || !!this.diff.untouchable;
    this.flex = flex;
    this.styles = styles;
    this.R = R;
    this.mode = GAME_MODES.includes(mode) ? mode : 'classic';
    if (this.mode === 'teams') this.teams = Array.from({ length: this.n }, (_, i) => i % 2);
    this.lives = new Array(this.n).fill(LIVES);
    this.untouchable = untouchable;
    this.humanNames = Array.isArray(names) ? names.map((x) => String(x).slice(0, 16)) : null;
    this.dev = DEVICES[lowEnd ? 'low' : device] || DEVICES.mid;
    this.lightAt = this.dev.lightAt;
    this.quality = this.dev.q0;
    this.userMods = mods;
    this.roulette = roulette;
    this.custom = {};
    for (const k of CUSTOM_KEYS) if (Number.isFinite(custom[k])) this.custom[k] = custom[k];
    this.cfg = this.buildCfg(mods);
    this.activeMods = mods.slice();
    this.seed = seed;
    this.streak = []; this.lastKillT = [];
    this.fx = [];
    this.round = 0;
    this.scores = new Array(this.n).fill(0);
    this.feed = [];
    this.bots = [];
    this.newRound();
  }

  buildCfg(mods) {
    const extra = Object.assign({}, ...mods.map((k) => MODS[k] || {}));
    if (extra.powerups && this.R.cfg.powerups === false) extra.powerupTypes = RULESETS.modern.cfg.powerupTypes;
    return makeConfig({ ...GAME, ...this.R.cfg, ...this.custom, ...extra, roundTimeLimit: 120 });
  }

  newRound() {
    this.round++;
    if (this.roulette) {
      const rng = hashSeed(this.seed, this.round, 77);
      const keys = Object.keys(MODS), pick = [];
      const count = 2 + (rng % 2);
      for (let j = 0; pick.length < count && j < 20; j++) {
        const k = keys[hashSeed(rng, j) % keys.length];
        if (!pick.includes(k)) pick.push(k);
      }
      this.activeMods = pick;
      this.cfg = this.buildCfg([...new Set([...this.userMods, ...pick])]);
      this.note('Chaos roulette: ' + pick.map((k) => MOD_NAMES[k]).join(' + '), -1);
      this.fx.push({ type: 'chaos', text: pick.map((k) => MOD_NAMES[k]).join(' + ') });
    }
    const [cols, rows] = SIZES[this.n];
    this.roundSeed = hashSeed(this.seed, this.round);
    this.quietT = 0; this.otPhase = 0; this.nextShift = this.roulette ? 20 + (hashSeed(this.seed, this.round, 91) % 11) : Infinity; this.cfgVersion = (this.cfgVersion || 0) + 1;
    const styles = MAP_STYLES;
    this.mapStyle = this.map === 'random' ? styles[hashSeed(this.seed, this.round, 5) % styles.length] : this.map === 'cycle' ? styles[(this.round - 1) % styles.length] : this.map;
    const cfg = this.mapStyle === 'classic' ? this.cfg : makeConfig({ ...this.cfg, mapStyle: this.mapStyle });
    this.world = new World({ cfg, seed: this.roundSeed, cols, rows, nTanks: this.n });
    if (this.mode === 'fog') this.world.fog = FOG;
    if (this.teams) this.world.teams = this.teams;
    this.lives.fill(LIVES);
    if (this.mode === 'lives') this.world.lives = this.lives; this.respawnAt = new Array(this.n).fill(-1);
    if (this.mode === 'zone') { const m = this.world.maze; this.world.zone = { x: m.width / 2, y: m.height / 2, r: Math.hypot(m.width, m.height) / 2 + 20, r0: Math.hypot(m.width, m.height) / 2 + 20 }; this.outside = new Array(this.n).fill(0); }
    this.endBase = null; this.weave = Array.from({ length: this.n }, () => new Map()); this.lastNearT = new Array(this.n).fill(-9); this.clutch = new Array(this.n).fill(0); this.dodgeT = Array.from({ length: this.n }, () => []); this.lastHl = new Array(this.n).fill(-99); this.lastAnyHl = -99; this.xf = new Array(this.n).fill(0);
    this.streak = new Array(this.n).fill(0); this.shotT = Array.from({ length: this.n }, () => []); this.shotStill = []; this.lastKillT = new Array(this.n).fill(-9); this.roundKills = new Array(this.n).fill(0);
    this.meta = new Array(this.n).fill(null);
    this.lastHoldNote = new Array(this.n).fill(0);
    this.botSpecs = [];
    this.bots = [];
    for (let i = 0; i < this.n; i++) {
      if (i < this.humans) { this.bots.push(null); continue; }
      const s = hashSeed(this.seed, this.round, i);
      const st = this.styles[i] || 'balanced';
      const diff = (this.seatDiff && DIFFICULTY[this.seatDiff[i]]) || this.diff, top = this.seatDiff ? !!diff.untouchable : this.untouchable;
      let params = { reactTicks: diff.delay, ...(this.n >= this.lightAt || diff.light ? LIGHT : {}), ...(STYLES[st] || {}), ...(this.flex ? STYLES.flex : {}), ...diff.p };
      if (top) params = { ...maxSkill(params), fireMul: 0.9 };
      params = { ...params, ...(this.activeMods.length || this.roulette ? (st === 'sniper' ? CHAOS_PRECISE : CHAOS_FIRE) : {}), ...(this.dev.lighten ? { noLighten: false } : {}) };
      this.bots.push(new Agent(i, params, s));
      this.botSpecs.push({ i, params, seed: s });
    }
    this.over = 0; this.under = 0;
    if (this.quality) for (const b of this.bots) if (b && b.setQuality) b.setQuality(this.quality);
    this.near = new Array(this.n).fill(0);
    this.holding = new Array(this.n).fill(false);
    this.banner = null; this.bannerT = 0;
    this.mazeSent = false;
    this.lastNote = {};
  }

  noteOnce(key, text, who) {
    const now = this.world.time;
    this.lastNote = this.lastNote || {};
    if (this.lastNote[key] !== undefined && now - this.lastNote[key] < 4 && now >= this.lastNote[key]) return;
    this.lastNote[key] = now; this.note(text, who);
  }

  note(text, who = -1) { this.feed.push({ t: Date.now(), text, who }); if (this.feed.length > 40) this.feed.shift(); }

  thinking() { return !this.banner; }

  mirrorState() {
    const w = this.world;
    return {
      tick: w.tick, time: w.time, events: w.events, cfgVersion: this.cfgVersion, cfg: w.cfg,
      tanks: w.tanks, hill: w.hill || null, fog: w.fog || null, zone: w.zone || null, reserve: w.reserve || 0,
      projectiles: w.projectiles, powerups: w.powerups, mines: w.mines, beams: w.beams,
    };
  }

  step(input, remote = null, remoteMs = 0) {
    const w = this.world;
    if (this.banner) { if (--this.bannerT <= 0) this.newRound(); return; }
    const acts = [], inputs = Array.isArray(input) ? input : [input];
    const t0 = performance.now();
    // Thinking budget (wall-clock ms on this machine): bots think in rotating order; once the budget is
    // spent the rest keep following the plan they made a moment ago (never more than 2 ticks in a row).
    const budget = remote ? Infinity : this.budget ?? this.dev.budget ?? Infinity, start = (this.rr || 0) % this.n;
    let firstCoast = -1;
    for (let i = 0; i < this.n; i++) acts.push({});
    // Danger first: when time runs short it is the calm bots that coast. Rotation breaks ties (stable sort).
    const order = this.order || (this.order = []);
    order.length = 0;
    for (let j = 0; j < this.n; j++) order.push((start + j) % this.n);
    if (budget < Infinity) order.sort((a, b) => ((this.bots[b] && this.bots[b].danger) || 0) - ((this.bots[a] && this.bots[a].danger) || 0));
    for (let j = 0; j < this.n; j++) {
      const i = order[j];
      if (i < this.humans) { acts[i] = inputs[i] || {}; continue; }
      if (!w.tanks[i].alive) continue;
      if (remote) { acts[i] = remote[i] || {}; continue; }
      const b = this.bots[i];
      const over = performance.now() - t0 > budget;
      const c = over && b.coast ? b.coast(w) : null;
      // Round start: a bot with no plan yet waits a tick instead of piling its first think onto this one
      // (nothing is flying yet), so the first thinks spread over a few frames instead of one long hitch.
      const wait = over && !c && w.tick < 20 && !w.projectiles.length;
      if ((c || wait) && firstCoast < 0) firstCoast = (i - start + this.n) % this.n;
      acts[i] = wait ? {} : c || b.act(w) || {};
    }
    this.rr = start + (firstCoast >= 0 ? firstCoast : 1);
    this.adapt(remote ? remoteMs : performance.now() - t0);
    w.step(acts);
    this.events(w);
    this.weaveStep(w);
    this.overtime(w);
    this.chaosShift(w);
    this.hillStep(w);
    this.zoneStep(w);
    this.livesStep(w);
    if (w.over) {
      const win = w.winner;
      if (win !== null && win !== undefined) {
        if (this.teams) { for (let i = 0; i < this.n; i++) if (this.teams[i] === this.teams[win]) this.scores[i]++; }
        else this.scores[win]++;
      }
      this.banner = win === null || win === undefined ? (w.endReason === 'timeout' ? 'Time up: draw' : 'Everyone down: draw')
        : this.teams ? `${this.teamName(this.teams[win])} wins the round`
          : w.endReason === 'hill' ? `${this.name(win)} is king of the hill` : win === 0 && this.humans === 1 ? 'You win the round' : `${this.name(win)} wins the round`;
      this.bannerT = BANNER_TICKS;
    }
  }

  teamName(t) { return t === 0 ? 'Blue team' : 'Orange team'; }

  zoneStep(w) {
    const z = w.zone;
    if (!z) return;
    const u = Math.max(0, Math.min(1, (w.time - 8) / 50));
    z.r = z.r0 + (w.maze.cell * 1.1 - z.r0) * u;
    for (const t of w.tanks) {
      if (!t.alive) { this.outside[t.id] = 0; continue; }
      if (Math.hypot(t.x - z.x, t.y - z.y) > z.r) {
        this.outside[t.id] += w.cfg.dt;
        if (this.outside[t.id] >= 2) {
          w.kill(t, -1, 'zone');
          this.note(`${this.name(t.id)} was caught outside the zone`, t.id);
          this.fx.push({ type: 'kill', x: t.x, y: t.y, killer: -1, victim: t.id, bounces: 0 });
        }
      } else this.outside[t.id] = 0;
    }
    if (u > 0 && !this.zoneNoted) { this.zoneNoted = true; this.fx.push({ type: 'call', text: 'THE ZONE CLOSES', sub: 'stay inside the circle', who: -1 }); }
  }

  livesStep(w) {
    if (this.mode !== 'lives') return;
    for (const e of w.events) if (e.type === 'kill') {
      const v = e.victim;
      if (this.lives[v] > 0) this.lives[v]--;
      if (this.lives[v] > 0) this.respawnAt[v] = w.time + 1.5;
    }
    let reserve = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.respawnAt[i] < 0) continue;
      if (w.time >= this.respawnAt[i]) { this.respawn(w, i); this.respawnAt[i] = -1; } else reserve++;
    }
    w.reserve = reserve;
  }

  respawn(w, i) {
    const m = w.maze, t = w.tanks[i];
    let best = null, bs = -Infinity;
    for (let c = 0; c < m.nCells; c++) {
      const p = m.center(c);
      let sc = 0;
      for (const o of w.tanks) {
        if (!o.alive || o.id === i) continue;
        const d = Math.hypot(o.x - p.x, o.y - p.y);
        sc += Math.min(d, 400) / 100;
        if (d < 600 && segmentClear(o.x, o.y, p.x, p.y, w.walls, 2)) sc -= 6;
      }
      for (const q of w.projectiles) if (Math.hypot(q.x - p.x, q.y - p.y) < 120) sc -= 3;
      if (w.zone && Math.hypot(p.x - w.zone.x, p.y - w.zone.y) > w.zone.r - 30) sc -= 50;
      if (sc > bs) { bs = sc; best = p; }
    }
    Object.assign(t, { alive: true, x: best.x, y: best.y, a: Math.atan2(m.height / 2 - best.y, m.width / 2 - best.x), sp: 0, vx: 0, vy: 0, weapon: null, cooldown: 0, shieldT: 1.5, frozenT: 0, chargeT: 0, rcId: -1 });
    w.graceT = -1;
    this.note(`${this.name(i)} is back (${this.lives[i]} ${this.lives[i] === 1 ? 'life' : 'lives'} left)`, i);
  }

  adapt(ms) {
    const { hi, lo, q0 } = this.dev;
    this.ema = this.ema === undefined ? ms : this.ema * 0.95 + ms * 0.05;
    let q = this.quality || 0;
    if (this.ema > hi && q < 3 && ++this.over > 60) { q++; this.over = 0; }
    else if (this.ema < lo && q > q0 && ++this.under > 300) { q--; this.under = 0; }
    if (this.ema <= hi) this.over = 0;
    if (this.ema >= lo) this.under = 0;
    if (q !== (this.quality || 0)) { this.quality = q; for (const b of this.bots) if (b && b.setQuality) b.setQuality(q); this.note(q ? 'Busy arena: AIs think lighter to stay smooth' : 'AIs back to full thinking', -1); }
  }

  // Roulette only: every 20-30 s one active modifier is swapped for another, live, mid-round.
  chaosShift(w) {
    if (w.time < this.nextShift || this.otPhase) return;
    const rng = hashSeed(this.seed, this.round, Math.floor(w.time));
    this.nextShift = w.time + 20 + (rng % 11);
    const cur = this.activeMods || [], pool = SHIFTABLE.filter((k) => !cur.includes(k));
    if (!pool.length) return;
    const out = cur.length ? cur[rng % cur.length] : null, inn = pool[hashSeed(rng, 3) % pool.length];
    if (out === 'rain') return;
    this.activeMods = [...cur.filter((k) => k !== out), inn];
    this.cfg = this.buildCfg([...new Set([...this.userMods, ...this.activeMods])]);
    w.cfg = this.cfg;
    this.cfgVersion = (this.cfgVersion || 0) + 1;
    const sub = (out ? MOD_NAMES[out] + ' out, ' : '') + MOD_NAMES[inn] + ' in';
    this.note('Chaos shift: ' + sub, -1);
    this.fx.push({ type: 'call', text: 'CHAOS SHIFT', sub, who: -1 });
  }

  overtime(w) {
    if (w.events.some((e) => e.type === 'kill')) { this.quietT = w.time; }
    const quiet = w.time - (this.quietT || 0);
    const phase = quiet >= 60 ? 3 : quiet >= 40 ? 2 : quiet >= 20 ? 1 : 0;
    if (phase > (this.otPhase || 0)) {
      this.otPhase = phase;
      const c = this.cfg;
      const k = phase === 1 ? { bulletSpeed: c.bulletSpeed * 1.3, fireCooldown: c.fireCooldown * 0.4, maxBullets: c.maxBullets + 4 }
        : { bulletSpeed: c.bulletSpeed * 1.55, fireCooldown: c.fireCooldown * 0.25, maxBullets: c.maxBullets + 8 };
      w.cfg = makeConfig({ ...c, ...k });
      this.cfgVersion = (this.cfgVersion || 0) + 1;
      const text = phase === 1 ? 'OVERTIME' : phase === 2 ? 'SUDDEN DEATH' : 'BARRAGE';
      const sub = phase === 1 ? 'faster shells, faster reloads' : phase === 2 ? 'the walls open fire' : 'double artillery';
      this.note(`${text}: ${sub}`, -1);
      this.fx.push({ type: 'call', text, sub, who: -1 });
    }
    if (this.otPhase >= 2) {
      const every = this.otPhase >= 3 ? 30 : 60;
      if (w.tick % every === 0) this.artillery(w);
    }
  }

  artillery(w) {
    const rng = this.artRng || (this.artRng = new Rng(hashSeed(this.seed, this.round, 99)));
    const alive = w.tanks.filter((t) => t.alive);
    if (!alive.length) return;
    const t = alive[rng.int(alive.length)], m = w.maze, cfg = w.cfg;
    for (let tries = 0; tries < 6; tries++) {
      const side = rng.int(4), u = rng.next();
      const x = side === 0 ? 8 : side === 1 ? m.width - 8 : u * m.width;
      const y = side === 2 ? 8 : side === 3 ? m.height - 8 : u * m.height;
      const sp = cfg.bulletSpeed * 0.9, d = Math.hypot(t.x - x, t.y - y), lead = d / sp;
      const tx = t.x + t.vx * lead * 0.7, ty = t.y + t.vy * lead * 0.7;
      const a = Math.atan2(ty - y, tx - x);
      if (d < 140) continue;
      w.addProjectile({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 4, kind: 'bullet' });
      this.fx.push({ type: 'art', x, y, a });
      return;
    }
  }

  hillStep(w) {
    if (this.mode !== 'koth') return;
    const m = w.maze;
    if (!w.hill || w.time - w.hill.t0 >= 25) {
      const rng = new Rng(hashSeed(this.seed, this.round, w.tick));
      let c = 0, best = -1;
      for (let k = 0; k < 30; k++) {
        const cc = rng.int(m.cols * m.rows), p = m.center(cc);
        const md = Math.min(...w.tanks.filter((t) => t.alive).map((t) => Math.hypot(t.x - p.x, t.y - p.y)));
        const sc = md - 0.4 * Math.hypot(p.x - m.width / 2, p.y - m.height / 2);
        if (sc > best) { best = sc; c = cc; }
      }
      const p = m.center(c);
      const times = w.hill ? w.hill.times : new Array(this.n).fill(0);
      w.hill = { id: (w.hill ? w.hill.id : 0) + 1, x: p.x, y: p.y, r: m.cell * 0.75, t0: w.time, goal: 15, times };
      if (w.hill.id > 1) { this.note('The hill moved', -1); this.fx.push({ type: 'call', text: 'HILL MOVED', sub: '', who: -1 }); }
    }
    const h = w.hill, inside = w.tanks.filter((t) => t.alive && Math.hypot(t.x - h.x, t.y - h.y) < h.r);
    h.owner = inside.length === 1 ? inside[0].id : inside.length > 1 ? -2 : -1;
    if (inside.length === 1) {
      const i = inside[0].id;
      h.times[i] += w.cfg.dt;
      if (h.times[i] >= h.goal && !w.over) { w.over = true; w.winner = i; w.endReason = 'hill'; }
    }
  }

  highlight(who, label, w, minor = false, score = minor ? 1 : 3, span = 4.5) {
    if (w.time - this.lastHl[who] < (minor ? 10 : 3)) return;
    if (w.time - (this.lastAnyHl ?? -99) < (minor ? 15 : 1.5)) return;
    this.lastHl[who] = w.time; this.lastAnyHl = w.time;
    this.fx.push({ type: 'hl', who, label, name: this.name(who), score, span, round: this.round });
  }

  weaveStep(w) {
    if (w.tick % 3) return;
    const R = w.cfg.tankRadius;
    for (let i = 0; i < this.n; i++) {
      const t = w.tanks[i], m = this.weave[i];
      if (!t.alive) { m.clear(); continue; }
      for (const p of w.projectiles) {
        if (p.owner === i && p.age < 0.6) continue;
        if (Math.hypot(p.x - t.x, p.y - t.y) < R + 38) m.set(p.id, w.time);
      }
      for (const [id, tt] of m) if (w.time - tt > 4) m.delete(id);
      const need = Math.max(25, Math.round(w.cfg.maxBullets * this.n * 0.3));
      if (m.size >= need) { this.highlight(i, `weaved through ${m.size} shells`, w, false, 5 + Math.min(4, (m.size - need) / 4), 5.5); m.clear(); }
    }
    const alive = w.tanks.filter((q) => q.alive);
    if (!this.teams && alive.length === 3 && !this.endBase) this.endBase = this.roundKills.slice();
    if (this.teams) for (const t of alive) {
      const mine = alive.filter((q) => this.teams[q.id] === this.teams[t.id]).length, foes = alive.length - mine;
      if (mine === 1 && foes >= 2) this.clutch[t.id] = Math.max(this.clutch[t.id], foes);
    }
  }

  leader() {
    let best = -1, n = 0;
    for (let i = 0; i < this.n; i++) if (best < 0 || this.scores[i] > this.scores[best]) { best = i; n = 1; } else if (this.scores[i] === this.scores[best]) n++;
    return n === 1 && this.scores[best] > 0 ? best : -1;
  }

  name(i) {
    if (this.watch) return `Tank ${i + 1}`;
    if (i < this.humans) return this.humanNames && this.humanNames[i] ? this.humanNames[i] : this.humans === 1 ? 'You' : `P${i + 1}`;
    const k = i - this.humans + 1, base = this.n - this.humans > 1 ? `AI ${k}` : 'AI';
    if (this.styles[i] && this.styles[i] !== 'balanced') return base + ` (${STYLE_NAMES[this.styles[i]]})`;
    return base;
  }

  // Personality signature moments: each style has its own kind of highlight, so every personality gets a chance.
  signature(by, v, e, w) {
    if (by < this.humans) return null;
    const st = this.styles[by], k = w.tanks[by], b = this.bots[by];
    if (!k || !st) return null;
    const dist = Math.hypot(k.x - e.x, k.y - e.y), bn = e.bounces || 0;
    const storm = w.projectiles.filter((p) => p.owner !== by && Math.hypot(p.x - k.x, p.y - k.y) < 90).length;
    const near = w.tanks.filter((t) => t.alive && t.id !== by && Math.hypot(t.x - k.x, t.y - k.y) < 220).length;
    const shots = this.shotT[by].filter((t) => w.time - t < 3).length;
    const leaderKills = Math.max(...w.tanks.filter((t) => t.id !== by).map((t) => t.stats.kills));
    const fireT = w.time - (e.age || 0), rec = (this.shotStill[by] || []).reduce((a, q) => (!a || Math.abs(q.t - fireT) < Math.abs(a.t - fireT) ? q : a), null);
    const firedStill = rec && Math.abs(rec.t - fireT) < 0.1 && rec.still;
    const m = w.maze, deadEnd = MazeInfo.of(m).degree[m.cellOf(e.x, e.y)] === 1;
    switch (st) {
      case 'sniper': return b && b.caughtBy === v && w.time - b.caughtT < 4 && dist < 180 ? ['caught and countered', 6] : dist >= 220 ? [`long shot (${Math.round(dist)} px)`, 6] : bn >= 2 && dist >= 170 ? ['bank shot', 5] : null;
      case 'vulture': return b && b.caughtBy === v && w.time - b.caughtT < 4 ? ['strikes back', 6] : null;
      case 'trapper': return e.kind === 'mine' || e.kind === 'frag' || e.kind === 'shard' ? ['trap sprung', 6] : deadEnd ? ['cornered', 5] : null;
      case 'ambusher': return firedStill && dist >= 90 ? ['ambush', 5] : null;
      case 'ghost': return bn >= 1 && !segmentClear(k.x, k.y, e.x, e.y, w.walls, 1) ? ['from the shadows', 5] : null;
      case 'hunter': return leaderKills >= 1 && w.tanks[v].stats.kills === leaderKills ? ['hunted the leader', 5] : null;
      case 'collector': return e.kind && !/bullet/.test(e.kind) ? [`power play (${label(e.kind)})`, 5] : null;
      case 'trickster': return bn >= 3 ? [`trick shot ×${bn}`, 4 + bn] : null;
      case 'defense': return near >= 2 || storm >= 2 ? ['holds the line', 5] : null;
      case 'attack': return dist <= 70 ? ['point blank', 5] : null;
      case 'balanced': return shots <= 1 && dist >= 150 ? ['one shot, one kill', 5] : null;
      case 'flexer': {
        if (storm >= 4) return [`kill in the storm (${storm} shells)`, 6];
        // Trick shots count as flexing too: a banked kill while facing away, a long bank, or a bank mid-dodge.
        const off = Math.abs(Math.atan2(Math.sin(Math.atan2(e.y - k.y, e.x - k.x) - k.a), Math.cos(Math.atan2(e.y - k.y, e.x - k.x) - k.a)));
        if (bn >= 1 && off > 2.2) return [`no-look trick shot ×${bn}`, 6];
        if (bn >= 3) return [`trick shot ×${bn}`, 5 + Math.min(bn, 3) - 2];
        if (bn >= 2 && storm >= 2) return ['trick shot mid-dodge', 6];
        return null;
      }
    }
    return null;
  }

  // Crossing a duel: shells from two different enemies close by, fired from opposite sides.
  crossfire(i, t, w) {
    const owners = new Map();
    for (const p of w.projectiles) {
      if (p.owner < 0 || p.owner === i || (this.teams && this.teams[p.owner] === this.teams[i])) continue;
      if (Math.hypot(p.x - t.x, p.y - t.y) > 70) continue;
      owners.set(p.owner, (owners.get(p.owner) || 0) + 1);
    }
    if (owners.size < 2) { this.xf[i] = 0; return; }
    const ids = [...owners.keys()].filter((id) => w.tanks[id].alive);
    let opposite = false;
    for (let a = 0; a < ids.length && !opposite; a++) for (let b = a + 1; b < ids.length; b++) {
      const A = w.tanks[ids[a]], B = w.tanks[ids[b]];
      const ang = Math.abs(Math.atan2(Math.sin(Math.atan2(A.y - t.y, A.x - t.x) - Math.atan2(B.y - t.y, B.x - t.x)), Math.cos(Math.atan2(A.y - t.y, A.x - t.x) - Math.atan2(B.y - t.y, B.x - t.x))));
      if (ang > 2.2) { opposite = true; break; }
    }
    this.xf[i] = opposite ? (this.xf[i] || 0) + 1 : 0;
    if (this.xf[i] === 3) { this.xfCount = (this.xfCount || 0) + 1; this.highlight(i, 'through the crossfire', w, false, 6); }
  }

  events(w) {
    for (const e of w.events) {
      if (e.type === 'fire' && e.tank >= 0 && this.shotT[e.tank]) { const a = this.shotT[e.tank], t = w.tanks[e.tank]; a.push(w.time); if (a.length > 12) a.shift(); (this.shotStill[e.tank] ||= []).push({ t: w.time, still: Math.abs(t.sp || 0) < 3 }); if (this.shotStill[e.tank].length > 12) this.shotStill[e.tank].shift(); continue; }
      if (e.type === 'kill') {
        const by = e.killer, v = e.victim;
        this.fx.push({ type: 'kill', x: e.x, y: e.y, killer: by, victim: v, bounces: e.bounces || 0 });
        if (by === v) this.note(`${this.name(v)} hit by own ${label(e.kind)}`, v);
        else if (by >= 0) {
          const trick = e.bounces >= 2 ? ` (${e.bounces}-bounce trick shot)` : e.bounces === 1 ? ' off the wall' : '';
          this.note(`${this.name(by)} got ${this.name(v) === 'You' ? 'you' : this.name(v)} with a ${label(e.kind)}${trick}`, by);
          const quick = w.time - this.lastKillT[by] < 4;
          this.lastKillT[by] = w.time;
          this.streak[by] = quick ? this.streak[by] + 1 : 1;
          const rk = ++this.roundKills[by];
          const call = this.streak[by] >= 2 ? ['', '', 'DOUBLE KILL', 'TRIPLE KILL', 'QUAD KILL', 'RAMPAGE', 'UNSTOPPABLE', 'LEGENDARY'][Math.min(7, this.streak[by])]
            : e.bounces >= 3 ? 'TRICK SHOT' : rk === 3 ? 'ON FIRE' : v === this.leader() ? 'TOP DOG DOWN' : '';
          if (call) { this.note(`${this.name(by)}: ${call.toLowerCase()}`, by); this.fx.push({ type: 'call', text: call, who: by }); }
          const left = w.tanks.filter((t) => t.alive).length;
          const hl = this.streak[by] >= 3 ? call.toLowerCase() : '';
          const ek = this.endBase ? this.roundKills[by] - this.endBase[by] : 0;
          const cl = w.over && !this.teams && ek >= 2 ? 2 : w.over && this.teams && this.clutch[by] >= 2 ? this.clutch[by] : 0;
          const sig = this.signature(by, v, e, w);
          if (cl) this.highlight(by, `clutch 1v${cl}`, w, false, 6 + cl, 7);
          else if (hl) this.highlight(by, hl, w, false, 4 + this.streak[by]);
          else if (sig) this.highlight(by, sig[0], w, false, sig[1]);
          else if (w.time - this.lastNearT[by] < 0.8 && this.dodgeT[by].length >= 3) this.highlight(by, 'counterattack', w, false, 5);
        }
      } else if (e.type === 'pickup') this.note(`${this.name(e.tank)} picked up ${label(e.kind)}`, e.tank);
      else if (e.type === 'mineTrigger') this.note('A booby trap was triggered', -1);
    }
    for (let i = this.humans; i < this.n; i++) {
      const t = w.tanks[i];
      if (t.alive && w.time > 0.5 && t.stats.nearMisses > this.near[i]) {
        this.noteOnce('near' + i, `${this.name(i)} dodged by a hair`, i);
        this.lastNearT[i] = w.time;
        const ts = this.dodgeT[i]; ts.push(w.time);
        while (ts.length && w.time - ts[0] > 2.5) ts.shift();
        if (ts.length >= Math.max(12, Math.ceil(w.cfg.maxBullets * this.n * 0.08))) { this.highlight(i, `dodge chain ×${ts.length}`, w, false, 3 + ts.length / 4); ts.length = 0; }
      }
      this.near[i] = t.stats.nearMisses;
      if (t.alive && w.tick % 6 === 0) this.crossfire(i, t, w);
      const b = this.bots[i], h = this.meta[i] ? !!this.meta[i].hold : !!(b && b.hold);
      if (h && !this.holding[i] && t.alive && (!this.lastHoldNote[i] || w.time - this.lastHoldNote[i] > 15)) { this.lastHoldNote[i] = w.time; this.note(`${this.name(i)} holds back: waiting for a gap in the storm`, i); }
      this.holding[i] = h;
    }
  }

  snapshot(withThoughts) {
    const w = this.world, cfg = w.cfg, r1 = (v) => Math.round(v * 10) / 10;
    const s = {
      round: this.round, time: r1(w.time), scores: this.scores, n: this.n, banner: this.banner, watch: this.watch,
      names: w.tanks.map((_, i) => this.name(i)),
      humans: this.humans, map: MAP_NAMES[this.mapStyle] || this.mapStyle, teams: this.teams || null,
      lives: this.mode === 'lives' ? this.lives.slice() : null,
      zone: w.zone ? { x: Math.round(w.zone.x), y: Math.round(w.zone.y), r: Math.round(w.zone.r) } : null,
      styles: w.tanks.map((_, i) => (i < this.humans ? '' : this.styles[i] || 'balanced')),
      tanks: w.tanks.map((t) => [r1(t.x), r1(t.y), Math.round(t.a * 1000) / 1000, t.alive ? 1 : 0, t.shieldT > 0 ? 1 : 0, t.weapon ? t.weapon.type : '', t.chargeT > 0 && t.chargeKind !== 'laser' ? 1 : 0, t.rcId >= 0 ? 1 : 0, t.weapon && t.weapon.shots > 1 ? t.weapon.shots : 0]),
      p: w.projectiles.map((p) => [r1(p.x), r1(p.y), KIND[p.kind] ?? 0, p.owner]),
      u: w.powerups.map((b) => [b.x, b.y, b.type]),
      beams: w.beams.map((b) => ({ pts: b.pts, kind: b.kind || 'laser' })).concat(w.tanks.filter((t) => t.alive && t.chargeT > 0 && t.chargeKind === 'laser').map((t) => {
        const p = { x: t.x, y: t.y, vx: Math.cos(t.a), vy: Math.sin(t.a) }, pts = [[r1(t.x), r1(t.y)]];
        advanceBouncing(p, cfg.laserRange, w.walls, 1, 64, (x0, y0, x1, y1) => pts.push([r1(x1), r1(y1)]));
        return { pts, kind: 'aim' };
      })),
      mines: w.mines.filter((m) => this.watch || m.owner < this.humans || m.trig >= 0 || w.time - m.t0 < cfg.mineArm).map((m) => [r1(m.x), r1(m.y), m.trig >= 0 ? 1 : 0]),
      feed: this.feed.slice(-8),
      chaos: this.activeMods.map((k) => MOD_NAMES[k] || k), q: this.quality || 0, mode: this.mode,
      hill: w.hill ? { x: w.hill.x, y: w.hill.y, r: w.hill.r, owner: w.hill.owner, times: w.hill.times.map((v) => Math.round(v * 10) / 10), goal: w.hill.goal } : null,
      fx: this.fx.splice(0),
    };
    const viewer = this.humans === 1 ? 0 : this.view;
    s.view = this.view;
    if (this.mode === 'fog' && viewer >= 0 && viewer < this.n) {
      const me = w.tanks[viewer];
      const sees = (x, y, d) => Math.hypot(x - me.x, y - me.y) < d;
      if (me.alive) s.fog = { x: r1(me.x), y: r1(me.y), r: FOG.near, shells: FOG.shells };
      s.tanks = s.tanks.map((t, i) => (i === viewer || !me.alive || !t[3] || sees(t[0], t[1], FOG.near) || (sees(t[0], t[1], FOG.sight) && segmentClear(me.x, me.y, t[0], t[1], w.walls, 1)) ? t : [t[0], t[1], t[2], 1, 0, '', 0, 0, 0, 1]));
      s.p = s.p.filter((p) => !me.alive || p[3] === viewer || sees(p[0], p[1], FOG.shells));
    }
    if (!this.mazeSent) { s.maze = { w: w.maze.width, h: w.maze.height, walls: w.walls.map((q) => [q.x0, q.y0, q.x1, q.y1]), R: cfg.tankRadius }; this.mazeSent = true; }
    if (withThoughts) s.dbg = this.bots.map((b, i) => (!w.tanks[i].alive ? null : this.meta[i] && this.meta[i].dbg ? this.meta[i].dbg : b && b.debugFrame ? b.debugFrame() : null));
    if (this.banner) s.stats = w.tanks.map((t) => ({ shots: t.stats.shots, kills: t.stats.kills, near: t.stats.nearMisses, alive: Math.round(t.stats.timeAlive) }));
    return s;
  }
}

function label(kind) {
  return { bullet: 'shell', double: 'double-barrel shell', pellet: 'shotgun blast', missile: 'homing missile', gatling: 'gatling round', frag: 'frag bomb', shard: 'shrapnel', rc: 'RC missile', laser: 'laser', deathray: 'death ray', shotgun: 'shotgun', homing: 'homing missile', mine: 'booby traps', shield: 'shield' }[kind] || kind;
}
