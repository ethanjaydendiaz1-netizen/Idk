// WASI engines as long-lived processes (src/engine/wasi-proc.ts), with wasi-threads: the upload checks for threaded builds,
// stdin, and, when the files are present (engines/pawnocchio-wasm/out/), the real threaded and single-thread pawnocchio
// builds running with Node worker threads.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { makeUci, parseUci } from 'chessops/util';
import { UciEngine } from '../src/engine/uci-engine.ts';
import { memoryImport, Stdin, usesThreads } from '../src/engine/wasi-proc.ts';
import { RELEASE_PACKAGES } from '../src/shared/release.ts';
import { wasiProblem } from '../src/web/play/my-engines.ts';
import { startProcess, type Running } from './helpers/wasi-node.ts';

const root = new URL('..', import.meta.url).pathname;
const threadsPkg = RELEASE_PACKAGES.find(p => p.id === 'pawnocchio-2.0.1-wasm-threads')!;
const singlePkg = RELEASE_PACKAGES.find(p => p.id === 'pawnocchio-2.0.1-wasm')!;
const binaries = (p: typeof threadsPkg) => p.files.filter(f => f.role === 'binary');
const present = (p: typeof threadsPkg) => binaries(p).every(f => existsSync(join(root, f.from)));
const unpack = (p: typeof threadsPkg) => {
  const parts = binaries(p).map(f => readFileSync(join(root, f.from)));
  binaries(p).forEach((f, i) => expect(createHash('sha256').update(parts[i]!).digest('hex')).toBe(f.sha256));
  return new Uint8Array(gunzipSync(Buffer.concat(parts)));
};

// A tiny module encoder: imported functions, an imported or own memory, and exports. Bodies are never needed.
const leb = (n: number) => { const out: number[] = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return out; };
const str = (s: string) => [...leb(s.length), ...Buffer.from(s)];
const section = (id: number, body: number[]) => [id, ...leb(body.length), ...body];
function wasm(o: { funcs: { m: string; n: string; returns?: boolean }[]; memory?: { m: string; n: string; shared: boolean; min: number; max: number }; ownMemory?: boolean; exports: { name: string; kind: 'func' | 'memory'; index: number }[] }) {
  const types = section(1, [2, 0x60, 1, 0x7f, 0, 0x60, 1, 0x7f, 1, 0x7f]);
  const imports: number[] = [];
  for (const f of o.funcs) imports.push(...str(f.m), ...str(f.n), 0, f.returns ? 1 : 0);
  if (o.memory) imports.push(...str(o.memory.m), ...str(o.memory.n), 2, o.memory.shared ? 3 : 1, ...leb(o.memory.min), ...leb(o.memory.max));
  const count = o.funcs.length + (o.memory ? 1 : 0);
  const exports: number[] = [];
  for (const e of o.exports) exports.push(...str(e.name), e.kind === 'func' ? 0 : 2, ...leb(e.index));
  return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, ...types, ...section(2, [...leb(count), ...imports]),
    ...(o.ownMemory ? section(5, [1, 0, 1]) : []), ...section(7, [...leb(o.exports.length), ...exports])]);
}
const procExit = { m: 'wasi_snapshot_preview1', n: 'proc_exit' };
const spawn = { m: 'wasi', n: 'thread-spawn', returns: true };
const sharedMemory = { m: 'env', n: 'memory', shared: true, min: 1, max: 2 };

