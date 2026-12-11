export class Maze {
  constructor(cols, rows, cellSize, wallHalf) {
    this.cols = cols; this.rows = rows; this.cell = cellSize; this.wallHalf = wallHalf;
    this.width = cols * cellSize; this.height = rows * cellSize;
    this.h = Array.from({ length: rows + 1 }, () => new Array(cols).fill(true));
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

  static tree(rng, cols, rows, cellSize, wallHalf) {
    return Maze.generate(rng, { cols, rows, cellSize, wallHalf, extraOpenings: 0 });
  }

  interior() {
    const out = [];
    for (let r = 1; r < this.rows; r++) for (let c = 0; c < this.cols; c++) out.push(['h', r, c]);
    for (let r = 0; r < this.rows; r++) for (let c = 1; c < this.cols; c++) out.push(['v', r, c]);
    return out;
  }
  setEdge([t, r, c], on) { if (t === 'h') this.h[r][c] = on; else this.v[r][c] = on; }
  getEdge([t, r, c]) { return t === 'h' ? this.h[r][c] : this.v[r][c]; }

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

const STYLES = {
  labyrinth(rng, cols, rows, C, H) {
    return Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.06 });
  },
  open(rng, cols, rows, C, H) {
    return Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.62 });
  },
  rooms(rng, cols, rows, C, H) {
    const m = new Maze(cols, rows, C, H);
    const B = cols >= 10 ? 3 : 2;
    for (const e of m.interior()) {
      const [t, r, c] = e;
      m.setEdge(e, t === 'h' ? r % B === 0 : c % B === 0);
    }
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
    for (const e of m.interior()) if (!m.getEdge(e) && rng.next() < 0.07) { m.setEdge(e, true); if (!m.reach().every((v) => v)) m.setEdge(e, false); }
    m.connect(rng);
    return m;
  },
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
  mirror(rng, cols, rows, C, H) {
    const m = Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.25 });
    const half = Math.floor(cols / 2);
    for (let r = 0; r <= rows; r++) for (let c = 0; c < half; c++) if (r > 0 && r < rows) m.h[r][cols - 1 - c] = m.h[r][c];
    for (let r = 0; r < rows; r++) for (let c = 1; c <= half; c++) m.v[r][cols - c] = m.v[r][c];
    m.connect(rng, true);
    return m;
  },
  fortress(rng, cols, rows, C, H) {
    const m = Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0.3 });
    for (let c = 0; c < cols - 1; c++) { m.v[0][c + 1] = false; m.v[rows - 1][c + 1] = false; }
    for (let r = 0; r < rows - 1; r++) { m.h[r + 1][0] = false; m.h[r + 1][cols - 1] = false; }
    const gates = [];
    for (let c = 1; c < cols - 1; c++) { m.h[1][c] = true; m.h[rows - 1][c] = true; gates.push(['h', 1, c], ['h', rows - 1, c]); }
    for (let r = 1; r < rows - 1; r++) { m.v[r][1] = true; m.v[r][cols - 1] = true; gates.push(['v', r, 1], ['v', r, cols - 1]); }
    rng.shuffle(gates);
    for (let k = 0; k < Math.max(4, Math.round(gates.length * 0.18)); k++) m.setEdge(gates[k], false);
    m.connect(rng);
    return m;
  },
};

