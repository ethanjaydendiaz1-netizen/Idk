import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { RULESETS } from '../src/sim/rulesets.js';
import { hashSeed, Rng } from '../src/sim/rng.js';
import { segmentClear, advanceBouncing } from '../src/sim/geometry.js';
import { MAP_STYLES } from '../src/sim/maze.js';
import { Agent, STYLES } from '../src/bots/agent/index.js';
import { MazeInfo } from '../src/bots/agent/mazeinfo.js';

export const DIFFICULTY = {
  rookie: { label: 'Rookie', delay: 26, p: { aimNoise: 0.16, fireMul: 1.5, gapTiming: false, stormHold: false, wHeat: 0, foresee: 60, longTicks: 60, maxIdle: 45, pressureDelay: 14 }, light: true },
  normal: { label: 'Normal', delay: 15, p: { aimNoise: 0.08, fireMul: 1.25, foresee: 100, longTicks: 90, pressureDelay: 8 }, light: true },
  hard: { label: 'Hard', delay: 6, p: { aimNoise: 0.03, fireMul: 1.08 } },
  insane: { label: 'Insane', delay: 0, p: {} },
  untouchable: { label: 'Untouchable', delay: 0, p: {}, untouchable: true },
};

export const GAME = { bulletSpeed: 175, maxBullets: 14, fireCooldown: 0.03, bulletLife: 7 };

export const MODS = {
  frenzy: { maxBullets: 40, fireCooldown: 0.05 },
  fast: { bulletSpeed: 260 },
  momentum: { tankAccel: 170, tankBrake: 340 },
  turbo: { tankSpeed: 125, tankReverseSpeed: 95, tankTurnRate: 5.4 },
  tiny: { bulletRadius: 1.5 },
  slowmo: { bulletSpeed: 110, bulletRadius: 3.5, maxBullets: 14 },
  swarm: { maxBullets: 50, bulletLife: 3, bulletRadius: 2, fireCooldown: 0.05 },
  longlife: { bulletLife: 15 },
  big: { bulletRadius: 4.5 },
  rain: { powerups: true, powerupFirstSpawn: [0.5, 1], powerupInterval: [1.5, 3], powerupMaxOnMap: 5 },
};
const SIZES = { 2: [8, 6], 3: [9, 6], 4: [10, 7], 5: [11, 7], 6: [12, 8], 7: [13, 8], 8: [14, 9] };
export const MAX_WATCH = 8;
export const MAX_TANKS = 8;
export const MAP_NAMES = { classic: 'Classic maze', labyrinth: 'Labyrinth', open: 'Open maze', rooms: 'Rooms', arena: 'Arena', mirror: 'Mirror', fortress: 'Fortress', braid: 'Braid', spiral: 'Spiral', quarters: 'Quarters', corridors: 'Corridors', islands: 'Islands', procedural: 'Random maze' };
export const GAME_MODES = ['classic', 'koth', 'fog', 'teams', 'zone', 'lives'];
const LIVES = 3;
const FOG = { near: 110, sight: 420, shells: 260 };
const UNTOUCHABLE = {
  maxTracks: 200, emergencySamples: 500, beam: 10, reactTicks: 0, noLighten: true, horizon: 60, tail: 30, k1: [3, 8, 16, 28, 45], k2: [6, 14, 26],
  longTicks: 240, foresee: 240, longBeam: 20, deepBeam: 150, escapeTop: 10, stormCount: 3,
  wHeat: 35, comfort: 12, wClear: 0.8, pressShots: false, maxOwnNear: 1, wExposureAttack: 70, standoff: 200,
  fireThr: [0.45, 0.6, 0.75], wSpace: 120, spaceDist: 170,
  attackBias: 0, retreatBias: 0.3, minStandoff: 150, tooCloseCost: 6, armedAttack: 0.2, wGoal: 1, pressureDelay: 10, aimMaxT: 3,
};
export const MOD_NAMES = { frenzy: 'Bullet frenzy', fast: 'Very fast shells', momentum: 'Momentum', turbo: 'Turbo tanks', longlife: 'Long-life shells', big: 'Big shells', rain: 'Power-up rain', tiny: 'Tiny shells', slowmo: 'Heavy shells', swarm: 'Swarm' };
export const CUSTOM_KEYS = ['bulletSpeed', 'maxBullets', 'fireCooldown', 'bulletLife', 'tankSpeed', 'tankTurnRate'];
const KIND = { bullet: 0, double: 0, pellet: 1, missile: 2, gatling: 3, frag: 4, shard: 5, rc: 6 };
const BANNER_TICKS = 150;
export const STYLE_NAMES = { balanced: 'Balanced', attack: 'Attack', defense: 'Defense', sniper: 'Sniper', trapper: 'Trapper', ambusher: 'Ambusher', collector: 'Collector', trickster: 'Trickster', hunter: 'Hunter', vulture: 'Vulture', ghost: 'Ghost', flexer: 'Flexer' };
export const DEVICES = {
  low: { label: 'Low (2 cores)', lightAt: 3, q0: 1, hi: 7, lo: 2.5, lighten: true, pool: 0, dpr: 1, fx: 0.4 },
  mid: { label: 'Mid range', lightAt: 6, q0: 0, hi: 11, lo: 4.5, pool: 3, dpr: 1.5, fx: 0.8 },
  high: { label: 'High end', lightAt: 99, q0: 0, hi: 15, lo: 6, pool: 6, dpr: 3, fx: 1 },
};
export function autoDevice(cores) { return cores <= 2 ? 'low' : cores <= 4 ? 'mid' : 'high'; }
const CHAOS_FIRE = {
  chaosFire: true, fireThr: [0.03, 0.06, 0.12], doubleThr: 0.07, gatlingThr: 0.05, shotgunThr: 0.2, fragThr: 0.2, minAimScore: 0.03,
  maxOwnNear: 99, maxClutter: 9, wClutter: 0, wPress: 0.12, pressMin: 0.08,
};
const LIGHT = { longTicks: 120, longBeam: 8, deepBeam: 30, horizon: 45, tail: 24, escapeTop: 4, k1: [3, 10, 22, 36], k1Calm: [4, 16], hypTicks: 120, aimEvery: 5, emergencySamples: 120, beam: 4, k2: [8, 20] };

