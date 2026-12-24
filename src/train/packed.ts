// Large sets of already evaluated positions, such as the Lichess open database's evaluations (public domain, CC0), as a
// compact training dataset:
//
//   import-evals  evaluations.jsonl[.zst] -> dataset dir   quiet positions with a deep score, split without leaks, checksummed
//   visited       dataset + model -> dataset dir          the positions that model's own search asks it about (visited.ts)
//
// Each position takes 32 bytes: an occupancy bitboard (8), a piece code for each occupied square in ascending order (16), the
// score in centipawns from White's side (2), the side to move (1), the depth (1) and its split group (4), little-endian.
// Imported lines are untrusted input: every position must parse, be legal and hold at most 32 pieces, or it is dropped.
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import * as zlib from 'node:zlib';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { Role } from 'chessops/types';
import { expectedScore, featureIndex } from '../mini/model.ts';
import { sha256Hex, unitHash } from './rng.ts';
import type { Encoded } from './trainer.ts';

export const RECORD = 32;
const ROLE: Record<Role, number> = { pawn: 0, knight: 1, bishop: 2, rook: 3, queen: 4, king: 5 };
const SKIPPABLE = 0x184d2a50, MAX_FRAME = 256 << 20;

export interface SplitOptions { seed: number; valFraction: number; testFraction: number }
export interface ImportOptions extends SplitOptions {
  /** Shallowest search accepted. */ minDepth: number;
  /** Largest score kept, in centipawns: a static evaluation has nothing to learn from a decided position. */ maxAbsCp: number;
  /** Stop after this many kept positions; null reads everything. */ max: number | null;
}
export const DEFAULT_IMPORT: ImportOptions = { minDepth: 20, maxAbsCp: 2000, max: null, seed: 1, valFraction: 0.02, testFraction: 0.02 };

export interface PackedManifest {
  format: 'ucrn-packed-dataset-1'; version: string;
  source: Record<string, unknown>[];
  options: SplitOptions & Record<string, unknown>; splitRule: string;
  counts: Record<Split, { samples: number; groups: number }>;
  dropped: Record<string, number>;
  files: Record<Split, { file: string; sha256: string; bytes: number }>;
}
type Split = 'train' | 'val' | 'test';
const SPLITS: Split[] = ['train', 'val', 'test'];

interface Lines { lines: AsyncIterable<string>; report(): { bytesRead: number; sha256: string; complete: boolean } }

/**
 * The lines of a text file or a zstd file. A file made of many frames, each announced by its size (as pzstd writes them), is read
 * a frame at a time, so the first part of a very large download is usable: a cut last frame is left out and reported.
 */
export function openLines(path: string): Lines {
  const size = statSync(path).size, hash = createHash('sha256');
  let bytesRead = 0, complete = true;
  const report = () => ({ bytesRead, sha256: hash.copy().digest('hex'), complete });
  const head = Buffer.alloc(12), fd = openSync(path, 'r');
  const got = readSync(fd, head, 0, 12, 0);
  if (path.endsWith('.zst') && got === 12 && head.readUInt32LE(0) === SKIPPABLE && head.readUInt32LE(4) === 4) {
    async function* frames() {
      let carry = Buffer.alloc(0), at = 0;
      try {
        while (at + 12 <= size) {
          readSync(fd, head, 0, 12, at);
          if (head.readUInt32LE(0) !== SKIPPABLE || head.readUInt32LE(4) !== 4) throw new Error(`${path}: unexpected data at byte ${at}`);
          const n = head.readUInt32LE(8);
          if (n > MAX_FRAME) throw new Error(`${path}: a compressed block of ${n} bytes is too large`);
          if (at + 12 + n > size) break;
          const frame = Buffer.alloc(n);
          readSync(fd, frame, 0, n, at + 12);
          hash.update(head).update(frame);
          at += 12 + n; bytesRead = at; complete = at === size;
          const text = Buffer.concat([carry, zlib.zstdDecompressSync(frame, { maxOutputLength: 4 * MAX_FRAME })]);
          let from = 0;
          for (let nl = text.indexOf(10); nl >= 0; nl = text.indexOf(10, from)) { yield text.toString('utf8', from, nl); from = nl + 1; }
          carry = Buffer.from(text.subarray(from));
        }
        complete = at === size;
        if (complete && carry.length) yield carry.toString('utf8');
      } finally { closeSync(fd); }
    }
    return { lines: frames(), report };
  }
  closeSync(fd);
  const raw = createReadStream(path);
  raw.on('data', c => { hash.update(c); bytesRead += c.length; });
  const text = path.endsWith('.zst') ? raw.pipe(zlib.createZstdDecompress()) : raw;
  return { lines: createInterface({ input: text, crlfDelay: Infinity }), report };
}