// ---- building blocks for the extra and procedural maps ----
function backtracker(rng, m) {
  const { cols, rows } = m, seen = new Uint8Array(cols * rows), st = [[rng.int(cols), rng.int(rows)]];
  seen[st[0][1] * cols + st[0][0]] = 1;
  while (st.length) {
    const [c, r] = st[st.length - 1];
    const nb = [[0, -1], [0, 1], [-1, 0], [1, 0]].filter(([dc, dr]) => { const nc = c + dc, nr = r + dr; return nc >= 0 && nr >= 0 && nc < cols && nr < rows && !seen[nr * cols + nc]; });
    if (!nb.length) { st.pop(); continue; }
    const [dc, dr] = nb[rng.int(nb.length)];
    m.openEdge(c, r, dc, dr); seen[(r + dr) * cols + c + dc] = 1; st.push([c + dc, r + dr]);
  }
  return m;
}
function binaryTree(rng, m) {
  for (let r = 0; r < m.rows; r++) for (let c = 0; c < m.cols; c++) {
    const opts = [];
    if (r > 0) opts.push([0, -1]);
    if (c < m.cols - 1) opts.push([1, 0]);
    if (opts.length) { const [dc, dr] = opts[rng.int(opts.length)]; m.openEdge(c, r, dc, dr); }
  }
  return m;
}
function division(rng, m) {
  for (const e of m.interior()) m.setEdge(e, false);
  const split = (c0, r0, w, h) => {
    if (w < 2 && h < 2) return;
    const horiz = h > w || (h === w && rng.next() < 0.5);
    if (horiz && h >= 2) {
      const r = r0 + 1 + rng.int(h - 1), gap = c0 + rng.int(w);
      for (let c = c0; c < c0 + w; c++) if (c !== gap) m.h[r][c] = true;
      split(c0, r0, w, r - r0); split(c0, r, w, r0 + h - r);
    } else if (w >= 2) {
      const c = c0 + 1 + rng.int(w - 1), gap = r0 + rng.int(h);
      for (let r = r0; r < r0 + h; r++) if (r !== gap) m.v[r][c] = true;
      split(c0, r0, c - c0, h); split(c, r0, c0 + w - c, h);
    }
  };
  split(0, 0, m.cols, m.rows);
  return m;
}
function sparse(rng, m, density) {
  for (const e of m.interior()) m.setEdge(e, false);
  const edges = m.interior(); rng.shuffle(edges);
  for (let k = 0; k < Math.round(edges.length * density); k++) { m.setEdge(edges[k], true); if (!m.reach().every((v) => v)) m.setEdge(edges[k], false); }
  return m;
}
function openRandom(rng, m, frac) {
  const inner = m.interior().filter((e) => m.getEdge(e)); rng.shuffle(inner);
  for (let k = 0; k < Math.floor(inner.length * frac); k++) m.setEdge(inner[k], false);
}
function removeDeadEnds(rng, m, frac = 1) {
  for (let r = 0; r < m.rows; r++) for (let c = 0; c < m.cols; c++) {
    const walls = [[0, -1, r === 0 || m.h[r][c]], [0, 1, r === m.rows - 1 || m.h[r + 1][c]], [-1, 0, c === 0 || m.v[r][c]], [1, 0, c === m.cols - 1 || m.v[r][c + 1]]];
    const closed = walls.filter((w) => w[2]);
    if (closed.length < 3 || rng.next() > frac) continue;
    const inner = closed.filter(([dc, dr]) => c + dc >= 0 && r + dr >= 0 && c + dc < m.cols && r + dr < m.rows);
    if (inner.length) { const [dc, dr] = inner[rng.int(inner.length)]; m.openEdge(c, r, dc, dr); }
  }
}
function carveRoom(rng, m) {
  const w = 2 + rng.int(2), h = 2 + rng.int(2);
  if (w >= m.cols || h >= m.rows) return;
  const c0 = rng.int(m.cols - w + 1), r0 = rng.int(m.rows - h + 1);
  for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) { if (c > c0) m.v[r][c] = false; if (r > r0) m.h[r][c] = false; }
}
function mirrorX(m) {
  const { cols, rows } = m, half = Math.floor(cols / 2);
  for (let r = 1; r < rows; r++) for (let c = 0; c < half; c++) m.h[r][cols - 1 - c] = m.h[r][c];
  for (let r = 0; r < rows; r++) for (let c = 1; c <= half; c++) m.v[r][cols - c] = m.v[r][c];
}
function ring(m, k) {
  const { cols, rows } = m;
  if (cols - 2 * k < 2 || rows - 2 * k < 2) return [];
  const gates = [];
  for (let c = k; c < cols - k; c++) { m.h[k][c] = true; m.h[rows - k][c] = true; gates.push(['h', k, c], ['h', rows - k, c]); }
  for (let r = k; r < rows - k; r++) { m.v[r][k] = true; m.v[r][cols - k] = true; gates.push(['v', r, k], ['v', r, cols - k]); }
  return gates;
}