export class Match {
  constructor({ rules = 'modern', ais = 1, humans = 1, difficulty = 'hard', flex = false, seed = Date.now() % 1e9, watch = false, tanks = 4, styles = [], mods = [], roulette = false, custom = {}, mode = 'classic', untouchable = false, lowEnd = false, device = 'mid', map = 'classic', names = null } = {}) {
    const R = RULESETS[rules] || RULESETS.modern;
    this.rules = rules;
    this.watch = watch;
    this.humans = watch ? 0 : Math.max(1, Math.min(MAX_TANKS, humans | 0 || 1));
    this.n = watch ? Math.max(2, Math.min(MAX_WATCH, tanks)) : Math.max(2, Math.min(MAX_TANKS, this.humans + Math.max(0, ais | 0)));
    this.map = map === 'random' || map === 'mix' || map === 'cycle' || MAP_STYLES.includes(map) ? map : 'classic';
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
      // Chaos every round, never a power-up mode, always at least one shell-storm mode.
      const rng = hashSeed(this.seed, this.round, 77);
      const storms = ['frenzy', 'swarm'], keys = Object.keys(MODS).filter((k) => !MODS[k].powerups && !storms.includes(k));
      const pick = [storms[rng % storms.length]];
      const count = 1 + (rng % 2 === 0 ? 1 : 0) + (rng % 5 === 0 ? 1 : 0);
      for (let j = 0; pick.length < count && j < 20; j++) {
        const k = keys[hashSeed(rng, j) % keys.length];
        if (!pick.includes(k)) pick.push(k);
      }
      this.activeMods = pick;
      this.cfg = this.buildCfg([...new Set([...this.userMods, ...pick.slice(1), pick[0]])]);
      this.note('Chaos roulette: ' + pick.map((k) => MOD_NAMES[k]).join(' + '), -1);
      this.fx.push({ type: 'chaos', text: pick.map((k) => MOD_NAMES[k]).join(' + ') });
    }
    const [cols, rows] = SIZES[this.n];
    this.roundSeed = hashSeed(this.seed, this.round);
    this.quietT = 0; this.otPhase = 0; this.cfgVersion = (this.cfgVersion || 0) + 1;
    const styles = MAP_STYLES;
    this.mapStyle = this.map === 'random' ? 'procedural' : this.map === 'mix' ? styles[hashSeed(this.seed, this.round, 5) % styles.length] : this.map === 'cycle' ? styles[(this.round - 1) % styles.length] : this.map;
    const cfg = this.mapStyle === 'classic' ? this.cfg : makeConfig({ ...this.cfg, mapStyle: this.mapStyle });
    this.world = new World({ cfg, seed: this.roundSeed, cols, rows, nTanks: this.n });
    if (this.mode === 'fog') this.world.fog = FOG;
    if (this.teams) this.world.teams = this.teams;
    this.world.scores = this.scores;
    this.lives.fill(LIVES);
    if (this.mode === 'lives') this.world.lives = this.lives; this.respawnAt = new Array(this.n).fill(-1);
    if (this.mode === 'zone') { const m = this.world.maze; this.world.zone = { x: m.width / 2, y: m.height / 2, r: Math.hypot(m.width, m.height) / 2 + 20, r0: Math.hypot(m.width, m.height) / 2 + 20 }; this.outside = new Array(this.n).fill(0); }
    this.endBase = null; this.weave = Array.from({ length: this.n }, () => new Map()); this.lastNearT = new Array(this.n).fill(-9); this.clutch = new Array(this.n).fill(0); this.dodgeT = Array.from({ length: this.n }, () => []); this.lastHl = new Array(this.n).fill(-99); this.lastAnyHl = -99; this.hlCount = new Array(this.n).fill(0); this.anchor = Array.from({ length: this.n }, () => null); this.pwKills = Array.from({ length: this.n }, () => new Set()); this.pwDone = [];
    this.streak = new Array(this.n).fill(0); this.lastKillT = new Array(this.n).fill(-9); this.roundKills = new Array(this.n).fill(0);
    this.meta = new Array(this.n).fill(null);
    this.lastHoldNote = new Array(this.n).fill(0);
    this.botSpecs = [];
    this.bots = [];
    for (let i = 0; i < this.n; i++) {
      if (i < this.humans) { this.bots.push(null); continue; }
      const s = hashSeed(this.seed, this.round, i);
      const st = this.styles[i] || 'balanced';
      const params = { reactTicks: this.diff.delay, ...(this.n >= this.lightAt || this.diff.light ? LIGHT : {}), ...(STYLES[st] || {}), ...(this.flex ? STYLES.flex : {}), ...this.diff.p, ...(this.untouchable ? UNTOUCHABLE : {}), ...(this.activeMods.length || this.roulette ? CHAOS_FIRE : {}), ...(this.dev.lighten ? { noLighten: false } : {}) };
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
    for (let i = 0; i < this.n; i++) {
      if (i < this.humans) { acts.push(inputs[i] || {}); continue; }
      if (!w.tanks[i].alive) { acts.push({}); continue; }
      const a = (remote && remote[i]) || (remote ? {} : this.bots[i].act(w)) || {};
      acts.push(a);
    }
    this.adapt(remote ? remoteMs : performance.now() - t0);
    w.step(acts);
    this.events(w);
    this.weaveStep(w);
    this.overtime(w);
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
    if (this.hlCount && this.hlCount[who] >= 2) return;
    if (w.time - (this.lastAnyHl ?? -99) < (minor ? 15 : 1.5)) return;
    if (this.hlCount) this.hlCount[who]++;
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
      const an = this.anchor[i];
      if (!an || Math.hypot(t.x - an.x, t.y - an.y) > 20) this.anchor[i] = { x: t.x, y: t.y, t: w.time };
      const need = Math.max(35, Math.round(w.cfg.maxBullets * this.n * 0.42));
      if (m.size >= need) { this.highlight(i, `weaved through ${m.size} shells`, w, false, 5 + Math.min(4, (m.size - need) / 4), 5.5); m.clear(); }
    }
    const alive = w.tanks.filter((q) => q.alive);
    if (!this.teams && alive.length === 3 && !this.endBase) this.endBase = this.roundKills.slice();
    if (this.teams) for (const t of alive) {
      const mine = alive.filter((q) => this.teams[q.id] === this.teams[t.id]).length, foes = alive.length - mine;
      if (mine === 1 && foes >= 2) this.clutch[t.id] = Math.max(this.clutch[t.id], foes);
    }
  }

  // Each personality's own (rare) highlight, judged from the kill that just happened.
  signature(w, e, by, v) {
    const st = this.styles[by], kt = w.tanks[by], vt = w.tanks[v];
    const direct = !e.bounces && e.sx !== null && e.sx !== undefined;
    const dist = direct ? Math.hypot(e.x - e.sx, e.y - e.sy) : 0;
    const pk = e.kind === 'shard' ? (e.src === 'mine' ? 'mine' : 'frag') : e.kind === 'double' ? '' : e.kind;
    if (pk && pk !== 'bullet') this.pwKills[by].add(pk);
    switch (st) {
      case 'sniper': return direct && e.kind === 'bullet' && dist >= 400 ? `long shot, ${Math.round(dist)} px, no bounce` : '';
      case 'vulture': return this.vicKillT !== undefined && w.time - this.vicKillT < 1.5 ? 'swooped on the winner' : '';
      case 'hunter': return this.vicRound >= 2 && this.vicRound >= Math.max(...this.roundKills.filter((_, i) => i !== by && i !== v), 0) ? `hunted down the leader (${this.vicRound} kills)` : '';
      case 'trapper': {
        if (e.src === 'mine') return 'booby trap';
        const m = w.maze, info = this.mazeInfo && this.mazeInfo.maze === m ? this.mazeInfo : (this.mazeInfo = new MazeInfo(m));
        return direct && info.degree[m.cellOf(e.x, e.y)] === 1 ? 'cornered in a dead end' : '';
      }
      case 'ambusher': { const an = this.anchor[by]; return direct && an && w.time - an.t >= 2.5 ? 'ambush' : ''; }
      case 'defense': return Math.hypot(kt.x - e.x, kt.y - e.y) < 120 && w.time - this.lastNearT[by] < 0.6 && this.dodgeT[by].filter((t) => w.time - t < 1.5).length >= 3 ? 'repelled the charge' : '';
      case 'attack': return this.streak[by] === 2 && w.time - (this.prevKillT ?? -9) < 2.5 ? 'blitz: two kills in 2.5 s' : '';
      case 'collector': return this.pwKills[by].size >= 2 && !this.pwDone?.[by] ? ((this.pwDone || (this.pwDone = []))[by] = true, `arsenal: ${[...this.pwKills[by]].map((k) => (k === 'mine' ? 'booby trap' : label(k))).join(' + ')} kills`) : '';
      case 'trickster': return e.bounces >= 4 ? `${e.bounces}-bounce trick shot` : '';
      case 'ghost': return e.bounces >= 2 && !segmentClear(vt.x, vt.y, kt.x, kt.y, w.walls, 1) ? 'from the shadows' : '';
      default: return '';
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

  events(w) {
    for (const e of w.events) {
      if (e.type === 'kill') {
        const by = e.killer, v = e.victim;
        this.fx.push({ type: 'kill', x: e.x, y: e.y, killer: by, victim: v, bounces: e.bounces || 0 });
        if (by === v) this.note(`${this.name(v)} hit by own ${label(e.kind)}`, v);
        else if (by >= 0) {
          const trick = e.bounces >= 2 ? ` (${e.bounces}-bounce trick shot)` : e.bounces === 1 ? ' off the wall' : '';
          this.note(`${this.name(by)} got ${this.name(v) === 'You' ? 'you' : this.name(v)} with a ${label(e.kind)}${trick}`, by);
          this.vicKillT = this.lastKillT[v]; this.vicRound = this.roundKills[v]; this.prevKillT = this.lastKillT[by];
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
          const sig = this.signature(w, e, by, v);
          if (cl) this.highlight(by, `clutch 1v${cl}`, w, false, 6 + cl, 7);
          else if (hl) this.highlight(by, hl, w, false, 4 + this.streak[by]);
          else if (sig) this.highlight(by, sig, w, false, 6);
          else if (e.bounces >= 7) this.highlight(by, `${e.bounces}-bounce trick shot`, w, false, 4 + e.bounces);
          else if (!e.bounces && w.time - this.lastNearT[by] < 0.4 && this.dodgeT[by].length >= Math.max(9, Math.ceil(w.cfg.maxBullets * this.n * 0.07))) this.highlight(by, 'counterattack', w, false, 5);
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
        if (ts.length >= Math.max(16, Math.ceil(w.cfg.maxBullets * this.n * 0.11))) { this.highlight(i, `dodge chain ×${ts.length}`, w, false, 3 + ts.length / 4); ts.length = 0; }
      }
      this.near[i] = t.stats.nearMisses;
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
