// A playable match: one human tank (id 0) against 1–3 computer tanks, round
// after round, under one of the rule presets. Runs the same simulator and AI
// as the benchmarks. Used inside a Web Worker (worker.js) or, as a fallback,
// on the page itself.
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { RULESETS } from '../src/sim/rulesets.js';
import { hashSeed } from '../src/sim/rng.js';
import { LegacyBot } from '../src/bots/baselines.js';
import { Agent, STYLES } from '../src/bots/agent/index.js';

// Difficulty = which brain, and how late it notices new shells (ticks of 1/60 s).
export const DIFFICULTY = {
  rookie: { label: 'Rookie', brain: 'legacy', delay: 6 },
  normal: { label: 'Normal', brain: 'agent', delay: 8 },
  hard: { label: 'Hard', brain: 'agent', delay: 2 },
  insane: { label: 'Insane', brain: 'agent', delay: 0 },
};

// Chaos modifiers: rule changes that make every fight harder, for bots and you.
// The arena's own pace: quicker shells, twice the shells, a much shorter
// cooldown than the simulator's research defaults (5 shells, 0.1 s, 130).
export const GAME = { bulletSpeed: 175, maxBullets: 10, fireCooldown: 0.04, bulletLife: 7 };

export const MODS = {
  frenzy: { maxBullets: 30, fireCooldown: 0.015 },
  fast: { bulletSpeed: 260 },
  momentum: { tankAccel: 170, tankBrake: 340 },
  turbo: { tankSpeed: 125, tankReverseSpeed: 95, tankTurnRate: 5.4 },
  tiny: { bulletRadius: 1.5 },
  slowmo: { bulletSpeed: 110, bulletRadius: 3.5, maxBullets: 14 },
  bouncy: { bulletLife: 12, maxBullets: 6 },
  longlife: { bulletLife: 15 },
  big: { bulletRadius: 4.5 },
  rain: { powerups: true, powerupFirstSpawn: [0.5, 1], powerupInterval: [1.5, 3], powerupMaxOnMap: 5 },
};
const SIZES = { 2: [8, 6], 3: [9, 6], 4: [10, 7], 5: [11, 7], 6: [12, 8], 7: [13, 8], 8: [14, 9] };
export const MAX_WATCH = 8;
export const MOD_NAMES = { frenzy: 'Bullet frenzy', fast: 'Very fast shells', momentum: 'Momentum', turbo: 'Turbo tanks', longlife: 'Long-life shells', big: 'Big shells', rain: 'Power-up rain', tiny: 'Tiny shells', slowmo: 'Heavy shells', bouncy: 'Endless bounce' };
// Rules the page's custom sliders may set.
export const CUSTOM_KEYS = ['bulletSpeed', 'maxBullets', 'fireCooldown', 'bulletLife', 'tankSpeed', 'tankTurnRate'];
const KIND = { bullet: 0, double: 0, pellet: 1, missile: 2, gatling: 3, frag: 4, shard: 5, rc: 6 };
const BANNER_TICKS = 150;
// With 5–6 computer tanks the frame budget is shared: each plans a little
// less far ahead and samples fewer manoeuvres.
export const STYLE_NAMES = { balanced: 'Balanced', attack: 'Attack', defense: 'Defense', sniper: 'Sniper', trapper: 'Trapper', ambusher: 'Ambusher', collector: 'Collector', trickster: 'Trickster' };
const LIGHT = { horizon: 45, tail: 24, escapeTop: 4, k1: [3, 10, 22, 36], k1Calm: [4, 16], hypTicks: 120, aimEvery: 5, emergencySamples: 120, beam: 4, k2: [8, 20] };

