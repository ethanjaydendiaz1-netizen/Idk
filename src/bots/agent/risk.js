// Learned danger: "if my plan leaves me here, how likely am I to be dead within ~1.5 s?"
// Trained offline from self-play (tools/learn-risk.mjs): every think records the planned end position's features
// and whether the bot actually died soon after. The planner adds wLearn * risk when it compares escape routes.
import { RISK_MODEL } from './risk-model.js';
import { segmentClear } from '../../sim/geometry.js';

export const RISK_FEATURES = 16;

// Features of position (x, y) at plan tick k, from the planner's predicted shell positions.
export function riskFeatures(pl, x, y, k, nav, out = new Float64Array(RISK_FEATURES)) {
  const cfg = pl.cfg;
  let n40 = 0, n80 = 0, n140 = 0, n220 = 0, minD = 300, closing = 0, fast = 0, later15 = 0, later30 = 0;
  const L = pl.active[Math.min(k, pl.HL)] || [];
  for (let i = 0; i < L.length; i++) {
    const t = L[i];
    if (k > t.end || k < t.lethalFrom || t.soft) continue;
    const dx = t.xs[k] - x, dy = t.ys[k] - y, d = Math.sqrt(dx * dx + dy * dy) - t.r;
    if (d < minD) minD = d;
    if (d < 40) n40++; if (d < 80) n80++; if (d < 140) n140++; if (d < 220) n220++;
    if (d < 160) {
      const vx = t.xs[k] - t.xs[k - 1], vy = t.ys[k] - t.ys[k - 1];
      if (dx * vx + dy * vy < 0) { closing++; if ((vx * dx + vy * dy) / (d + 1e-3) < -4) fast++; }
    }
  }
  for (const [dk, add] of [[15, 0], [30, 1]]) {
    const kk = Math.min(k + dk, pl.HL), M = pl.active[kk] || [];
    let n = 0;
    for (let i = 0; i < M.length; i++) {
      const t = M[i];
      if (kk > t.end || kk < t.lethalFrom || t.soft) continue;
      const dx = t.xs[kk] - x, dy = t.ys[kk] - y;
      if (dx * dx + dy * dy < 90 * 90) n++;
    }
    if (add) later30 = n; else later15 = n;
  }
  out[0] = Math.min(n40, 4) / 2; out[1] = Math.min(n80, 8) / 4; out[2] = Math.min(n140, 14) / 7; out[3] = Math.min(n220, 24) / 12;
  out[4] = Math.min(minD, 300) / 100; out[5] = Math.min(closing, 8) / 4; out[6] = Math.min(fast, 6) / 3;
  out[7] = Math.min(later15, 8) / 4; out[8] = Math.min(later30, 8) / 4;
  out[9] = nav ? nav.opennessAt(x, y) : 0.5;
  out[10] = Math.min(3, (cfg.bulletSpeed || 175) / Math.max(30, cfg.tankSpeed || 80)) / 2;
  out[11] = Math.log1p(L.length) / 3;
  // Enemy tanks that could fire a fresh shot: nearest armed foe, foes with a clear line, barrels pointed here.
  let fd = 400, los = 0, aimed = 0, near = 0;
  const foes = pl.foes;
  if (foes) for (let i = 0; i < foes.length; i++) {
    const e = foes[i], dx = x - e.x, dy = y - e.y, d = Math.sqrt(dx * dx + dy * dy);
    if (d < fd) fd = d;
    if (d < 180) near++;
    if (d < 320 && segmentClear(e.x, e.y, x, y, pl.walls, 1)) { los++; if (Math.cos(e.a - Math.atan2(dy, dx)) > 0.9) aimed++; }
  }
  out[12] = Math.min(fd, 400) / 200; out[13] = Math.min(los, 4) / 2; out[14] = Math.min(aimed, 3); out[15] = Math.min(near, 3);
  return out;
}

// Small MLP: RISK_FEATURES -> hidden (tanh) -> 1 (sigmoid).
export function riskPredict(f, m = RISK_MODEL) {
  if (!m || m.mu.length !== f.length) return 0;
  const { w1, b1, w2, b2, mu, sd } = m, H = b1.length, F = f.length;
  let z = b2;
  for (let h = 0; h < H; h++) {
    let a = b1[h];
    for (let j = 0; j < F; j++) a += w1[h * F + j] * ((f[j] - mu[j]) / sd[j]);
    z += w2[h] * Math.tanh(a);
  }
  return 1 / (1 + Math.exp(-z));
}