/**
 * Positions that share a pawn structure share a split, because the database holds many positions from one analysed game and
 * their scores are nearly the same. With fewer than three pawns the structure says little, so the pieces are added to it.
 */
export function groupOf(placement: string): string {
  const pawns = placement.replace(/[^pP/1-8]/g, '1');
  return (placement.match(/p/gi)?.length ?? 0) >= 3 ? pawns : `${pawns} ${[...placement.replace(/[^a-zA-Z]/g, '')].sort().join('')}`;
}

interface Evaluation { depth: number; pvs: { cp?: number; line?: string }[] }
export type Imported = { drop: string } | { feats: number[]; cp: number; white: boolean; depth: number; placement: string };

/** One database line as a training position, or why it is left out. */
export function importLine(line: string, o: Pick<ImportOptions, 'minDepth' | 'maxAbsCp'>): Imported {
  let x: { fen?: unknown; evals?: unknown };
  try { x = JSON.parse(line); } catch { return { drop: 'unreadable' }; }
  if (typeof x?.fen !== 'string' || !Array.isArray(x.evals)) return { drop: 'unreadable' };
  let best: Evaluation | undefined;
  for (const e of x.evals as Evaluation[]) if (e && Number.isInteger(e.depth) && Array.isArray(e.pvs) && e.pvs.length && (!best || e.depth > best.depth)) best = e;
  if (!best || best.depth < o.minDepth) return { drop: 'shallow' };
  const pv = best.pvs[0]!;
  if (pv.cp === undefined || pv.cp === null) return { drop: 'mate' };
  if (!Number.isInteger(pv.cp)) return { drop: 'unreadable' };
  if (Math.abs(pv.cp) > o.maxAbsCp) return { drop: 'decided' };
  const first = typeof pv.line === 'string' ? /^([a-h][1-8])([a-h][1-8])([nbrq])?(?: |$)/.exec(pv.line) : null;
  if (!first) return { drop: 'unreadable' };
  const setup = parseFen(x.fen);
  if (setup.isErr) return { drop: 'illegal' };
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr || pos.value.board.occupied.size() > 32) return { drop: 'illegal' };
  const p = pos.value, sq = (s: string) => (s.charCodeAt(1) - 49) * 8 + s.charCodeAt(0) - 97;
  const from = sq(first[1]!), to = sq(first[2]!), them = p.board[p.turn === 'white' ? 'black' : 'white'];
  // The best move takes or promotes: the score rests on a tactic that a static evaluation cannot see.
  if (first[3] || them.has(to) || (p.board.getRole(from) === 'pawn' && (from & 7) !== (to & 7))) return { drop: 'tactical' };
  if (p.isCheck()) return { drop: 'inCheck' };
  const feats: number[] = [];
  for (const s of p.board.occupied) { const q = p.board.get(s)!; feats.push(featureIndex(q.color === 'white', ROLE[q.role], s)); }
  return { feats, cp: pv.cp, white: p.turn === 'white', depth: Math.min(255, best.depth), placement: x.fen.split(' ')[0]! };
}

export function packRecord(r: { feats: number[]; cp: number; white: boolean; depth: number }, group: number, out: Buffer, at: number) {
  let lo = 0, hi = 0;
  out.fill(0, at, at + RECORD);
  r.feats.forEach((f, i) => {
    const s = f & 63;
    if (s < 32) lo |= 1 << s; else hi |= 1 << (s - 32);
    out[at + 8 + (i >> 1)]! |= (f >> 6) << (i & 1 ? 4 : 0);
  });
  out.writeUInt32LE(lo >>> 0, at); out.writeUInt32LE(hi >>> 0, at + 4);
  out.writeInt16LE(r.cp, at + 24); out[at + 26] = r.white ? 1 : 0; out[at + 27] = r.depth; out.writeUInt32LE(group, at + 28);
}

