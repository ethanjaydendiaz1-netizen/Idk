// The trainable models: gradients against finite differences, the engine's evaluator against the trainer's, colour symmetry,
// and the packed dataset of imported evaluations.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { afterAll, describe, expect, it } from 'vitest';
import { bucketOf, compile, expectedScore, gamePhase, mirrorFeature, MODEL_KINDS, validateModel, type ModelKind } from '../src/mini/model.ts';
import { pieceFeatures } from '../src/mini/search.ts';
import { freshModel, netOf } from '../src/train/nets.ts';
import { DEFAULT_IMPORT, decodeRecords, groupOf, importEvals, importLine, loadPacked, packRecord, RECORD } from '../src/train/packed.ts';
import { ModelRegistry } from '../src/train/registry.ts';
import { rng } from '../src/train/rng.ts';
import { trainModel } from '../src/train/stages.ts';
import { DEFAULT_TRAIN, evaluateLoss, train, type Encoded, type TrainConfig } from '../src/train/trainer.ts';

const dir = mkdtempSync(join(tmpdir(), 'ucrn-nets-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const parse = (fen: string) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
const featsOf = (pos: Chess) => { const f = new Int32Array(32); return { f, n: pieceFeatures(pos.board, f) }; };

/** A walk of random legal moves, so consecutive positions differ by a move, as they do in a search. */
function walk(seed: number, games: number, plies: number): Chess[] {
  const r = rng(seed), out: Chess[] = [];
  for (let g = 0; g < games; g++) {
    const pos = Chess.default();
    for (let i = 0; i < plies; i++) {
      const moves = [...pos.allDests()].flatMap(([from, to]) => [...to].map(t => ({ from, to: t })));
      if (!moves.length) break;
      const m = moves[Math.floor(r() * moves.length)]!;
      const promo = pos.board.getRole(m.from) === 'pawn' && (m.to < 8 || m.to >= 56);
      pos.play(promo ? { ...m, promotion: 'queen' } : m);
      out.push(pos.clone());
    }
  }
  return out;
}
const encoded = (ps: Chess[], target: (p: Chess) => number): Encoded => {
  const feats: number[] = [], offsets = new Int32Array(ps.length + 1), white = new Uint8Array(ps.length), t = new Float64Array(ps.length);
  ps.forEach((p, i) => { const { f, n } = featsOf(p); offsets[i] = feats.length; feats.push(...f.subarray(0, n)); white[i] = p.turn === 'white' ? 1 : 0; t[i] = target(p); });
  offsets[ps.length] = feats.length;
  return { feats: Uint16Array.from(feats), offsets, white, target: t, teacher: t, result: new Float64Array(ps.length).fill(NaN), n: ps.length };
};
const cfgOf = (model: ModelKind): TrainConfig => ({ ...DEFAULT_TRAIN, model, hidden: 6, buckets: 3 });
const flip = (fen: string) => {
  const [board, turn] = fen.split(' ');
  return `${board!.split('/').reverse().map(r => [...r].map(c => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join('')).join('/')} ${turn === 'w' ? 'b' : 'w'} - - 0 1`;
};

describe('trainable models', () => {
  const ps = walk(3, 4, 90);
  it.each(MODEL_KINDS)('%s: the backward pass matches finite differences', kind => {
    const net = netOf(freshModel(cfgOf(kind), 11), DEFAULT_TRAIN), d = encoded(ps.filter((_, i) => i % 37 === 5), () => 0.5);
    const r = rng(5);
    // Move off the starting point, where symmetric values would hide a mistake.
    for (const g of net.groups) for (let k = 0; k < g.data.length; k++) g.data[k]! += (r() - 0.5) * 0.05 * Math.max(1, Math.abs(g.data[k]!));
    for (let i = 0; i < d.n; i++) {
      const grad = net.groups.map(g => new Float64Array(g.data.length));
      net.forward(d, i); net.backward(d, i, 1, grad);
      net.groups.forEach((g, gi) => {
        const live = [...grad[gi]!.keys()].filter(k => grad[gi]![k] !== 0);
        for (const k of [0, 7, 19].map(x => live[(x * 13) % Math.max(1, live.length)]).filter(x => x !== undefined)) {
          const h = 1e-5, x = g.data[k]!;
          g.data[k] = x + h; const up = net.forward(d, i); g.data[k] = x - h; const down = net.forward(d, i); g.data[k] = x;
          const slope = (up - down) / (2 * h);
          expect(Math.abs(slope - grad[gi]![k]!), `${kind} group ${gi} weight ${k}`).toBeLessThan(1e-3 * Math.max(1, Math.abs(slope)));
        }
      });
    }
  });

  it.each(MODEL_KINDS)('%s: the engine evaluates as the trainer does', kind => {
    const model = validateModel(JSON.parse(JSON.stringify(freshModel(cfgOf(kind), 4))));
    const ev = compile(model), net = netOf(model, DEFAULT_TRAIN), d = encoded(ps, () => 0.5);
    ps.forEach((p, i) => { const { f, n } = featsOf(p); expect(ev(f, n, p.turn === 'white')).toBeCloseTo(net.forward(d, i), 2); });
  });

  it('the network gives the same score whatever was evaluated before', () => {
    const model = freshModel({ ...cfgOf('nnue'), hidden: 16 }, 9), warm = compile(model);
    for (const p of [...ps, ...[...ps].reverse()]) { const { f, n } = featsOf(p); expect(warm(f, n, p.turn === 'white')).toBe(compile(model)(f, n, p.turn === 'white')); }
  });

  it.each(['tapered', 'nnue'] as const)('%s: swapping the colours and turning the board changes only the sign', kind => {
    const ev = compile(freshModel(cfgOf(kind), 21));
    for (const fen of ['r3k2r/pp3ppp/2n1b3/3p4/3P4/2N2N2/PP3PPP/R3K2R w - - 0 1', '8/5k2/3p4/1p1Pp3/1P2P3/5K2/8/8 b - - 0 1']) {
      const a = parse(fen), b = parse(flip(fen)), x = featsOf(a), y = featsOf(b);
      expect(ev(x.f, x.n, a.turn === 'white')).toBeCloseTo(-ev(y.f, y.n, b.turn === 'white'), 6);
    }
  });

  it('phase, buckets and mirroring cover their ranges', () => {
    const s = featsOf(Chess.default()), k = featsOf(parse('8/5k2/8/8/8/8/5K2/8 w - - 0 1'));
    expect([gamePhase(s.f, 0, s.n), gamePhase(k.f, 0, k.n)]).toEqual([1, 0]);
    expect([bucketOf(2, 4), bucketOf(32, 4), bucketOf(17, 4)]).toEqual([0, 3, 2]);
    for (let f = 0; f < 768; f++) expect(mirrorFeature(mirrorFeature(f))).toBe(f);
  });

  it('refuses malformed checkpoints of the new kinds', () => {
    const n = freshModel(cfgOf('nnue'), 1) as any, t = freshModel(cfgOf('tapered'), 1) as any;
    expect(() => validateModel({ ...n, w1: n.w1.map((x: number, i: number) => (i ? x : 0.5)) })).toThrow(/malformed/);
    expect(() => validateModel({ ...n, w1: n.w1.map((x: number, i: number) => (i ? x : 40_000)) })).toThrow(/malformed/);
    expect(() => validateModel({ ...n, buckets: 9 })).toThrow(/buckets/);
    expect(() => validateModel({ ...t, eg: t.eg.slice(1) })).toThrow(/malformed/);
  });

  it.each(['tapered', 'nnue'] as const)('%s learns a rule from examples and trains the same way twice', kind => {
    // Expected score from how far the kings stand from the centre files: nothing to do with material.
    const rule = (p: Chess) => { const far = (c: 'white' | 'black') => Math.abs((p.board.kingOf(c)! & 7) - 3.5); return expectedScore(120 * (far('white') - far('black'))); };
    const tr = encoded(walk(100, 40, 80), rule), va = encoded(walk(900, 10, 80), rule);
    const cfg: TrainConfig = { ...DEFAULT_TRAIN, model: kind, hidden: 8, buckets: 1, epochs: 14, batch: 64, lrCp: 6, lrAct: 0.004, lrEnd: 0.05, patience: 14, warmStart: false };
    const before = evaluateLoss(freshModel(cfg, 1), va), out = train(tr, va, cfg);
    expect(evaluateLoss(out.model, va).teacher).toBeLessThan(before.teacher * 0.35);
    expect(train(tr, va, { ...cfg, epochs: 2 }).model).toEqual(train(tr, va, { ...cfg, epochs: 2 }).model);
  });
});

describe('imported evaluations', () => {
  const line = (fen: string, cp: number | null, first: string, depth = 30) => JSON.stringify({ fen, evals: [{ depth: 5, pvs: [{ cp: 999, line: first }] }, { depth, pvs: [cp === null ? { mate: 3, line: first } : { cp, line: `${first} e7e5` }] }] });
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';
  const o = DEFAULT_IMPORT;

  it('keeps quiet positions and says why it drops the rest', () => {
    const good = importLine(line(START, 25, 'e2e4'), o);
    expect(good).toMatchObject({ cp: 25, white: true, depth: 30 });
    const drop = (l: string) => (importLine(l, o) as { drop: string }).drop;
    expect(drop('{"fen":')).toBe('unreadable');
    expect(drop(line(START, 25, 'e2e4', 12))).toBe('shallow');
    expect(drop(line(START, null, 'e2e4'))).toBe('mate');
    expect(drop(line(START, 2600, 'e2e4'))).toBe('decided');
    expect(drop(line('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -', 30, 'e4d5'))).toBe('tactical');
    expect(drop(line('8/P6k/8/8/8/8/8/K7 w - -', 900, 'a7a8q'))).toBe('tactical');
    expect(drop(line('4k3/8/8/8/8/8/4r3/4K3 w - -', 0, 'e1d1'))).toBe('inCheck');
    expect(drop(line('8/8/8/8/8/8/8/K7 w - -', 0, 'a1a2'))).toBe('illegal');
  });

  it('packs and unpacks a position exactly, and refuses a broken record', () => {
    const r = importLine(line('r1bqk2r/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq -', -37, 'e8g8'), o) as { feats: number[]; cp: number; white: boolean; depth: number };
    const b = Buffer.alloc(RECORD);
    packRecord(r, 77, b, 0);
    const d = decodeRecords(b);
    expect([...d.feats]).toEqual(r.feats);
    expect([d.white[0], d.teacher[0]]).toEqual([0, expectedScore(-37)]);
    b[8] = 0xff;
    expect(() => decodeRecords(b)).toThrow(/unknown piece/);
    expect(() => decodeRecords(b.subarray(0, 31))).toThrow(/whole number/);
  });

  it('groups positions by pawn structure, and by pieces too when few pawns are left', () => {
    expect(groupOf('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR')).toBe(groupOf('rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R'.replace('5N2', '8').replace('1R', 'NR')));
    expect(groupOf('4k3/8/8/8/8/8/4R3/4K3')).not.toBe(groupOf('4k3/8/8/8/8/8/4Q3/4K3'));
  });

  it('reads framed and plain zstd, tolerates a cut download, splits by group and trains from the result', async () => {
    const seen = new Set<string>(), lines: string[] = [];
    for (const p of walk(77, 260, 60)) {
      if (p.isCheck() || p.isEnd()) continue;
      const quiet = [...p.allDests()].flatMap(([from, to]) => [...to].filter(t => !p.board.occupied.has(t) && p.board.getRole(from) !== 'pawn').map(t => [from, t] as const))[0];
      if (!quiet) continue;
      const name = (s: number) => 'abcdefgh'[s & 7]! + ((s >> 3) + 1), board = p.board;
      const text = Array.from({ length: 8 }, (_, r) => { let out = '', gap = 0; for (let f = 0; f < 8; f++) { const q = board.get((7 - r) * 8 + f); if (!q) { gap++; continue; } if (gap) { out += gap; gap = 0; } const c = q.role === 'knight' ? 'n' : q.role[0]!; out += q.color === 'white' ? c.toUpperCase() : c; } return out + (gap || ''); }).join('/');
      const fen = `${text} ${p.turn[0]} - -`;
      if (seen.has(fen)) continue;
      seen.add(fen); lines.push(line(fen, Math.round(300 * Math.sin(seen.size)), name(quiet[0]) + name(quiet[1])));
    }
    const text = lines.join('\n') + '\n', cut = Math.floor(text.length / 2);
    const frame = (t: string) => { const z = zstdCompressSync(Buffer.from(t)), h = Buffer.alloc(12); h.writeUInt32LE(0x184d2a50, 0); h.writeUInt32LE(4, 4); h.writeUInt32LE(z.length, 8); return Buffer.concat([h, z]); };
    const framed = Buffer.concat([frame(text.slice(0, cut)), frame(text.slice(cut))]);
    writeFileSync(join(dir, 'framed.jsonl.zst'), framed); writeFileSync(join(dir, 'cut.jsonl.zst'), framed.subarray(0, framed.length - 50)); writeFileSync(join(dir, 'plain.jsonl'), text);
    writeFileSync(join(dir, 'one.jsonl.zst'), zstdCompressSync(Buffer.from(text)));
    const opts = { ...o, valFraction: 0.2, testFraction: 0.2 };
    const all = await importEvals([join(dir, 'framed.jsonl.zst')], join(dir, 'a'), opts, 'test'), total = (m: typeof all) => m.counts.train.samples + m.counts.val.samples + m.counts.test.samples;
    expect(total(all)).toBe(lines.length);
    expect(all.source[0]).toMatchObject({ complete: true, bytesRead: framed.length });
    const plain = await importEvals([join(dir, 'plain.jsonl')], join(dir, 'b'), opts), one = await importEvals([join(dir, 'one.jsonl.zst')], join(dir, 'c'), opts);
    expect([plain.files, one.files]).toEqual([all.files, all.files]);
    const part = await importEvals([join(dir, 'cut.jsonl.zst')], join(dir, 'd'), opts);
    expect(part.source[0]!.complete).toBe(false);
    expect(total(part)).toBeGreaterThan(0); expect(total(part)).toBeLessThan(lines.length);
    await expect(importEvals([join(dir, 'plain.jsonl')], join(dir, 'a'), opts)).rejects.toThrow(/never overwritten/);
    const ids = (s: 'train' | 'val' | 'test') => { const b = readFileSync(join(dir, 'a', `${s}.bin`)); return new Set(Array.from({ length: b.length / RECORD }, (_, i) => b.readUInt32LE(i * RECORD + 28))); };
    const tr = ids('train');
    for (const s of ['val', 'test'] as const) for (const g of ids(s)) expect(tr.has(g)).toBe(false);
    const r = await trainModel({ data: join(dir, 'a'), registry: join(dir, 'reg'), cfg: { ...DEFAULT_TRAIN, model: 'nnue', hidden: 4, epochs: 1 }, init: null, note: 'packed' });
    expect(r.kind).toBe('nnue');
    expect(new ModelRegistry(join(dir, 'reg')).read().models[0]!.dataset!.version).toBe(all.version);
    const bytes = readFileSync(join(dir, 'b', 'train.bin')); bytes[0]! ^= 1; writeFileSync(join(dir, 'b', 'train.bin'), bytes);
    expect(() => loadPacked(join(dir, 'b'), 'train')).toThrow(/checksum/);
  });
});