export class Match {
  // watch: every tank is a computer tank (AI vs AI free-for-all, 2–8 tanks)
  constructor({ rules = 'modern', ais = 1, difficulty = 'hard', flex = false, seed = Date.now() % 1e9, watch = false, tanks = 4, styles = [], mods = [], roulette = false, custom = {} } = {}) {
    const R = RULESETS[rules] || RULESETS.modern;
    this.rules = rules;
    this.watch = watch;
    this.n = watch ? Math.max(2, Math.min(MAX_WATCH, tanks)) : Math.max(2, Math.min(R.maxTanks, 1 + ais));
    this.diff = DIFFICULTY[difficulty] || DIFFICULTY.hard;
    this.flex = flex;
    this.styles = styles; // per tank: balanced | attack | defense
    this.R = R;
    this.userMods = mods;
    this.roulette = roulette;
    // custom rules from the page's sliders (only known numeric keys)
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
    // Chaos roulette: every round after the first draws new chaos modes
    if (this.roulette && this.round > 1) {
      const rng = hashSeed(this.seed, this.round, 77);
      const keys = Object.keys(MODS), pick = [];
      const count = 1 + (rng % 3 === 0 ? 1 : 0) + (rng % 7 === 0 ? 1 : 0);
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
    this.quietT = 0; this.otPhase = 0; this.cfgVersion = (this.cfgVersion || 0) + 1;
    this.world = new World({ cfg: this.cfg, seed: this.roundSeed, cols, rows, nTanks: this.n });
    this.streak = new Array(this.n).fill(0); this.lastKillT = new Array(this.n).fill(-9); this.roundKills = new Array(this.n).fill(0);
    this.meta = new Array(this.n).fill(null);
    this.lastHoldNote = new Array(this.n).fill(0);
    this.botSpecs = [];
    this.bots = [];
    for (let i = 0; i < this.n; i++) {
      if (i === 0 && !this.watch) { this.bots.push(null); continue; }
      const s = hashSeed(this.seed, this.round, i);
      const st = this.styles[i] || 'balanced';
      const params = { reactTicks: this.diff.delay, ...(this.n >= 4 ? LIGHT : {}), ...(STYLES[st] || {}), ...(this.flex ? STYLES.flex : {}) };
      this.bots.push(this.diff.brain === 'legacy' ? new LegacyBot(i, { seed: s }) : new Agent(i, params, s));
      if (this.diff.brain !== 'legacy') this.botSpecs.push({ i, params, seed: s });
    }
    this.queues = this.bots.map(() => []);
    this.over = 0; this.under = 0;
    if (this.quality) for (const b of this.bots) if (b && b.setQuality) b.setQuality(this.quality);
    this.near = new Array(this.n).fill(0);
    this.holding = new Array(this.n).fill(false);
    this.banner = null; this.bannerT = 0;
    this.mazeSent = false;
    this.lastNote = {};
  }

  // same kind of message from the same tank at most every few seconds
  noteOnce(key, text, who) {
    const now = this.world.time;
    this.lastNote = this.lastNote || {};
    if (this.lastNote[key] !== undefined && now - this.lastNote[key] < 4 && now >= this.lastNote[key]) return;
    this.lastNote[key] = now; this.note(text, who);
  }

  note(text, who = -1) { this.feed.push({ t: Date.now(), text, who }); if (this.feed.length > 40) this.feed.shift(); }

  // One simulation tick with the human's controls.
  // True when the next step needs the AIs to think (not between rounds).
  thinking() { return !this.banner; }

  // What helper workers need to mirror this tick (see aiworker.js).
  mirrorState() {
    const w = this.world;
    return {
      tick: w.tick, time: w.time, events: w.events, cfgVersion: this.cfgVersion, cfg: w.cfg,
      tanks: w.tanks.map(({ stats, ...t }) => t),
      projectiles: w.projectiles, powerups: w.powerups, mines: w.mines, beams: w.beams,
    };
  }

  // remote: actions computed by helper workers ({i: act}), or null to think here.
  // remoteMs: their wall time, used for the adaptive quality.
  step(input, remote = null, remoteMs = 0) {
    const w = this.world;
    if (this.banner) { if (--this.bannerT <= 0) this.newRound(); return; }
    const acts = [];
    const t0 = performance.now();
    for (let i = 0; i < this.n; i++) {
      if (i === 0 && !this.watch) { acts.push(input || {}); continue; }
      if (!w.tanks[i].alive) { acts.push({}); continue; }
      const a = (remote && remote[i]) || (remote && this.diff.brain !== 'legacy' ? {} : this.bots[i].act(w)) || {};
      const q = this.queues[i];
      q.push(a);
      // the planning AI has its reaction delay built into its perception
      // (reactTicks); the rookie bot's commands are delayed instead
      const delay = this.diff.brain === 'legacy' ? this.diff.delay : 0;
      acts.push(q.length > delay ? q.shift() : {});
    }
    this.adapt(remote ? remoteMs : performance.now() - t0);
    w.step(acts);
    this.events(w);
    this.overtime(w);
    if (w.over) {
      const win = w.winner;
      if (win !== null && win !== undefined) this.scores[win]++;
      this.banner = win === null || win === undefined ? (w.endReason === 'timeout' ? 'Time up: draw' : 'Everyone down: draw') : win === 0 && !this.watch ? 'You win the round' : `${this.name(win)} wins the round`;
      this.bannerT = BANNER_TICKS;
    }
  }

  // Keep the AIs inside the frame budget: average thinking time per tick
  // drives a quality level (0 full, 1 lighter, 2 lightest) with hysteresis.
  adapt(ms) {
    this.ema = this.ema === undefined ? ms : this.ema * 0.95 + ms * 0.05;
    let q = this.quality || 0;
    if (this.ema > 11 && q < 2 && ++this.over > 60) { q++; this.over = 0; }
    else if (this.ema < 4.5 && q > 0 && ++this.under > 300) { q--; this.under = 0; }
    if (this.ema <= 11) this.over = 0;
    if (this.ema >= 4.5) this.under = 0;
    if (q !== (this.quality || 0)) { this.quality = q; for (const b of this.bots) if (b && b.setQuality) b.setQuality(q); this.note(q ? 'Busy arena: AIs think lighter to stay smooth' : 'AIs back to full thinking', -1); }
  }

  // Overtime keeps watch rounds moving: after a long quiet spell the shells
  // speed up and reload faster, and later sudden death raises it again.
  overtime(w) {
    if (w.events.some((e) => e.type === 'kill')) this.quietT = w.time;
    const quiet = w.time - (this.quietT || 0);
    const phase = quiet >= 70 ? 2 : quiet >= 35 ? 1 : 0;
    if (phase <= (this.otPhase || 0)) return;
    this.otPhase = phase;
    const c = this.cfg;
    const k = phase === 1 ? { bulletSpeed: c.bulletSpeed * 1.2, fireCooldown: c.fireCooldown * 0.5 } : { bulletSpeed: c.bulletSpeed * 1.45, fireCooldown: c.fireCooldown * 0.35, maxBullets: c.maxBullets + 5 };
    w.cfg = makeConfig({ ...c, ...k });
    this.cfgVersion = (this.cfgVersion || 0) + 1;
    const text = phase === 1 ? 'OVERTIME: faster shells' : 'SUDDEN DEATH';
    this.note(text, -1);
    this.fx.push({ type: 'call', text, who: -1 });
  }

  // Tank with the most round wins (unique), or -1.
  leader() {
    let best = -1, n = 0;
    for (let i = 0; i < this.n; i++) if (best < 0 || this.scores[i] > this.scores[best]) { best = i; n = 1; } else if (this.scores[i] === this.scores[best]) n++;
    return n === 1 && this.scores[best] > 0 ? best : -1;
  }

  name(i) {
    if (this.watch) return `Tank ${i + 1}`;
    if (i > 0 && this.styles[i] && this.styles[i] !== 'balanced') return (this.n > 2 ? `AI ${i}` : 'AI') + ` (${STYLE_NAMES[this.styles[i]]})`;
    return i === 0 ? 'You' : this.n > 2 ? `AI ${i}` : 'AI';
  }

  // Turn simulator events into the highlight feed.
  events(w) {
    for (const e of w.events) {
      if (e.type === 'kill') {
        const by = e.killer, v = e.victim;
        this.fx.push({ type: 'kill', x: e.x, y: e.y, killer: by, victim: v, bounces: e.bounces || 0 });
        if (by === v) this.note(`${this.name(v)} hit by own ${label(e.kind)}`, v);
        else if (by >= 0) {
          const trick = e.bounces >= 2 ? ` (${e.bounces}-bounce trick shot)` : e.bounces === 1 ? ' off the wall' : '';
          this.note(`${this.name(by)} got ${this.name(v) === 'You' ? 'you' : this.name(v)} with a ${label(e.kind)}${trick}`, by);
          // streaks: kills in quick succession, and kills in one round
          const quick = w.time - this.lastKillT[by] < 4;
          this.lastKillT[by] = w.time;
          this.streak[by] = quick ? this.streak[by] + 1 : 1;
          const rk = ++this.roundKills[by];
          const call = this.streak[by] >= 2 ? ['', '', 'DOUBLE KILL', 'TRIPLE KILL', 'QUAD KILL', 'RAMPAGE', 'UNSTOPPABLE', 'LEGENDARY'][Math.min(7, this.streak[by])]
            : e.bounces >= 3 ? 'TRICK SHOT' : rk === 3 ? 'ON FIRE' : v === this.leader() ? 'TOP DOG DOWN' : '';
          if (call) { this.note(`${this.name(by)}: ${call.toLowerCase()}`, by); this.fx.push({ type: 'call', text: call, who: by }); }
        }
      } else if (e.type === 'pickup') this.note(`${this.name(e.tank)} picked up ${label(e.kind)}`, e.tank);
      else if (e.type === 'mineTrigger') this.note('A booby trap was triggered', -1);
    }
    for (let i = this.watch ? 0 : 1; i < this.n; i++) {
      const t = w.tanks[i];
      if (t.alive && w.time > 0.5 && t.stats.nearMisses > this.near[i]) this.noteOnce('near' + i, `${this.name(i)} dodged by a hair`, i);
      this.near[i] = t.stats.nearMisses;
      const b = this.bots[i], h = this.meta[i] ? !!this.meta[i].hold : !!(b && b.hold);
      if (h && !this.holding[i] && t.alive && (!this.lastHoldNote[i] || w.time - this.lastHoldNote[i] > 15)) { this.lastHoldNote[i] = w.time; this.note(`${this.name(i)} holds back: waiting for a gap in the storm`, i); }
      this.holding[i] = h;
    }
  }

  // Everything the page draws. Mines laid by computer tanks are hidden from
  // the human once armed, as in the original booby traps.
  snapshot(withThoughts) {
    const w = this.world, cfg = w.cfg, r1 = (v) => Math.round(v * 10) / 10;
    const s = {
      round: this.round, time: r1(w.time), scores: this.scores, n: this.n, banner: this.banner, watch: this.watch,
      names: w.tanks.map((_, i) => this.name(i)),
      styles: w.tanks.map((_, i) => (i === 0 && !this.watch ? '' : this.styles[i] || 'balanced')),
      tanks: w.tanks.map((t) => [r1(t.x), r1(t.y), Math.round(t.a * 1000) / 1000, t.alive ? 1 : 0, t.shieldT > 0 ? 1 : 0, t.weapon ? t.weapon.type : '', t.chargeT > 0 ? 1 : 0, t.rcId >= 0 ? 1 : 0, t.weapon && t.weapon.shots > 1 ? t.weapon.shots : 0]),
      p: w.projectiles.map((p) => [r1(p.x), r1(p.y), KIND[p.kind] ?? 0, p.owner]),
      u: w.powerups.map((b) => [b.x, b.y, b.type]),
      beams: w.beams.map((b) => ({ pts: b.pts, kind: b.kind || 'laser' })),
      mines: w.mines.filter((m) => this.watch || m.owner === 0 || m.trig >= 0 || w.time - m.t0 < cfg.mineArm).map((m) => [r1(m.x), r1(m.y), m.trig >= 0 ? 1 : 0]),
      feed: this.feed.slice(-8),
      chaos: this.activeMods.map((k) => MOD_NAMES[k] || k), q: this.quality || 0,
      fx: this.fx.splice(0),
    };
    if (!this.mazeSent) { s.maze = { w: w.maze.width, h: w.maze.height, walls: w.walls.map((q) => [q.x0, q.y0, q.x1, q.y1]), R: cfg.tankRadius }; this.mazeSent = true; }
    if (withThoughts) s.dbg = this.bots.map((b, i) => (!w.tanks[i].alive ? null : this.meta[i] && this.meta[i].dbg ? this.meta[i].dbg : b && b.debugFrame ? b.debugFrame() : null));
    if (this.banner) s.stats = w.tanks.map((t) => ({ shots: t.stats.shots, kills: t.stats.kills, near: t.stats.nearMisses, alive: Math.round(t.stats.timeAlive) }));
    return s;
  }
}

function label(kind) {
  return { bullet: 'shell', double: 'double-barrel shell', pellet: 'shotgun blast', missile: 'homing missile', gatling: 'gatling round', frag: 'frag bomb', shard: 'shrapnel', rc: 'RC missile', laser: 'laser', deathray: 'death ray', shotgun: 'shotgun', homing: 'homing missile', mine: 'booby traps', shield: 'shield' }[kind] || kind;
}