describe('engines visitors add themselves, built with threads', () => {
  it('accepts a wasi-threads command program and reads the memory it expects', () => {
    const bytes = wasm({ funcs: [procExit, spawn], memory: sharedMemory, exports: [{ name: '_start', kind: 'func', index: 0 }, { name: 'wasi_thread_start', kind: 'func', index: 0 }] });
    const module = new WebAssembly.Module(bytes);
    expect(usesThreads(module)).toBe(true);
    expect(wasiProblem(module)).toBeNull();
    expect(memoryImport(bytes)).toEqual({ module: 'env', name: 'memory', initial: 1, maximum: 2, shared: true });
  });
  it('refuses threads without a shared imported memory, or without a place for them to start', () => {
    const own = wasm({ funcs: [procExit, spawn], ownMemory: true, exports: [{ name: '_start', kind: 'func', index: 0 }, { name: 'wasi_thread_start', kind: 'func', index: 0 }, { name: 'memory', kind: 'memory', index: 0 }] });
    expect(wasiProblem(new WebAssembly.Module(own))).toMatch(/does not import its memory/);
    const noStart = wasm({ funcs: [procExit, spawn], memory: sharedMemory, exports: [{ name: '_start', kind: 'func', index: 0 }] });
    expect(wasiProblem(new WebAssembly.Module(noStart))).toMatch(/wasi_thread_start/);
  });
  it('still refuses anything that needs functions other than WASI and thread-spawn', () => {
    const emscripten = wasm({ funcs: [procExit, { m: 'env', n: 'emscripten_notify_memory_growth' }], exports: [{ name: '_start', kind: 'func', index: 0 }] });
    expect(wasiProblem(new WebAssembly.Module(emscripten))).toMatch(/Emscripten/);
    const otherSpawn = wasm({ funcs: [procExit, { m: 'wasi', n: 'sock_open', returns: true }], memory: sharedMemory, exports: [{ name: '_start', kind: 'func', index: 0 }] });
    expect(wasiProblem(new WebAssembly.Module(otherSpawn))).toMatch(/not a WASI program/);
  });
});

describe('stdin shared with an engine thread', () => {
  it('hands over commands in order across the end of its ring, and ends after close', () => {
    const s = new Stdin(new SharedArrayBuffer(16 + 8));
    const read = (n: number) => { const b = new Uint8Array(n); return new TextDecoder().decode(b.subarray(0, s.read(b, n))); };
    s.write('uci\n');
    expect(read(64)).toBe('uci\n');
    s.write('go 10\n');
    expect(read(3)).toBe('go ');
    expect(read(64)).toBe('10\n');
    expect(() => s.write('far too long\n')).toThrow(/not reading/);
    s.close();
    expect(read(64)).toBe('');
  });
});

describe('pawnocchio browser packages', () => {
  it('pins the threaded build next to the single-thread one, with both patches as licence-side files', () => {
    expect(threadsPkg.threaded).toBe(true);
    expect(threadsPkg.family).toBe('wasi-uci');
    for (const f of binaries(threadsPkg)) expect(f.sizeBytes).toBeLessThan(25 * 1024 * 1024);
    expect(threadsPkg.files.filter(f => f.role === 'license').map(f => f.path)).toEqual(['LICENSE.txt', 'NETWORK-LICENSE.txt', 'wasm-threads.patch', 'zig-std-threads.patch']);
    for (const f of threadsPkg.files.filter(f => f.role === 'license')) expect(createHash('sha256').update(readFileSync(join(root, f.from))).digest('hex')).toBe(f.sha256);
    // The single-thread package is unchanged, so builds already approved with it still match.
    expect(singlePkg.files.map(f => f.sha256)).toContain('74aee63308afbb9a7f6907ccca79f72ee1d983944773e5921f9a1f674517fa33');
  });
});

const legalAfter = (fen: string | null, moves: string[], best: string) => {
  const pos = fen ? Chess.fromSetup(parseFen(fen).unwrap()).unwrap() : Chess.default();
  for (const m of moves) pos.play(parseUci(m)!);
  return pos.isLegal(parseUci(best)!);
};
const bestOf = (line: string) => line.split(' ')[1]!;
const withEngine = async (bytes: Uint8Array, module: WebAssembly.Module, run: (r: Running) => Promise<void>) => {
  const r = await startProcess(bytes, module);
  try { await r.until('uciok', 'uci'); await run(r); } finally { r.proc.terminate(); }
};

