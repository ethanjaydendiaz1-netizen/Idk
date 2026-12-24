import { wallClearance } from '../../sim/geometry.js';

export class NavGrid {
  constructor(maze, cfg, res = 6) {
    this.maze = maze;
    this.res = res;
    this.nx = Math.ceil(maze.width / res);
    this.ny = Math.ceil(maze.height / res);
    const N = this.nx * this.ny;
    this.clear = new Float32Array(N);
    this.pass = new Uint8Array(N);
    const R = cfg.tankRadius, reach = R + res * 0.75 + 2;
    // Walls bucketed by area: each cell only looks at walls that can matter to it. Clearance is capped at CAP
    // (it only decides whether a tank fits, and picks the roomiest nearby cell), so far walls never count.
    const CAP = 64, B = 48, bx = Math.ceil(maze.width / B) + 1, by = Math.ceil(maze.height / B) + 1;
    const buckets = Array.from({ length: bx * by }, () => []);
    for (const w of maze.walls) {
      const i0 = Math.max(0, Math.floor((w.x0 - CAP) / B)), i1 = Math.min(bx - 1, Math.floor((w.x1 + CAP) / B));
      const j0 = Math.max(0, Math.floor((w.y0 - CAP) / B)), j1 = Math.min(by - 1, Math.floor((w.y1 + CAP) / B));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) buckets[j * bx + i].push(w);
    }
    this.near = new Array(N);
    const EMPTY = [];
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) {
      const k = j * this.nx + i, cx = (i + 0.5) * res, cy = (j + 0.5) * res;
      const ws = buckets[Math.min(by - 1, Math.floor(cy / B)) * bx + Math.min(bx - 1, Math.floor(cx / B))];
      let best = CAP * CAP, list = null;
      for (let q = 0; q < ws.length; q++) {
        const w = ws[q], qx = cx < w.x0 ? w.x0 : cx > w.x1 ? w.x1 : cx, qy = cy < w.y0 ? w.y0 : cy > w.y1 ? w.y1 : cy;
        const d2 = (cx - qx) ** 2 + (cy - qy) ** 2;
        if (d2 < best) best = d2;
        if (d2 < reach * reach) (list || (list = [])).push(w);
      }
      const c = Math.sqrt(best);
      this.clear[k] = c;
      this.pass[k] = c >= R + 0.5 ? 1 : 0;
      this.near[k] = list || EMPTY;
    }
    // Openness: passable cells in a (2rad+1)^2 box, from a summed-area table.
    this.open = new Float32Array(N);
    const rad = Math.ceil(30 / res), W1 = this.nx + 1, sat = new Int32Array(W1 * (this.ny + 1));
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) sat[(j + 1) * W1 + i + 1] = this.pass[j * this.nx + i] + sat[j * W1 + i + 1] + sat[(j + 1) * W1 + i] - sat[j * W1 + i];
    let maxOpen = 1;
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) {
      const a0 = Math.max(0, i - rad), a1 = Math.min(this.nx - 1, i + rad) + 1, b0 = Math.max(0, j - rad), b1 = Math.min(this.ny - 1, j + rad) + 1;
      const n = sat[b1 * W1 + a1] - sat[b0 * W1 + a1] - sat[b1 * W1 + a0] + sat[b0 * W1 + a0];
      this.open[j * this.nx + i] = n;
      if (n > maxOpen) maxOpen = n;
    }
    for (let k = 0; k < N; k++) this.open[k] /= maxOpen;
    this.heap = new Int32Array(N * 8 + 16);
    this.heapKey = new Float32Array(N * 8 + 16);
  }

  node(x, y) {
    const i = Math.min(this.nx - 1, Math.max(0, Math.floor(x / this.res)));
    const j = Math.min(this.ny - 1, Math.max(0, Math.floor(y / this.res)));
    return j * this.nx + i;
  }

  wallsNear(x, y) { return this.near[this.node(x, y)]; }
  opennessAt(x, y) { return this.open[this.node(x, y)]; }

  // Fields are shared read-only between bots on the same maze: same source cells, same field. Most goals
  // (an opponent's spot, a box, a hold spot) repeat within a few ticks, so this removes most rebuilds.
  field(sources, maxDist = Infinity) {
    let key = maxDist + ':';
    for (const s of sources) key += this.node(s.x, s.y) + ',' + (s.c || 0) + ';';
    const fc = this.fcache || (this.fcache = new Map());
    let f = fc.get(key);
    if (f) { fc.delete(key); fc.set(key, f); return f; }
    f = this.buildField(sources, maxDist);
    fc.set(key, f);
    if (fc.size > 96) fc.delete(fc.keys().next().value);
    return f;
  }

  buildField(sources, maxDist = Infinity) {
    const N = this.nx * this.ny, nx = this.nx;
    const dist = new Float32Array(N).fill(Infinity);
    const H = this.heap, K = this.heapKey;
    let size = 0;
    const push = (k, d) => {
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (K[p] <= d) break;
        H[i] = H[p]; K[i] = K[p]; i = p;
      }
      H[i] = k; K[i] = d;
    };
    const pop = () => {
      const top = H[0];
      const lastK = K[--size], last = H[size];
      let i = 0;
      while (true) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && K[c + 1] < K[c]) c++;
        if (K[c] >= lastK) break;
        H[i] = H[c]; K[i] = K[c]; i = c;
      }
      H[i] = last; K[i] = lastK;
      return top;
    };
    for (const s of sources) {
      let k = this.node(s.x, s.y);
      if (!this.pass[k]) k = this.nearestPassable(k);
      if (k < 0) continue;
      const d = s.c || 0;
      if (d < dist[k]) { dist[k] = d; push(k, d); }
    }
    const r = this.res, rd = r * Math.SQRT2;
    while (size > 0) {
      const dk = K[0];
      const k = pop();
      if (dk > dist[k]) continue;
      if (dk > maxDist) break;
      const i = k % nx, j = (k / nx) | 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= nx || b >= this.ny) continue;
        const n = b * nx + a;
        if (!this.pass[n]) continue;
        if (di && dj && (!this.pass[j * nx + a] || !this.pass[b * nx + i])) continue;
        const nd = dk + (di && dj ? rd : r);
        if (nd < dist[n]) { dist[n] = nd; push(n, nd); }
      }
    }
    return dist;
  }

  nearestPassable(k) {
    const i0 = k % this.nx, j0 = (k / this.nx) | 0;
    for (let rad = 1; rad < 6; rad++) {
      let best = -1, bc = -1;
      for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
        const a = i0 + di, b = j0 + dj;
        if (a < 0 || b < 0 || a >= this.nx || b >= this.ny) continue;
        const n = b * this.nx + a;
        if (this.pass[n] && this.clear[n] > bc) { bc = this.clear[n]; best = n; }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  at(field, x, y) {
    const k = this.node(x, y);
    const v = field[k];
    if (v !== Infinity) return v;
    const i0 = k % this.nx, j0 = (k / this.nx) | 0;
    let best = Infinity;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a = i0 + di, b = j0 + dj;
      if (a < 0 || b < 0 || a >= this.nx || b >= this.ny) continue;
      const w = field[b * this.nx + a];
      if (w + this.res < best) best = w + this.res;
    }
    return best === Infinity ? 1e4 : best;
  }
}
