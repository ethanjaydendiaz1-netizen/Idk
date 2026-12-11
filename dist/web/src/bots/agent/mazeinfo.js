export class MazeInfo {
  constructor(maze) {
    this.maze = maze;
    const N = maze.nCells;
    this.degree = maze.adj.map((a) => a.length);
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
    this.pocketSize = new Int32Array(N);
    this.pocketMouth = new Int32Array(N).fill(-1);
    this.pocketEntry = new Int32Array(N).fill(-1);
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
  exposure(c) { const L = this.lane[c]; return L[0] + L[1] + L[2] + L[3]; }
  trapValue(c) { const s = this.pocketSize[c]; return s ? 1 / s : 0; }
}
