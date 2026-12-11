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

  static generate(rng, { cols, rows, cellSize, wallHalf, extraOpenings = 0.25, style = 'classic' }) {
    if (style && style !== 'classic' && STYLES[style]) {
      const m = STYLES[style](rng, cols, rows, cellSize, wallHalf);
      m.style = style;
      m.build();
      return m;
    }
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

  // Spanning-tree maze (randomised Prim) without the extra openings.
  static tree(rng, cols, rows, cellSize, wallHalf) {
    return Maze.generate(rng, { cols, rows, cellSize, wallHalf, extraOpenings: 0 });
  }

  // Interior edges as ['h'|'v', r, c].
  interior() {
    const out = [];
    for (let r = 1; r < this.rows; r++) for (let c = 0; c < this.cols; c++) out.push(['h', r, c]);
    for (let r = 0; r < this.rows; r++) for (let c = 1; c < this.cols; c++) out.push(['v', r, c]);
    return out;
  }
  setEdge([t, r, c], on) { if (t === 'h') this.h[r][c] = on; else this.v[r][c] = on; }
  getEdge([t, r, c]) { return t === 'h' ? this.h[r][c] : this.v[r][c]; }

  // Cells reachable from cell 0 through open edges.
  reach() {
    const { cols, rows } = this, seen = new Uint8Array(cols * rows), q = [0];
    seen[0] = 1;
    for (let k = 0; k < q.length; k++) {
      const i = q[k], c = i % cols, r = (i / cols) | 0;
      const go = (j) => { if (!seen[j]) { seen[j] = 1; q.push(j); } };
      if (r > 0 && !this.h[r][c]) go(i - cols);
      if (r < rows - 1 && !this.h[r + 1][c]) go(i + cols);
      if (c > 0 && !this.v[r][c]) go(i - 1);
      if (c < cols - 1 && !this.v[r][c + 1]) go(i + 1);
    }
    return seen;
  }

  // Open walls between reached and unreached cells until everything is
  // connected (mirror: keep left-right symmetry while doing it).
  connect(rng, mirror = false) {
    for (let guard = 0; guard < 500; guard++) {
      const seen = this.reach();
      if (seen.every((v) => v)) return;
      const cand = this.interior().filter((e) => {
        if (!this.getEdge(e)) return false;
        const [t, r, c] = e;
        const a = t === 'h' ? (r - 1) * this.cols + c : r * this.cols + c - 1, b = r * this.cols + c;
        return seen[a] !== seen[b];
      });
      if (!cand.length) return;
      const e = cand[rng.int(cand.length)];
      this.setEdge(e, false);
      if (mirror) this.setEdge(mirrorEdge(e, this.cols), false);
    }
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

function mirrorEdge([t, r, c], cols) { return t === 'h' ? ['h', r, cols - 1 - c] : ['v', r, cols - c]; }

// Map styles. Each returns a maze whose cells are all connected.
const STYLES = {
  // long winding corridors, very few loops: storms in hallways
  labyrinth(rng, cols, rows, C, H) {
    return Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.06 });
  },
  // mostly open: long sight lines, bank shots everywhere
  open(rng, cols, rows, C, H) {
    return Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.62 });
  },
  // rooms of 2–3 cells joined by doors
  rooms(rng, cols, rows, C, H) {
    const m = new Maze(cols, rows, C, H);
    const B = cols >= 10 ? 3 : 2;
    for (const e of m.interior()) {
      const [t, r, c] = e;
      m.setEdge(e, t === 'h' ? r % B === 0 : c % B === 0);
    }
    // one or two doors in every room wall
    const doors = new Map();
    for (const e of m.interior()) {
      if (!m.getEdge(e)) continue;
      const [t, r, c] = e;
      const key = t === 'h' ? `h${r}:${Math.floor(c / B)}` : `v${c}:${Math.floor(r / B)}`;
      if (!doors.has(key)) doors.set(key, []);
      doors.get(key).push(e);
    }
    for (const list of doors.values()) {
      rng.shuffle(list);
      m.setEdge(list[0], false);
      if (list.length >= 3 && rng.next() < 0.35) m.setEdge(list[1], false);
    }
    // a little furniture inside the bigger rooms
    for (const e of m.interior()) if (!m.getEdge(e) && rng.next() < 0.07) { m.setEdge(e, true); if (!m.reach().every((v) => v)) m.setEdge(e, false); }
    m.connect(rng);
    return m;
  },
  // an open arena with scattered pillars and short walls
  arena(rng, cols, rows, C, H) {
    const m = new Maze(cols, rows, C, H);
    for (const e of m.interior()) m.setEdge(e, false);
    const edges = m.interior();
    rng.shuffle(edges);
    const n = Math.round(edges.length * 0.2);
    for (let k = 0; k < n; k++) {
      m.setEdge(edges[k], true);
      if (!m.reach().every((v) => v)) m.setEdge(edges[k], false);
    }
    return m;
  },
  // left half mirrored onto the right: a fair map
  mirror(rng, cols, rows, C, H) {
    const m = Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.25 });
    const half = Math.floor(cols / 2);
    for (let r = 0; r <= rows; r++) for (let c = 0; c < half; c++) if (r > 0 && r < rows) m.h[r][cols - 1 - c] = m.h[r][c];
    for (let r = 0; r < rows; r++) for (let c = 1; c <= half; c++) m.v[r][cols - c] = m.v[r][c];
    m.connect(rng, true);
    return m;
  },
  // a ring road around a walled core with a few gates
  fortress(rng, cols, rows, C, H) {
    const m = Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.3 });
    // outer ring: open the walls along the border lane
    for (let c = 0; c < cols - 1; c++) { m.v[0][c + 1] = false; m.v[rows - 1][c + 1] = false; }
    for (let r = 0; r < rows - 1; r++) { m.h[r + 1][0] = false; m.h[r + 1][cols - 1] = false; }
    // wall between the ring and the core, with gates
    const gates = [];
    for (let c = 1; c < cols - 1; c++) { m.h[1][c] = true; m.h[rows - 1][c] = true; gates.push(['h', 1, c], ['h', rows - 1, c]); }
    for (let r = 1; r < rows - 1; r++) { m.v[r][1] = true; m.v[r][cols - 1] = true; gates.push(['v', r, 1], ['v', r, cols - 1]); }
    rng.shuffle(gates);
    for (let k = 0; k < Math.max(4, Math.round(gates.length * 0.18)); k++) m.setEdge(gates[k], false);
    m.connect(rng);
    return m;
  },
};
export const MAP_STYLES = ['classic', ...Object.keys(STYLES)];