/** Decodes packed records into the trainer's form. A record that is not a possible board is an error: the file is not what it claims. */
export function decodeRecords(b: Buffer): Encoded {
  if (b.length % RECORD) throw new Error('the packed file is not a whole number of records');
  const n = b.length / RECORD, offsets = new Int32Array(n + 1), white = new Uint8Array(n), teacher = new Float64Array(n);
  const count = (x: number) => { let c = 0; for (; x; x &= x - 1) c++; return c; };
  let total = 0;
  for (let i = 0; i < n; i++) { offsets[i] = total; total += count(b.readUInt32LE(i * RECORD)) + count(b.readUInt32LE(i * RECORD + 4)); }
  offsets[n] = total;
  const feats = new Uint16Array(total);
  for (let i = 0; i < n; i++) {
    const at = i * RECORD;
    let k = offsets[i]!, j = 0;
    if (offsets[i + 1]! - k > 32) throw new Error(`record ${i} holds more than 32 pieces`);
    for (let half = 0; half < 2; half++) for (let bits = b.readUInt32LE(at + half * 4); bits; bits = (bits & (bits - 1)) >>> 0, j++) {
      const s = half * 32 + 31 - Math.clz32(bits & -bits), code = (b[at + 8 + (j >> 1)]! >> (j & 1 ? 4 : 0)) & 15;
      if (code > 11) throw new Error(`record ${i} holds an unknown piece`);
      feats[k++] = code * 64 + s;
    }
    white[i] = b[at + 26]!;
    teacher[i] = expectedScore(b.readInt16LE(at + 24));
  }
  return { feats, offsets, white, target: teacher, teacher, result: new Float64Array(n).fill(NaN), n };
}

/** Collects positions, sorts them into splits by pawn structure, drops repeats, and writes the dataset folder. */
export class PackedWriter {
  kept = 0;
  readonly dropped: Record<string, number> = {};
  private chunks: Record<Split, Buffer[]> = { train: [], val: [], test: [] };
  private counts: Record<Split, number> = { train: 0, val: 0, test: 0 };
  private groups: Record<Split, Set<number>> = { train: new Set(), val: new Set(), test: new Set() };
  private seen = new Set<string>();

  constructor(private dir: string, private o: SplitOptions) {
    if (existsSync(join(dir, 'manifest.json'))) throw new Error(`${dir} already holds a dataset; datasets are never overwritten. Choose a new directory.`);
  }
  drop(why: string) { this.dropped[why] = (this.dropped[why] ?? 0) + 1; }
  /** Whether this position is already in, so that a caller can skip scoring it. */
  has(placement: string, white: boolean) { return this.seen.has(`${placement}${white ? 'w' : 'b'}`); }

  add(r: { feats: number[]; cp: number; white: boolean; depth: number; placement: string }) {
    if (this.has(r.placement, r.white)) return this.drop('duplicate');
    this.seen.add(`${r.placement}${r.white ? 'w' : 'b'}`);
    const { seed, testFraction, valFraction } = this.o;
    const name = groupOf(r.placement), u = unitHash(`${seed}:${name}`), group = parseInt(sha256Hex(name).slice(0, 8), 16);
    const split: Split = u < testFraction ? 'test' : u < testFraction + valFraction ? 'val' : 'train';
    const i = this.counts[split]++ % 4096;
    if (i === 0) this.chunks[split].push(Buffer.alloc(4096 * RECORD));
    packRecord(r, group, this.chunks[split].at(-1)!, i * RECORD);
    this.groups[split].add(group); this.kept++;
  }