Object.assign(STYLES, {
  braid(rng, cols, rows, C, H) {
    const m = backtracker(rng, new Maze(cols, rows, C, H));
    removeDeadEnds(rng, m, 1);
    openRandom(rng, m, 0.08);
    return m;
  },
  spiral(rng, cols, rows, C, H) {
    const m = new Maze(cols, rows, C, H);
    for (const e of m.interior()) m.setEdge(e, false);
    for (let k = 1; ; k++) {
      const g = ring(m, k);
      if (!g.length) break;
      rng.shuffle(g);
      for (let j = 0; j < 2 + rng.int(2); j++) m.setEdge(g[j], false);
    }
    openRandom(rng, m, 0.06);
    m.connect(rng);
    return m;
  },
  quarters(rng, cols, rows, C, H) {
    const m = backtracker(rng, new Maze(cols, rows, C, H));
    openRandom(rng, m, 0.3);
    const mc = Math.floor(cols / 2), mr = Math.floor(rows / 2);
    for (let r = 0; r < rows; r++) m.v[r][mc] = true;
    for (let c = 0; c < cols; c++) m.h[mr][c] = true;
    const doorsV = [[...Array(mr).keys()], [...Array(rows - mr).keys()].map((i) => i + mr)];
    for (const list of doorsV) { rng.shuffle(list); for (const r of list.slice(0, 2)) m.v[r][mc] = false; }
    const doorsH = [[...Array(mc).keys()], [...Array(cols - mc).keys()].map((i) => i + mc)];
    for (const list of doorsH) { rng.shuffle(list); for (const c of list.slice(0, 2)) m.h[mr][c] = false; }
    m.connect(rng);
    return m;
  },
  corridors(rng, cols, rows, C, H) {
    const m = new Maze(cols, rows, C, H);
    for (const e of m.interior()) m.setEdge(e, false);
    const vertical = rng.next() < 0.5;
    if (!vertical) for (let r = 1; r < rows; r++) { if (r % 2 && rows > 4) continue; for (let c = 0; c < cols; c++) m.h[r][c] = true; for (let k = 0; k < 2; k++) m.h[r][rng.int(cols)] = false; }
    else for (let c = 1; c < cols; c++) { if (c % 2 && cols > 4) continue; for (let r = 0; r < rows; r++) m.v[r][c] = true; for (let k = 0; k < 2; k++) m.v[rng.int(rows)][c] = false; }
    const edges = m.interior(); rng.shuffle(edges);
    for (let k = 0; k < Math.round(edges.length * 0.06); k++) m.setEdge(edges[k], true);
    m.connect(rng);
    return m;
  },
  islands(rng, cols, rows, C, H) {
    const m = new Maze(cols, rows, C, H);
    for (const e of m.interior()) m.setEdge(e, false);
    const n = Math.round(cols * rows / 5);
    for (let k = 0; k < n; k++) {
      const c = 1 + rng.int(Math.max(1, cols - 2)), r = 1 + rng.int(Math.max(1, rows - 2)), shape = rng.int(4);
      const bits = [['h', r, c], ['v', r, c], ['h', r, c - 1], ['v', r - 1, c]].filter(([t, rr, cc]) => rr >= 0 && cc >= 0 && (t === 'h' ? rr >= 1 && rr < rows && cc < cols : rr < rows && cc >= 1 && cc < cols));
      for (const e of bits.slice(0, 1 + shape % 3)) { m.setEdge(e, true); if (!m.reach().every((v) => v)) m.setEdge(e, false); }
    }
    return m;
  },
  // A different maze every time: random algorithm, random openness, random features.
  procedural(rng, cols, rows, C, H) {
    let m = new Maze(cols, rows, C, H);
    const algo = rng.int(5);
    if (algo === 0) backtracker(rng, m);
    else if (algo === 1) binaryTree(rng, m);
    else if (algo === 2) division(rng, m);
    else if (algo === 3) sparse(rng, m, 0.15 + rng.next() * 0.3);
    else m = Maze.generate(rng, { cols, rows, cellSize: C, wallHalf: H, extraOpenings: 0 });
    if (algo !== 3) openRandom(rng, m, rng.next() * 0.5);
    if (rng.next() < 0.5) removeDeadEnds(rng, m, rng.next());
    for (let k = rng.int(3); k > 0; k--) carveRoom(rng, m);
    if (rng.next() < 0.25) { const g = ring(m, 1 + rng.int(2)); rng.shuffle(g); for (let j = 0; j < Math.max(3, Math.round(g.length * 0.2)); j++) if (g[j]) m.setEdge(g[j], false); }
    if (rng.next() < 0.3) mirrorX(m);
    m.connect(rng);
    return m;
  },
});
export const MAP_STYLES = ['classic', ...Object.keys(STYLES)];

