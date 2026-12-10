// Maze understanding, derived only from the observed wall layout:
//   - degree of each cell (dead end / corridor / junction),
//   - pockets: regions behind a bridge of the cell graph, i.e. with a single
//     way out (dead ends, side rooms). A tank in a pocket can be trapped; a
//     tank guarding the pocket's mouth controls it,
//   - sight lanes: how far one can see/shoot straight along each axis.
// Computed once per maze (cached).

export class MazeInfo {
  constructor(maze) {
    this.maze = maze;
    const N = maze.nCells;
    this.degree = maze.adj.map((a) => a.length);
    // --- Bridges (Tarjan) --------------------------------------------------
    const disc = new Int32Array(N).fill(-1), low = new Int32Array(N);
    const bridges = [];
    let time = 0;
    const stack = [];
    for (let s = 0; s < N; s++) {
      if (disc[s] >= 0) continue;
      stack.push([s, -1, 0]);
      disc[s] = low[s] = time++;
      while (stack.length) {
        const top = stack[stack.length - 1];
        const [u, parent] = top;
        if (top[2] < maze.adj[u].length) {
          const v = maze.adj[u][top[2]++];
          if (v === parent) continue;
          if (disc[v] < 0) { disc[v] = low[v] = time++; stack.push([v, u, 0]); }
          else low[u] = Math.min(low[u], disc[v]);
        } else {
          stack.pop();
          if (parent >= 0) {
            low[parent] = Math.min(low[parent], low[u]);
            if (low[u] > disc[parent]) bridges.push([parent, u]);
          }
        }
      }
    }
    // --- Pockets: for each bridge, the smaller side is a pocket whose mouth
    // is the cell on the larger side of the bridge. --------------------------
    this.pocketSize = new Int32Array(N);      // size of the smallest pocket containing the cell (0 = none)
    this.pocketMouth = new Int32Array(N).fill(-1); // cell just outside that pocket
    this.pocketEntry = new Int32Array(N).fill(-1); // first cell inside
    const isBridge = new Set(bridges.map(([a, b]) => a * 10000 + b).concat(bridges.map(([a, b]) => b * 10000 + a)));
    const side = (start, blocked) => {
      const seen = new Uint8Array(N); seen[start] = 1;
      const q = [start];
      for (let k = 0; k < q.length; k++) for (const v of maze.adj[q[k]]) {
        if (seen[v] || (q[k] === start && v === blocked)) continue;
        if (q[k] !== start && isBridge.has(q[k] * 10000 + v) && v === blocked) continue;
        seen[v] = 1; q.push(v);
      }
      return q;
    };
    for (const [a, b] of bridges) {
      const A = side(a, b), B = side(b, a);
      const [small, mouth, entry] = A.length <= B.length ? [A, b, a] : [B, a, b];
      for (const c of small) {
        if (!this.pocketSize[c] || small.length < this.pocketSize[c]) {
          this.pocketSize[c] = small.length; this.pocketMouth[c] = mouth; this.pocketEntry[c] = entry;
        }
      }
    }
    this.bridges = bridges;
    // --- Sight lanes: open cells visible straight along each axis ----------
    // lane[c] = [up, right, down, left] counts.
    this.lane = [];
    for (let c = 0; c < N; c++) {
      const col = c % maze.cols, row = Math.floor(c / maze.cols);
      const L = [0, 0, 0, 0];
      for (let r = row; r > 0 && !maze.h[r][col]; r--) L[0]++;
      for (let k = col; k < maze.cols - 1 && !maze.v[row][k + 1]; k++) L[1]++;
      for (let r = row; r < maze.rows - 1 && !maze.h[r + 1][col]; r++) L[2]++;
      for (let k = col; k > 0 && !maze.v[row][k]; k--) L[3]++;
      this.lane.push(L);
    }
  }

  static of(maze) {
    if (!maze._info) maze._info = new MazeInfo(maze);
    return maze._info;
  }

  isDeadEnd(c) { return this.degree[c] === 1; }
  isJunction(c) { return this.degree[c] >= 3; }
  // Long straight lanes = exposed (easy to be shot along).
  exposure(c) { const L = this.lane[c]; return L[0] + L[1] + L[2] + L[3]; }
  // Trap value of a cell for whoever is inside it (0 = free, →1 = tiny pocket).
  trapValue(c) { const s = this.pocketSize[c]; return s ? 1 / s : 0; }
}
