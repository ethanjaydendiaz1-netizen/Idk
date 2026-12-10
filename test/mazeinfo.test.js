import test from 'node:test';
import assert from 'node:assert/strict';
import { Maze } from '../src/sim/maze.js';
import { Rng } from '../src/sim/rng.js';
import { MazeInfo } from '../src/bots/agent/mazeinfo.js';

test('a perfect maze: every edge is a bridge, every dead end is a pocket', () => {
  const m = Maze.generate(new Rng(3), { cols: 6, rows: 5, cellSize: 60, wallHalf: 2, extraOpenings: 0 });
  const info = new MazeInfo(m);
  assert.equal(info.bridges.length, m.nCells - 1); // spanning tree
  for (let c = 0; c < m.nCells; c++) if (info.isDeadEnd(c)) {
    assert.equal(info.pocketSize[c], 1);
    assert.equal(m.adj[c][0], info.pocketMouth[c]);
  }
});

test('pocket mouth separates the pocket from the rest', () => {
  for (let seed = 1; seed < 20; seed++) {
    const m = Maze.generate(new Rng(seed), { cols: 7, rows: 5, cellSize: 60, wallHalf: 2, extraOpenings: 0.25 });
    const info = new MazeInfo(m);
    for (let c = 0; c < m.nCells; c++) {
      if (!info.pocketSize[c]) continue;
      // every path from c to a cell outside the pocket passes the mouth
      const mouth = info.pocketMouth[c];
      const seen = new Set([c]); const q = [c];
      for (let k = 0; k < q.length; k++) for (const v of m.adj[q[k]]) if (v !== mouth && !seen.has(v)) { seen.add(v); q.push(v); }
      assert.equal(seen.size, info.pocketSize[c], `seed ${seed} cell ${c}`);
    }
  }
});

test('sight lanes match open walls', () => {
  const m = Maze.generate(new Rng(9), { cols: 5, rows: 4, cellSize: 60, wallHalf: 2, extraOpenings: 1 });
  const info = new MazeInfo(m); // all interior walls removed: open room
  const c = m.idx(2, 1);
  assert.deepEqual(info.lane[c], [1, 2, 2, 2]);
});