  finish(source: PackedManifest['source'], options: PackedManifest['options']): PackedManifest {
    mkdirSync(this.dir, { recursive: true });
    const files = {} as PackedManifest['files'], counts = {} as PackedManifest['counts'];
    for (const s of SPLITS) {
      const data = Buffer.concat(this.chunks[s]).subarray(0, this.counts[s] * RECORD);
      writeFileSync(join(this.dir, `${s}.bin`), data);
      files[s] = { file: `${s}.bin`, sha256: sha256Hex(data), bytes: data.length };
      counts[s] = { samples: this.counts[s], groups: this.groups[s].size };
    }
    const body: Omit<PackedManifest, 'version'> = { format: 'ucrn-packed-dataset-1', source, options,
      splitRule: 'split = sha256(seed:pawn structure) against test/val fractions; with fewer than three pawns, the pieces on the board are part of the structure',
      counts, dropped: this.dropped, files };
    const manifest: PackedManifest = { ...body, version: sha256Hex(JSON.stringify(body)) };
    writeFileSync(join(this.dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  }
}

/** Reads evaluation files into a new packed dataset folder. */
export async function importEvals(files: string[], dir: string, o: ImportOptions, note = '', log: (s: string) => void = () => {}): Promise<PackedManifest> {
  const w = new PackedWriter(dir, o), source: PackedManifest['source'] = [];
  let read = 0;
  for (const file of files) {
    if (o.max !== null && w.kept >= o.max) break;
    const { lines, report } = openLines(file);
    for await (const line of lines) {
      if (!line) continue;
      if (++read % 500_000 === 0) log(`${read} positions read, ${w.kept} kept`);
      const r = importLine(line, o);
      if ('drop' in r) { w.drop(r.drop); continue; }
      w.add(r);
      if (w.kept === o.max) break;
    }
    source.push({ file: basename(file), bytes: statSync(file).size, ...report(), note });
  }
  return w.finish(source, { ...o });
}

export const isPacked = (dir: string) => { try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).format === 'ucrn-packed-dataset-1'; } catch { return false; } };

/** The piece-placement field of a FEN, from feature numbers. */
export function placementOf(feats: ArrayLike<number>): string {
  const at = new Array<string>(64).fill('');
  for (let i = 0; i < feats.length; i++) { const f = feats[i]!, c = 'pnbrqk'[(f >> 6) % 6]!; at[f & 63] = f < 384 ? c.toUpperCase() : c; }
  return Array.from({ length: 8 }, (_, r) => at.slice((7 - r) * 8, (8 - r) * 8).map(p => p || '1').join('').replace(/1+/g, m => String(m.length))).join('/');
}

/** Several sets of positions as one. */
export function joinSets(sets: Encoded[]): Encoded {
  if (sets.length === 1) return sets[0]!;
  const n = sets.reduce((t, s) => t + s.n, 0), offsets = new Int32Array(n + 1);
  const cat = <T extends Uint16Array | Uint8Array | Float64Array>(make: new (n: number) => T, get: (s: Encoded) => T) => {
    const out = new make(sets.reduce((t, s) => t + get(s).length, 0)); let at = 0; for (const s of sets) { out.set(get(s), at); at += get(s).length; } return out; };
  let i = 0, base = 0;
  for (const s of sets) { for (let k = 0; k < s.n; k++) offsets[i++] = base + s.offsets[k]!; base += s.offsets[s.n]!; }
  offsets[n] = base;
  const target = cat(Float64Array, s => s.target), teacher = cat(Float64Array, s => s.teacher);
  return { feats: cat(Uint16Array, s => s.feats), offsets, white: cat(Uint8Array, s => s.white), target, teacher, result: cat(Float64Array, s => s.result), n };
}

/** Loads one split after checking the manifest's version and the file's checksum. */
export function loadPacked(dir: string, split: Split): { manifest: PackedManifest; data: Encoded } {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as PackedManifest;
  const { version, ...body } = manifest;
  if (sha256Hex(JSON.stringify(body)) !== version) throw new Error(`${dir}/manifest.json does not match its version hash.`);
  const bytes = readFileSync(join(dir, `${split}.bin`));
  if (sha256Hex(bytes) !== manifest.files[split].sha256) throw new Error(`${split}.bin does not match the checksum in the manifest.`);
  return { manifest, data: decodeRecords(bytes) };
}
