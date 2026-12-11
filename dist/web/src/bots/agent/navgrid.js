// Fine navigation grid over the maze: wall clearance per node, passability for
// the tank, openness (escape room), and Dijkstra distance fields that respect
// walls. Built once per round; distance fields are cheap enough to rebuild a
// few times a second.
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
    const R = cfg.tankRadius;
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) {
      const k = j * this.nx + i;
      const c = wallClearance((i + 0.5) * res, (j + 0.5) * res, maze.walls);
      this.clear[k] = c;
      this.pass[k] = c >= R + 0.5 ? 1 : 0;
    }
    // Openness: passable nodes within a radius (how much room to manoeuvre).
    this.open = new Float32Array(N);
    const rad = Math.ceil(30 / res);
    let maxOpen = 1;
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) {
      let n = 0;
      for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
        const a = i + di, b = j + dj;
        if (a >= 0 && b >= 0 && a < this.nx && b < this.ny && this.pass[b * this.nx + a]) n++;
      }
      this.open[j * this.nx + i] = n;
      if (n > maxOpen) maxOpen = n;
    }
    for (let k = 0; k < N; k++) this.open[k] /= maxOpen;
    // Walls a tank whose centre lies in each node could touch (exact superset:
    // node half-diagonal + tank radius + one tick of motion).
    const reach = R + res * 0.75 + 2;
    this.near = new Array(N);
    const EMPTY = [];
    for (let k = 0; k < N; k++) {
      const cx = ((k % this.nx) + 0.5) * res, cy = (((k / this.nx) | 0) + 0.5) * res;
      let list = null;
      for (const w of maze.walls) {
        const qx = cx < w.x0 ? w.x0 : cx > w.x1 ? w.x1 : cx, qy = cy < w.y0 ? w.y0 : cy > w.y1 ? w.y1 : cy;
        if ((cx - qx) ** 2 + (cy - qy) ** 2 < reach * reach) (list || (list = [])).push(w);
      }
      this.near[k] = list || EMPTY;
    }
    this.heap = new Int32Array(N * 8 + 16);
    this.heapKey = new Float32Array(N * 8 + 16);
  }

  node(x, y) {
    const i = Math.min(this.nx - 1, Math.max(0, Math.floor(x / this.res)));
    const j = Math.min(this.ny - 1, Math.max(0, Math.floor(y / this.res)));
    return j * this.nx + i;
  }

  wallsNear(x, y) { return this.near[this.node(x, y)]; }
  clearanceAt(x, y) { return this.clear[this.node(x, y)]; }
  opennessAt(x, y) { return this.open[this.node(x, y)]; }

  // Dijkstra from sources [{x,y,c}] (c = initial cost) over passable nodes.
  field(sources, maxDist = Infinity) {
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
      if (dk > maxDist) break; // local field: farther nodes stay Infinity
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

  // Field value at a continuous point (falls back to neighbours if the node is
  // not passable, e.g. the tank is touching a wall).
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
