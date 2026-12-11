export class GapPlanner {
  constructor(nav, cfg, { slice = 9, slices = 26, radius = 260, margin = 3 } = {}) {
    this.nav = nav;
    this.S = slice; this.T = slices; this.margin = margin;
    this.res = Math.max(nav.res, Math.floor((cfg.tankSpeed * slice * cfg.dt) / nav.res) * nav.res);
    this.half = Math.ceil(radius / this.res);
    this.W = 2 * this.half + 1;
    const n = this.W * this.W;
    this.pass = new Uint8Array(n);
    this.unsafe = Array.from({ length: slices + 1 }, () => new Uint8Array(n));
    this.reach = Array.from({ length: slices + 1 }, () => new Uint8Array(n));
    this.parent = Array.from({ length: slices + 1 }, () => new Int16Array(n));
  }

  plan(me, tracks, R, goalField) {
    const { nav, S, T, W, half, res } = this;
    const ox = Math.round(me.x / res) * res - half * res, oy = Math.round(me.y / res) * res - half * res;
    this.ox = ox; this.oy = oy;
    const n = W * W, pass = this.pass;
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
      const x = ox + i * res, y = oy + j * res;
      pass[j * W + i] = x > 0 && y > 0 && x < nav.nx * nav.res && y < nav.ny * nav.res && nav.pass[nav.node(x, y)] ? 1 : 0;
    }
    for (let s = 0; s <= T; s++) this.unsafe[s].fill(0);
    for (const t of tracks) {
      const rad = R + t.r + this.margin + res * 0.71;
      const end = Math.min(t.end, T * S);
      for (let k = Math.max(1, t.lethalFrom); k <= end; k++) {
        const s = Math.ceil(k / S);
        const x = t.xs[k], y = t.ys[k], rr = rad + t.grow * k;
        const i0 = Math.max(0, Math.floor((x - rr - ox) / res)), i1 = Math.min(W - 1, Math.ceil((x + rr - ox) / res));
        const j0 = Math.max(0, Math.floor((y - rr - oy) / res)), j1 = Math.min(W - 1, Math.ceil((y + rr - oy) / res));
        if (i0 > i1 || j0 > j1) continue;
        const u = this.unsafe[s], r2 = rr * rr;
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const dx = ox + i * res - x, dy = oy + j * res - y;
          if (dx * dx + dy * dy < r2) u[j * W + i] = 1;
        }
      }
    }
    const c0 = half * W + half;
    for (let s = 0; s <= T; s++) { this.reach[s].fill(0); }
    this.reach[0][c0] = 1;
    this.parent[0][c0] = c0;
    const score = (c) => {
      if (!goalField) return 0;
      const x = ox + (c % W) * res, y = oy + ((c / W) | 0) * res;
      const d = goalField[nav.node(x, y)];
      return d === undefined || !isFinite(d) ? 1e9 : d;
    };
    let best = c0, bestS = 0, bestD = score(c0);
    const d0 = bestD;
    for (let s = 0; s < T; s++) {
      const R0 = this.reach[s], R1 = this.reach[s + 1], P1 = this.parent[s + 1], U = this.unsafe[s + 1];
      let any = false;
      for (let c = 0; c < n; c++) {
        if (!R0[c]) continue;
        const ci = c % W, cj = (c / W) | 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const i = ci + di, j = cj + dj;
          if (i < 0 || j < 0 || i >= W || j >= W) continue;
          const c2 = j * W + i;
          if (R1[c2] || !pass[c2] || U[c2]) continue;
          if (c2 !== c && U[c]) continue;
          if (di && dj && (!pass[cj * W + i] || !pass[j * W + ci])) continue;
          R1[c2] = 1; P1[c2] = c; any = true;
          const d = score(c2);
          if (d < bestD - 0.5) { bestD = d; best = c2; bestS = s + 1; }
        }
      }
      if (!any) { this.deadAt = s + 1; break; }
    }
    const cells = new Int16Array(bestS + 1);
    let c = best;
    for (let s = bestS; s >= 0; s--) { cells[s] = c; c = this.parent[s][c]; }
    const at = (s) => { const cc = cells[Math.min(s, bestS)]; return [ox + (cc % W) * res, oy + ((cc / W) | 0) * res]; };
    let wait = 0;
    while (wait < bestS && cells[wait + 1] === c0) wait++;
    return { progress: d0 - bestD, slices: bestS, wait: wait * S, at, S };
  }
}
