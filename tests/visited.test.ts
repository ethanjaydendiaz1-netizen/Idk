// Training on the positions the engine's own search visits: the packed sets it reads and writes, joining sets, and the collection
// itself with the real teacher (the shipped Stockfish, after its files are checked).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chessops/chess';
import { makeBoardFen, parseFen } from 'chessops/fen';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { materialModel } from '../src/mini/model.ts';
import { pieceFeatures } from '../src/mini/search.ts';
import { decodeRecords, groupOf, joinSets, loadPacked, PackedWriter, placementOf, RECORD, type SplitOptions } from '../src/train/packed.ts';
import { rng } from '../src/train/rng.ts';
import { trainModel } from '../src/train/stages.ts';
import { DEFAULT_TRAIN } from '../src/train/trainer.ts';
import { visitedPositions } from '../src/train/visited.ts';

const dir = mkdtempSync(join(tmpdir(), 'ucrn-visited-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const SPLIT: SplitOptions = { seed: 5, valFraction: 0.25, testFraction: 0.25 };

const featuresOf = (p: Chess) => { const f = new Int32Array(32); return [...f.subarray(0, pieceFeatures(p.board, f))]; };
/** Different quiet positions from random games. */
function positionsFrom(seed: number, count: number) {
  const r = rng(seed), out: { feats: number[]; white: boolean; placement: string }[] = [], seen = new Set<string>();
  while (out.length < count) {
    const p = Chess.default();
    for (let i = 0; i < 70 && !p.isEnd(); i++) {
      const all = [...p.allDests()].flatMap(([from, to]) => [...to].map(t => ({ from, to: t })));
      const m = all[Math.floor(r() * all.length)]!, promotes = p.board.getRole(m.from) === 'pawn' && (m.to < 8 || m.to >= 56);
      p.play(promotes ? { ...m, promotion: 'queen' } : m);
      const placement = makeBoardFen(p.board), key = placement + p.turn;
      if (i < 6 || p.isEnd() || p.isCheck() || seen.has(key) || out.length >= count) continue;
      seen.add(key); out.push({ feats: featuresOf(p), white: p.turn === 'white', placement });
    }
  }
  return out;
}
const write = (name: string, seed: number, count: number, split = SPLIT) => {
  const w = new PackedWriter(join(dir, name), split);
  positionsFrom(seed, count).forEach((p, i) => w.add({ ...p, cp: i % 200 - 100, depth: 9 }));
  return w.finish([{ note: name }], { ...split });
};

describe('packed sets of positions', () => {
  it('a piece placement survives being turned into features and back', () => {
    for (const p of positionsFrom(1, 40)) expect(placementOf(p.feats)).toBe(p.placement);
    expect(placementOf([])).toBe('8/8/8/8/8/8/8/8');
  });

  it('drops repeats, tells the two sides to move apart, and never overwrites a dataset', () => {
    const w = new PackedWriter(join(dir, 'w'), SPLIT), [p] = positionsFrom(2, 1);
    w.add({ ...p!, white: true, cp: 1, depth: 1 }); w.add({ ...p!, white: true, cp: 2, depth: 1 }); w.add({ ...p!, white: false, cp: 3, depth: 1 });
    expect(w.kept).toBe(2); expect(w.dropped).toEqual({ duplicate: 1 });
    expect(w.has(p!.placement, true)).toBe(true); expect(w.has('8/8/8/8/8/8/8/8', true)).toBe(false);
    w.finish([], { ...SPLIT });
    expect(() => new PackedWriter(join(dir, 'w'), SPLIT)).toThrow(/never overwritten/);
  });

  it('joins sets without mixing up their positions', () => {
    write('j1', 3, 120); write('j2', 4, 90);
    const a = loadPacked(join(dir, 'j1'), 'train').data, b = loadPacked(join(dir, 'j2'), 'train').data, both = joinSets([a, b]);
    expect(both.n).toBe(a.n + b.n); expect(joinSets([a])).toBe(a);
    const at = (s: typeof a, i: number) => [[...s.feats.subarray(s.offsets[i]!, s.offsets[i + 1]!)], s.white[i], s.teacher[i], s.target[i]];
    for (let i = 0; i < a.n; i++) expect(at(both, i)).toEqual(at(a, i));
    for (let i = 0; i < b.n; i++) expect(at(both, a.n + i)).toEqual(at(b, i));
  });

  it('trains on several sets only when they were split by the same rule', async () => {
    write('t1', 6, 900); write('t2', 7, 900); write('t3', 8, 900, { ...SPLIT, seed: 6 });
    const cfg = { ...DEFAULT_TRAIN, model: 'linear' as const, epochs: 1 }, run = (...d: string[]) => trainModel({ data: d.map(x => join(dir, x)).join(','), registry: join(dir, 'reg'), cfg, init: null, note: '' });
    const n = (d: string, s: 'val') => loadPacked(join(dir, d), s).data.n;
    expect((await run('t1', 't2')).val.n).toBe(n('t1', 'val') + n('t2', 'val'));
    await expect(run('t1', 't3')).rejects.toThrow(/split differently/);
  });
});

describe('positions a search visits', () => {
  let made: Awaited<ReturnType<typeof visitedPositions>>, again: typeof made;
  const run = (out: string) => visitedPositions({ data: join(dir, 'from'), model: materialModel(), modelId: 'material', teacher: 'shipped:stockfish-19-lite-single', teacherLimit: { type: 'nodes', value: 200 }, nodes: 300, perRoot: 8, count: 60, seed: 3, note: 'test' }, join(dir, out));
  beforeAll(async () => { write('from', 9, 300); [made, again] = await Promise.all([run('v1'), run('v2')]); }, 120_000);

  it('are playable, unlike those of the dataset, scored from White’s side, and the same every time', () => {
    const recs = (d: string) => (['train', 'val', 'test'] as const).map(s => readFileSync(join(dir, d, `${s}.bin`)));
    expect(made.files).toEqual(again.files);
    const all = Buffer.concat(recs('v1')), d = decodeRecords(all), known = new Set(positionsFrom(9, 300).map(p => p.placement));
    expect(d.n).toBeGreaterThanOrEqual(60);
    let fresh = 0, material = 0;
    for (let i = 0; i < d.n; i++) {
      const placement = placementOf(d.feats.subarray(d.offsets[i]!, d.offsets[i + 1]!)), pos = Chess.fromSetup(parseFen(`${placement} ${d.white[i] ? 'w' : 'b'} - - 0 1`).unwrap()).unwrap();
      expect(pos.isCheck()).toBe(false); expect(pos.hasDests()).toBe(true);
      if (!known.has(placement)) fresh++;
      const v = [...placement].reduce((t, c) => t + ({ p: 1, n: 3, b: 3, r: 5, q: 9 }[c.toLowerCase()] ?? 0) * (c === c.toUpperCase() ? 1 : -1), 0);
      if (Math.abs(v) >= 9) { material++; expect(Math.sign(d.teacher[i]! - 0.5), `${placement} ${v}`).toBe(Math.sign(v)); }
    }
    expect(fresh).toBeGreaterThan(d.n * 0.9); expect(material).toBeGreaterThan(0);
  });

  it('keep the source’s split, so nothing held out leaks into training, and record where they came from', () => {
    expect(made.options).toMatchObject({ ...SPLIT, nodes: 300, perRoot: 8, count: 60, sampleSeed: 3 });
    expect(made.source[0]).toMatchObject({ dataset: loadPacked(join(dir, 'from'), 'train').manifest.version, model: 'material', teacher: 'shipped:stockfish-19-lite-single', teacherSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const groups = (d: string, s: string) => { const b = readFileSync(join(dir, d, `${s}.bin`)); return Array.from({ length: b.length / RECORD }, (_, i) => b.readUInt32LE(i * RECORD + 28)); };
    const held = new Set([...groups('from', 'val'), ...groups('from', 'test')]);
    for (const g of groups('v1', 'train')) expect(held.has(g)).toBe(false);
    expect(groupOf(positionsFrom(9, 1)[0]!.placement)).toBeTruthy();
  });
});
