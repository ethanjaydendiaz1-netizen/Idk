// Controlled dodge scenarios: K projectiles that WILL pass through the bot's
// current position (direct and ricochet shots), released at once. A dummy
// opponent sits far away and does nothing. Success = alive after 4 s.
//   node bench/scenarios.js --bots agent,legacy,defensive,random,stationary --n 200 --k 1,3,6,10
import { World } from '../src/sim/world.js';
import { makeConfig } from '../src/sim/config.js';
import { Rng, hashSeed } from '../src/sim/rng.js';
import { segmentClear } from '../src/sim/geometry.js';
import { traceProjectile } from '../src/bots/common.js';
import { makeBot } from './match.js';
import { wilson } from './run.js';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

// Build a storm: returns World with K threatening projectiles around tank 0.
export function makeStorm(seed, K, { cols = 7, rows = 5, ricochetFrac = 0.5 } = {}) {
  const cfg = makeConfig({ powerups: false });
  const w = new World({ cfg, seed, cols, rows, nTanks: 2 });
  const rng = new Rng(hashSeed('storm', seed, K));
  const me = w.tanks[0], R = cfg.tankRadius;
  // dummy far away
  const m = w.maze, D = m.cellDist(), mc = m.cellOf(me.x, me.y);
  let far = 0;
  for (let c = 0; c < m.nCells; c++) if (D[mc][c] > D[mc][far]) far = c;
  const fc = m.center(far); w.placeTank(1, fc.x, fc.y, 0);
  let made = 0;
  for (let tries = 0; made < K && tries < 400; tries++) {
    // random free spawn spot 70–260 units away
    const c = m.center(rng.int(m.nCells));
    const sx = c.x + rng.range(-18, 18), sy = c.y + rng.range(-18, 18);
    const dist = Math.hypot(sx - me.x, sy - me.y);
    if (dist < 70 || dist > 260) continue;
    const wantBounce = rng.next() < ricochetFrac;
    const options = [];
    for (let i = 0; i < 360; i++) {
      const ang = (i / 360) * 2 * Math.PI;
      // trace from the spot (no muzzle offset: treat spot as the bullet start)
      const segs = traceProjectile(w.walls, sx, sy, ang, cfg.bulletSpeed, cfg.bulletRadius, 2.5, { ...cfg, tankRadius: -cfg.bulletRadius - 1 });
      for (const s of segs) {
        const dx = s[2] - s[0], dy = s[3] - s[1];
        const L = dx * dx + dy * dy;
        let u = L ? ((me.x - s[0]) * dx + (me.y - s[1]) * dy) / L : 0;
        u = Math.max(0, Math.min(1, u));
        if (Math.hypot(s[0] + u * dx - me.x, s[1] + u * dy - me.y) < R * 0.6) {
          const t = s[4] + u * (s[5] - s[4]);
          if (t > 0.35) options.push({ ang, bounce: s[6] > 0, t });
          break;
        }
      }
    }
    const pool = options.filter((o) => o.bounce === wantBounce);
    const use = pool.length ? pool : options;
    if (!use.length) continue;
    const o = use[rng.int(use.length)];
    w.addProjectile({ x: sx, y: sy, vx: Math.cos(o.ang) * cfg.bulletSpeed, vy: Math.sin(o.ang) * cfg.bulletSpeed, owner: -1, life: rng.range(3, 6), armed: true });
    made++;
  }
  return w;
}

// Hallway storm: K bullets in random directions filling the corridors on the
// route between the bot and its (passive) opponent — the "20-bullet spray down
// the hallway" situation. Some gaps are too small to pass: the right answer is
// to wait for an opening rather than push through.
export function makeHallway(seed, K, { cols = 7, rows = 5 } = {}) {
  const cfg = makeConfig({ powerups: false, extraOpenings: 0.1 });
  const w = new World({ cfg, seed, cols, rows, nTanks: 2 });
  const rng = new Rng(hashSeed('hall', seed, K));
  const me = w.tanks[0], m = w.maze, D = m.cellDist(), mc = m.cellOf(me.x, me.y);
  let far = 0;
  for (let c = 0; c < m.nCells; c++) if (D[mc][c] > D[mc][far]) far = c;
  const fc = m.center(far); w.placeTank(1, fc.x, fc.y, 0);
  const path = m.path(mc, far).slice(2, 6);
  const h = cfg.cellSize / 2 - cfg.wallHalf - 4;
  for (let made = 0, tries = 0; made < K && tries < 500; tries++) {
    const c = m.center(path[rng.int(path.length)]);
    const x = c.x + rng.range(-h, h), y = c.y + rng.range(-h, h);
    if (Math.hypot(x - me.x, y - me.y) < 90) continue;
    const a = rng.range(0, 2 * Math.PI);
    w.addProjectile({ x, y, vx: Math.cos(a) * cfg.bulletSpeed, vy: Math.sin(a) * cfg.bulletSpeed, owner: -1, life: rng.range(4, 7), armed: true });
    made++;
  }
  return w;
}

export function runStorm(botSpec, seed, K, kind = 'storm') {
  const w = kind === 'hallway' ? makeHallway(seed, K) : makeStorm(seed, K);
  const bot = makeBot(botSpec, 0, hashSeed(seed, 'bot'));
  const lat = [];
  const steps = Math.round((kind === 'hallway' ? 6 : 4) / w.cfg.dt);
  let moved = 0;
  for (let k = 0; k < steps && w.tanks[0].alive; k++) {
    const t0 = performance.now();
    const a = bot.act(w) || {};
    lat.push(performance.now() - t0);
    if (a.fire) a.fire = false; // pure dodging test
    if (a.drive) moved++;
    w.step([a, {}]);
    w.over = false; // ignore round logic
  }
  return { alive: w.tanks[0].alive, threats: K, latMax: Math.max(...lat), latMean: lat.reduce((s, v) => s + v, 0) / lat.length, moveFrac: moved / steps };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, a) => (i % 2 ? acc : [...acc, [v.replace(/^--/, ''), a[i + 1]]]), []));
  const bots = (args.bots || 'agent,legacy,defensive,random,stationary').split(',');
  const n = +(args.n || 100), Ks = (args.k || '1,3,6,10').split(',').map(Number), kind = args.kind || 'storm';
  console.log(`Dodge scenarios (${kind}): ${n} storms per K; success = survive ${kind === "hallway" ? 6 : 4} s (95% CI)`);
  console.log('bot'.padEnd(12) + Ks.map((k) => `K=${k}`.padStart(18)).join('') + '   lat mean/max');
  for (const b of bots) {
    let row = b.padEnd(12), lm = 0, lx = 0, cnt = 0;
    for (const K of Ks) {
      let ok = 0;
      for (let s = 0; s < n; s++) {
        const r = runStorm(b, 5000 + s, K, kind);
        if (r.alive) ok++;
        lm += r.latMean; lx = Math.max(lx, r.latMax); cnt++;
      }
      const [lo, hi] = wilson(ok, n);
      row += `${(100 * ok / n).toFixed(1)}% [${(100 * lo).toFixed(0)}-${(100 * hi).toFixed(0)}]`.padStart(18);
    }
    console.log(row + `   ${(lm / cnt).toFixed(2)}/${lx.toFixed(1)}ms`);
  }
}
