// Random grid maze: walls on cell edges, every cell reachable (randomised Prim),
// plus extra openings so the maze has loops, as the original mazes do.

export class Maze {
  constructor(cols, rows, cellSize, wallHalf) {
    this.cols = cols; this.rows = rows; this.cell = cellSize; this.wallHalf = wallHalf;
    this.width = cols * cellSize; this.height = rows * cellSize;
    // h[r][c]: wall on the top edge of cell (c,r); r in 0..rows
    this.h = Array.from({ length: rows + 1 }, () => new Array(cols).fill(true));
    // v[r][c]: wall on the left edge of cell (c,r); c in 0..cols
    this.v = Array.from({ length: rows }, () => new Array(cols + 1).fill(true));
    this.walls = [];
  }

  static generate(rng, { cols, rows, cellSize, wallHalf, extraOpenings = 0.25 }) {
    const m = new Maze(cols, rows, cellSize, wallHalf);
    const inTree = Array.from({ length: rows }, () => new Array(cols).fill(false));
    const frontier = [];
    const addEdges = (c, r) => {
      inTree[r][c] = true;
      if (r > 0) frontier.push([c, r, 0, -1]);
      if (r < rows - 1) frontier.push([c, r, 0, 1]);
      if (c > 0) frontier.push([c, r, -1, 0]);
      if (c < cols - 1) frontier.push([c, r, 1, 0]);
    };
    addEdges(rng.int(cols), rng.int(rows));
    while (frontier.length) {
      const i = rng.int(frontier.length);
      const [c, r, dc, dr] = frontier[i];
      frontier[i] = frontier[frontier.length - 1];
      frontier.pop();
      const nc = c + dc, nr = r + dr;
      if (inTree[nr][nc]) continue;
      m.openEdge(c, r, dc, dr);
      addEdges(nc, nr);
    }
    // Extra openings create loops (and occasionally open areas).
    const interior = [];
    for (let r = 1; r < rows; r++) for (let c = 0; c < cols; c++) if (m.h[r][c]) interior.push(['h', r, c]);
    for (let r = 0; r < rows; r++) for (let c = 1; c < cols; c++) if (m.v[r][c]) interior.push(['v', r, c]);
    rng.shuffle(interior);
    const n = Math.floor(interior.length * extraOpenings);
    for (let k = 0; k < n; k++) {
      const [t, r, c] = interior[k];
      if (t === 'h') m.h[r][c] = false; else m.v[r][c] = false;
    }
    m.build();
    return m;
  }

  openEdge(c, r, dc, dr) {
    if (dr === -1) this.h[r][c] = false;
    else if (dr === 1) this.h[r + 1][c] = false;
    else if (dc === -1) this.v[r][c] = false;
    else this.v[r][c + 1] = false;
  }

  // Merge collinear edges into long rectangles; build adjacency.
  build() {
    const { cols, rows, cell: C, wallHalf: H } = this;
    const walls = [];
    for (let r = 0; r <= rows; r++) {
      let c = 0;
      while (c < cols) {
        if (!this.h[r][c]) { c++; continue; }
        let e = c;
        while (e + 1 < cols && this.h[r][e + 1]) e++;
        walls.push({ x0: c * C - H, x1: (e + 1) * C + H, y0: r * C - H, y1: r * C + H });
        c = e + 1;
      }
    }
    for (let c = 0; c <= cols; c++) {
      let r = 0;
      while (r < rows) {
        if (!this.v[r][c]) { r++; continue; }
        let e = r;
        while (e + 1 < rows && this.v[e + 1][c]) e++;
        walls.push({ x0: c * C - H, x1: c * C + H, y0: r * C - H, y1: (e + 1) * C + H });
        r = e + 1;
      }
    }
    this.walls = walls;
    this.adj = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const list = [];
      if (r > 0 && !this.h[r][c]) list.push(this.idx(c, r - 1));
      if (r < rows - 1 && !this.h[r + 1][c]) list.push(this.idx(c, r + 1));
      if (c > 0 && !this.v[r][c]) list.push(this.idx(c - 1, r));
      if (c < cols - 1 && !this.v[r][c + 1]) list.push(this.idx(c + 1, r));
      this.adj.push(list);
    }
    this._dist = null;
  }

  idx(c, r) { return r * this.cols + c; }
  cellOf(x, y) {
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cell)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cell)));
    return this.idx(c, r);
  }
  center(i) {
    const c = i % this.cols, r = Math.floor(i / this.cols);
    return { x: (c + 0.5) * this.cell, y: (r + 0.5) * this.cell };
  }
  get nCells() { return this.cols * this.rows; }

  // All-pairs BFS distances in cells (small mazes only: ≤ ~100 cells).
  cellDist() {
    if (this._dist) return this._dist;
    const N = this.nCells;
    const D = new Array(N);
    for (let s = 0; s < N; s++) {
      const d = new Int16Array(N).fill(-1);
      d[s] = 0;
      const q = [s];
      for (let k = 0; k < q.length; k++) {
        const u = q[k];
        for (const v of this.adj[u]) if (d[v] < 0) { d[v] = d[u] + 1; q.push(v); }
      }
      D[s] = d;
    }
    this._dist = D;
    return D;
  }

  // Cell path from a to b (inclusive) by BFS.
  path(a, b) {
    const prev = new Int16Array(this.nCells).fill(-1);
    prev[a] = a;
    const q = [a];
    for (let k = 0; k < q.length && prev[b] < 0; k++) {
      const u = q[k];
      for (const v of this.adj[u]) if (prev[v] < 0) { prev[v] = u; q.push(v); }
    }
    if (prev[b] < 0) return [a];
    const out = [b];
    while (out[out.length - 1] !== a) out.push(prev[out[out.length - 1]]);
    return out.reverse();
  }
}
