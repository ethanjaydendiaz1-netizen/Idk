// Self-play trainer. Mutates one setting at a time (a multiplier on every bot's own value, or a fixed value)
// and keeps it only if the candidate beats the current best twice on fresh seeds.
// Score of a batch = (kills - deaths) of the candidate's seats minus the same for the best's seats.
// State: tools/train-state.json (resumable). Log: tools/train-log.txt.
// Usage: node tools/train.mjs [hours]   Runs 4 match processes at a time.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const STATE = join(here, 'train-state.json'), LOG = join(here, 'train-log.txt');
const HOURS = +(process.argv[2] || 20), PROCS = +(process.env.PROCS || 4), PER = +(process.env.PER || 8);
const MODS = ['', 'frenzy', 'fast', 'roulette'];

// Dodging, spacing, aiming and firing settings. Nothing that buys skill with more search (no lag creep).
const MUL = ['comfort', 'safety', 'wClear', 'wHeat', 'wEscape', 'fireBase', 'fireThr', 'kbStrike', 'phantomCost', 'standoff',
  'minStandoff', 'wRam', 'ramDist', 'pbDist', 'wPB', 'duelHeat', 'wExposureAttack', 'wExposureRetreat', 'wGoal', 'wPress',
  'wClutter', 'minAimScore', 'revengeThr', 'wBump', 'wTail', 'wAim', 'rotPenalty', 'pressureDelay', 'wOpen', 'wSpace',
  'spaceDist', 'tooCloseCost', 'wBlastDanger', 'wSched', 'retreatDist'];
const FACTORS = [0.7, 0.85, 1.2, 1.4];
const SET = { trapAim: [0, 1, 2], kbDelay: [6, 8, 12, 14], phantomMax: [1, 2], kbEvery: [4, 8] };

const st = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { best: { mul: {}, set: {} }, seed: 1, tried: 0, accepted: [], rejected: 0 };
const save = () => writeFileSync(STATE, JSON.stringify(st, null, 1));
const log = (s) => { const line = new Date().toISOString().slice(0, 16) + ' ' + s; appendFileSync(LOG, line + '\n'); console.log(line); };

function run1(a, b, seeds) {
  return new Promise((res) => {
    const p = spawn(process.execPath, [join(here, 'train-run.mjs'), JSON.stringify({ a, b, seeds, mods: MODS, secs: 60 })]);
    let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', () => {});
    p.on('close', () => { try { res(JSON.parse(out.trim().split('\n').pop())); } catch { res(null); } });
  });
}
async function batch(a, b) {
  const jobs = [];
  for (let i = 0; i < PROCS; i++) { const seeds = []; for (let j = 0; j < PER; j++) seeds.push(st.seed++); jobs.push(run1(a, b, seeds)); }
  const rs = (await Promise.all(jobs)).filter(Boolean);
  const T = { a: { k: 0, d: 0, own: 0 }, b: { k: 0, d: 0, own: 0 } };
  for (const r of rs) for (const s of ['a', 'b']) for (const f of ['k', 'd', 'own']) T[s][f] += r[s][f];
  return { T, score: (T.a.k - T.a.d) - (T.b.k - T.b.d) };
}
const merge = (best, d) => ({ mul: { ...best.mul, ...(d.mul ? Object.fromEntries(Object.entries(d.mul).map(([k, f]) => [k, +((best.mul[k] || 1) * f).toFixed(4)])) : {}) }, set: { ...best.set, ...(d.set || {}) } });
const fmt = (T) => `${T.a.k}/${T.a.d} vs ${T.b.k}/${T.b.d}`;

const end = Date.now() + HOURS * 3600e3;
log(`start: ${HOURS} h, ${PROCS}x${PER} matches per stage, best ${JSON.stringify(st.best)}`);
while (Date.now() < end) {
  let d;
  if (Math.random() < 0.2) { const k = Object.keys(SET)[Math.floor(Math.random() * Object.keys(SET).length)]; const opts = SET[k].filter((v) => v !== st.best.set[k]); d = { set: { [k]: opts[Math.floor(Math.random() * opts.length)] } }; }
  else { const k = MUL[Math.floor(Math.random() * MUL.length)]; d = { mul: { [k]: FACTORS[Math.floor(Math.random() * FACTORS.length)] } }; }
  const cand = merge(st.best, d);
  st.tried++;
  const s1 = await batch(cand, st.best);
  if (s1.score <= 8) { st.rejected++; save(); log(`try ${st.tried} ${JSON.stringify(d)} stage1 ${s1.score} (${fmt(s1.T)}) rejected`); continue; }
  const s2 = await batch(cand, st.best);
  const tot = s1.score + s2.score;
  // Third look before keeping it: noise is large (a few kills per match), so a change has to win three times.
  const s3 = s2.score > 0 && tot > 18 ? await batch(cand, st.best) : null;
  // Final gate: the new best must also beat the ORIGINAL settings on 64 fresh matches. Lucky streaks over many
  // tries pass three batches against the current best surprisingly often; this catches them.
  let gate = null;
  if (s3 && s3.score > 0 && tot + s3.score > 28) { const g1 = await batch(cand, { mul: {}, set: {} }), g2 = await batch(cand, { mul: {}, set: {} }); gate = { score: g1.score + g2.score, T: [g1.T, g2.T] }; }
  if (gate && gate.score > 0) {
    st.best = cand; st.accepted.push({ d, s1: s1.score, s2: s2.score, s3: s3.score, at: st.tried }); save();
    log(`try ${st.tried} ${JSON.stringify(d)} ACCEPTED ${s1.score}+${s2.score}+${s3.score}, vs original +${gate.score} (${fmt(s1.T)}; ${fmt(s2.T)}; ${fmt(s3.T)}) -> best ${JSON.stringify(st.best)}`);
    if (st.accepted.length % 4 === 0) {
      const v1 = await batch(st.best, { mul: {}, set: {} }), v2 = await batch(st.best, { mul: {}, set: {} });
      log(`VALIDATE trained vs original (32 matches): ${v1.score + v2.score} (${fmt(v1.T)}; ${fmt(v2.T)})`);
    }
  } else { st.rejected++; save(); log(`try ${st.tried} ${JSON.stringify(d)} stage1 ${s1.score} stage2 ${s2.score} (${fmt(s2.T)}) rejected${s3 ? ' at stage3 ' + s3.score : ''}${gate ? ' at the original-settings gate ' + gate.score : ''}`); }
}
log('done');
