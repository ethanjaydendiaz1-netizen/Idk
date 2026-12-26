// One training batch: self-play matches, half the seats patched with A, half with B.
// Usage: node tools/train-run.mjs '<json>'  with { a: patch, b: patch, seeds: [...], mods: [...], secs, tanks }
// A patch is { mul: { key: factor }, set: { key: value } }. mul scales each bot's own value (personalities keep
// their character); set replaces it. Prints one JSON line: kills, deaths and own-shell deaths per side.
import { Match, MOD_NAMES } from '../web/engine.js';
const MAXED = { bulletSpeed: 340, maxBullets: 40, fireCooldown: 0.01, bulletLife: 20, tankSpeed: 170, tankTurnRate: 8 };

const job = JSON.parse(process.argv[2]);
const ALL = ['balanced', 'attack', 'defense', 'sniper', 'trapper', 'ambusher', 'collector', 'trickster', 'hunter', 'vulture', 'ghost', 'flexer'];

function apply(P, patch) {
  if (!patch) return;
  for (const [k, f] of Object.entries(patch.mul || {})) {
    if (typeof P[k] === 'number') P[k] *= f;
    else if (Array.isArray(P[k]) && P[k].every((x) => typeof x === 'number')) P[k] = P[k].map((x) => x * f);
  }
  for (const [k, v] of Object.entries(patch.set || {})) P[k] = v;
}

let side = 0;
const _nr = Match.prototype.newRound;
Match.prototype.newRound = function () {
  _nr.call(this);
  this.bots.forEach((b, i) => { if (b) apply(b.P, (i % 2) === side ? job.a : job.b); });
};

const R = { a: { k: 0, d: 0, own: 0 }, b: { k: 0, d: 0, own: 0 } };
const tanks = job.tanks || 8, secs = job.secs || 60;
for (const seed of job.seeds) {
  side = seed % 2;
  const pick = [];
  for (let i = 0; i < tanks / 2; i++) pick.push(ALL[(seed * 5 + i * 3) % ALL.length]);
  const styles = []; for (const s of pick) styles.push(s, s);
  const mods = job.mods[seed % job.mods.length];
  // 'maxed' = every chaos mod on and the custom rules at their limits.
  const m = new Match({ watch: true, tanks, mods: mods === 'maxed' ? Object.keys(MOD_NAMES) : mods === 'roulette' ? [] : mods ? mods.split('+') : [], roulette: mods === 'roulette', custom: mods === 'maxed' ? MAXED : {}, seed: 90000 + seed * 13, difficulty: job.difficulty || 'insane', styles });
  for (let i = 0; i < 60 * secs; i++) {
    m.step([]); m.fx.length = 0;
    if (m.banner) continue;
    for (const e of m.world.events) if (e.type === 'kill') {
      const g = (t) => ((t % 2) === side ? 'a' : 'b');
      R[g(e.victim)].d++;
      if (e.killer === e.victim) R[g(e.victim)].own++;
      else if (e.killer >= 0) R[g(e.killer)].k++;
    }
  }
}
console.log(JSON.stringify(R));