describe.skipIf(!present(threadsPkg))('pawnocchio 2.0.1 with WebAssembly threads', () => {
  const bytes = present(threadsPkg) ? unpack(threadsPkg) : new Uint8Array();
  const module = present(threadsPkg) ? new WebAssembly.Module(bytes) : (null as unknown as WebAssembly.Module);

  it('is a wasi-threads program a visitor could add, with a shared memory of at most 1 GiB', () => {
    expect(usesThreads(module)).toBe(true);
    expect(wasiProblem(module)).toBeNull();
    expect(memoryImport(bytes)).toMatchObject({ module: 'env', name: 'memory', shared: true, maximum: 16384 });
  });

  it('searches with four threads, each its own worker, and stops at once when told', async () => {
    await withEngine(bytes, module, async r => {
      await r.until('readyok', 'setoption name Threads value 4', 'isready');
      expect(r.proc.threadCount).toBe(5);
      r.proc.send('position startpos moves e2e4');
      r.proc.send('go infinite');
      await new Promise(res => setTimeout(res, 1500));
      const t = performance.now();
      const best = await r.until('bestmove', 'stop');
      expect(performance.now() - t).toBeLessThan(1000);
      expect(legalAfter(null, ['e2e4'], bestOf(best))).toBe(true);
      expect(r.lines.some(l => / depth (1[0-9]|[2-9][0-9]) /.test(l))).toBe(true);
    });
  }, 60_000);

  it('plays legal moves through a game while its thread count changes, then quits cleanly', async () => {
    await withEngine(bytes, module, async r => {
      const moves: string[] = [];
      for (let ply = 0; ply < 12; ply++) {
        await r.until('readyok', 'isready'); // the thread that printed "bestmove" may still be going idle
        if (ply % 4 === 0) await r.until('readyok', `setoption name Threads value ${1 + ply / 4}`, 'isready');
        r.proc.send(`position startpos${moves.length ? ` moves ${moves.join(' ')}` : ''}`);
        const best = bestOf(await r.until('bestmove', ply % 2 ? 'go movetime 100' : 'go nodes 20000'));
        expect(legalAfter(null, moves, best), `${best} after ${moves.join(' ')}`).toBe(true);
        moves.push(makeUci(parseUci(best)!));
      }
      expect(r.proc.threadCount).toBe(4);
      await r.until('readyok', 'isready');
      await r.until('readyok', 'setoption name Threads value 1', 'isready');
      // A finished thread's worker is closed when its last message arrives, which can be just after "readyok".
      for (let k = 0; r.proc.threadCount > 2 && k < 50; k++) await new Promise(res => setTimeout(res, 20));
      expect(r.proc.threadCount).toBe(2);
      r.proc.send('quit');
      expect((await r.ended).code).toBe(0);
    });
  }, 120_000);

  it('repeats a one-thread node-limited search exactly, when each new game starts the moment the last search answers', async () => {
    const r = await startProcess(bytes, module);
    const engine = new UciEngine({ post: c => r.proc.send(c), listen(line) { r.onLine = line; }, terminate: () => r.proc.terminate() });
    try {
      await engine.start();
      const once = async () => {
        const x = await engine.analyse({ fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', limit: { type: 'nodes', value: 30_000 } });
        return [...x.rawLines.filter(l => l.startsWith('info depth')).map(l => l.replace(/ (nps|time|hashfull) \d+/g, '')), x.bestMove];
      };
      const first = await once();
      expect(first.length).toBeGreaterThan(5);
      for (let k = 0; k < 12; k++) expect(await once()).toEqual(first);
    } finally { engine.dispose(); }
  }, 60_000);

  it('plays Chess960 castling and keeps to a time limit with threads', async () => {
    await withEngine(bytes, module, async r => {
      await r.until('readyok', 'setoption name UCI_Chess960 value true', 'setoption name Threads value 3', 'isready');
      const fen = 'bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9';
      const t = performance.now();
      const best = await r.until('bestmove', `position fen ${fen}`, 'go movetime 300');
      expect(performance.now() - t).toBeLessThan(2000);
      expect(legalAfter(fen, [], bestOf(best))).toBe(true);
    });
  }, 60_000);

  it('ends every thread when terminated', async () => {
    const r = await startProcess(bytes, module);
    await r.until('readyok', 'uci', 'setoption name Threads value 3', 'isready');
    expect(r.proc.threadCount).toBe(4);
    r.proc.terminate();
    expect(r.proc.threadCount).toBe(0);
  }, 60_000);
});

describe.skipIf(!present(singlePkg))('pawnocchio 2.0.1 single-thread build as a process', () => {
  const bytes = present(singlePkg) ? unpack(singlePkg) : new Uint8Array();
  const module = present(singlePkg) ? new WebAssembly.Module(bytes) : (null as unknown as WebAssembly.Module);

  it('runs without threads, keeping one instance for many searches', async () => {
    expect(usesThreads(module)).toBe(false);
    await withEngine(bytes, module, async r => {
      const moves: string[] = [];
      for (let ply = 0; ply < 6; ply++) {
        const best = bestOf(await r.until('bestmove', `position startpos${moves.length ? ` moves ${moves.join(' ')}` : ''}`, 'go nodes 5000'));
        expect(legalAfter(null, moves, best)).toBe(true);
        moves.push(best);
      }
      expect(r.proc.threadCount).toBe(1);
    });
  }, 60_000);
});
