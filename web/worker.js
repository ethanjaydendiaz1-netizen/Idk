// Runs the match off the page's thread so the AI's planning never stalls
// drawing. Messages in: {type:'start', opts} | {type:'input', input:{drive,turn,hold}} | {type:'fire'} |
// {type:'pause', paused} | {type:'thoughts', on} | {type:'speed', speed} | {type:'slowmo', on}.
// Out: snapshots.
//
// With three or more computer tanks the AIs think in parallel: helper
// workers (one per spare CPU core, up to four) each run a share of the tanks
// on a mirror of the world, so a big free-for-all uses several cores instead
// of one. If helpers cannot start, everything runs here as before.
import { Match } from './engine.js';

let match = null, inputs = [], paused = false, thoughts = false, speed = 1, slowmo = false;
const fires = new Set();
let lastErr = null;
let last = 0, acc = 0, timer = 0, busy = false, slowUntil = 0;
const DT = 1000 / 60;

// ---- helper pool --------------------------------------------------------
const pool = { ws: [], dead: false, round: null, seq: 0 };
function poolSize() {
  const cores = (self.navigator && navigator.hardwareConcurrency) || 2;
  return Math.max(0, Math.min(4, cores - 1));
}
function ensurePool() {
  if (pool.dead || pool.ws.length) return pool.ws.length > 0;
  const k = poolSize();
  if (k < 1) { pool.dead = true; return false; }
  try {
    for (let i = 0; i < k; i++) {
      const w = new Worker(new URL('./aiworker.js', import.meta.url), { type: 'module' });
      w.onerror = () => { pool.dead = true; };
      pool.ws.push(w);
    }
  } catch (err) { pool.dead = true; pool.ws = []; return false; }
  return true;
}
const usePool = () => match && !noPool && match.botSpecs.length >= 3 && ensurePool() && !pool.dead;
let noPool = false;

function think() {
  const key = match.seed + ':' + match.round;
  const ws = pool.ws;
  if (pool.round !== key) {
    pool.round = key;
    const [cols, rows] = [match.world.maze.cols, match.world.maze.rows];
    ws.forEach((w, j) => w.postMessage({
      type: 'round', key, cfg: { ...match.world.cfg }, seed: match.roundSeed, cols, rows, n: match.n, teams: match.teams || null,
      bots: match.botSpecs.filter((_, idx) => idx % ws.length === j),
    }));
  }
  const id = ++pool.seq, st = match.mirrorState(), t0 = performance.now();
  return new Promise((resolve) => {
    const acts = {};
    let pending = ws.length;
    const timeout = setTimeout(() => { pool.dead = true; resolve(null); }, 3000); // a stuck helper: fall back
    ws.forEach((w) => {
      w.onmessage = (e) => {
        if (e.data.id !== id) return;
        for (const [i, a, meta] of e.data.acts) { acts[i] = a; match.meta[i] = meta; }
        if (e.data.err) lastErr = e.data.err;
        if (--pending === 0) { clearTimeout(timeout); resolve({ acts, ms: performance.now() - t0 }); }
      };
      w.postMessage({ type: 'tick', id, st, q: match.quality || 0, thoughts });
    });
  });
}

// controls for every local seat (gatling fires while the key is held)
function seatInputs() {
  const out = [];
  for (let i = 0; i < match.humans; i++) {
    const inp = inputs[i] || {}, t = match.world.tanks[i], g = t.weapon && t.weapon.type === 'gatling';
    out.push({ drive: inp.drive, turn: inp.turn, fire: fires.has(i) || (inp.hold && g) });
  }
  return out;
}

async function stepOnce() {
  const inp = seatInputs();
  fires.clear();
  if (match.thinking() && usePool()) {
    const m = match, r = await think();
    if (m !== match) return; // a new match started meanwhile
    if (r) { match.step(inp, r.acts, r.ms); return; }
  }
  match.step(inp);
}

async function loop() {
  timer = 0;
  if (busy) return;
  busy = true;
  const now = performance.now();
  acc += Math.min(now - last, 100); last = now;
  if (match && !paused) {
    const sp = speed * (now < slowUntil ? 0.3 : 1);
    let n = 0;
    // Never build a backlog: if the AIs cannot keep up, the game slows down
    // smoothly instead of freezing to catch up in bursts.
    if (acc > 3 * DT / sp) acc = 3 * DT / sp;
    const t0 = performance.now();
    while (match && acc >= DT / sp && n < 4 * Math.max(1, sp) && (n === 0 || performance.now() - t0 < 12)) {
      await stepOnce();
      acc -= DT / sp; n++;
    }
    if (n && match) {
      const s = match.snapshot(thoughts);
      if (lastErr) { s.err = lastErr; lastErr = null; }
      s.par = pool.ws.length && !pool.dead && usePool() ? pool.ws.length : 0; // helpers thinking in parallel
      if (slowmo && s.fx && s.fx.some((f) => f.type === 'kill')) slowUntil = performance.now() + 900;
      postMessage(s);
    }
  } else acc = 0;
  busy = false;
  timer = setTimeout(loop, 4);
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') {
    noPool = !!m.opts.noPool;
    match = new Match(m.opts); paused = false; last = performance.now(); acc = 0; pool.round = null; slowUntil = 0;
    postMessage(match.snapshot(thoughts));
    if (!timer && !busy) loop();
  } else if (m.type === 'input') inputs = m.inputs || [m.input];
  else if (m.type === 'fire') fires.add(m.seat || 0);
  else if (m.type === 'view') { if (match) match.view = m.i; }
  else if (m.type === 'pause') paused = m.paused;
  else if (m.type === 'thoughts') thoughts = m.on;
  else if (m.type === 'speed') speed = m.speed;
  else if (m.type === 'slowmo') slowmo = m.on;
};
