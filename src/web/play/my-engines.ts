// Engines a visitor adds from their own computer. They are kept in this browser's IndexedDB and never sent to the server, so no
// one else can see or play them. Only WASI WebAssembly programs are accepted, with or without wasi-threads: such a program can
// call nothing but the few functions in engine/wasi-proc.ts, so a hostile file cannot reach the page, the network or the
// visitor's account.
import { Chess } from 'chessops/chess';
import { parseUci } from 'chessops/util';
import { loadWasiEngine } from '../../engine/load.ts';
import { usesThreads } from '../../engine/wasi-proc.ts';
import type { UciEngine } from '../../engine/uci-engine.ts';

export interface MyEngine { id: string; name: string; fileName: string; sizeBytes: number; sha256: string; chess960: boolean; addedAt: number; /** Built with wasi-threads. */ threads?: boolean }
interface Stored extends MyEngine { bytes: ArrayBuffer }

export const MAX_ENGINE_BYTES = 300 * 1024 * 1024;
const DB = 'ucrn-my-engines', STORE = 'engines';

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('This browser would not open its storage.'));
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const req = run(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error ?? new Error('This browser could not save the engine.'));
    });
  } finally { d.close(); }
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function listMyEngines(): Promise<MyEngine[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const all = await tx<Stored[]>('readonly', s => s.getAll() as IDBRequest<Stored[]>);
    return all.map(({ bytes: _, ...meta }) => meta).sort((a, b) => a.addedAt - b.addedAt);
  } catch { return []; }
}

export const removeMyEngine = (id: string) => tx('readwrite', s => s.delete(id));

/** Starts a saved engine, after checking the stored bytes are still the ones that passed the checks. */
export async function startMyEngine(id: string): Promise<UciEngine> {
  const e = await tx<Stored | undefined>('readonly', s => s.get(id) as IDBRequest<Stored | undefined>);
  if (!e) throw new Error('That engine is no longer saved in this browser.');
  if (hex(await crypto.subtle.digest('SHA-256', e.bytes)) !== e.sha256) throw new Error('The saved engine file has changed since it was added. Remove it and add it again.');
  return loadWasiEngine(e.bytes);
}

async function unpacked(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  const h = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (h[0] !== 0x1f || h[1] !== 0x8b) return bytes;
  try { return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); }
  catch { throw new Error('The file looks gzipped but could not be unpacked.'); }
}

/** What is wrong with this module as a UCI engine for this page, or null if it is the right kind of program. */
export function wasiProblem(module: WebAssembly.Module): string | null {
  const imports = WebAssembly.Module.imports(module);
  const allowed = (i: WebAssembly.ModuleImportDescriptor) => i.kind === 'memory' ||
    (i.kind === 'function' && (i.module === 'wasi_snapshot_preview1' || (i.module === 'wasi' && i.name === 'thread-spawn')));
  const foreign = [...new Set(imports.filter(i => !allowed(i)).map(i => i.module))];
  if (foreign.length) return `It needs "${foreign.slice(0, 3).join('", "')}", so it is not a WASI program. Engines built with Emscripten come with their own JavaScript loader, which this page does not run. Build for wasm32-wasi, with or without wasi-threads.`;
  const memories = imports.filter(i => i.kind === 'memory');
  if (memories.length > 1) return 'It expects more than one memory from outside, which no WASI program does.';
  const exports = WebAssembly.Module.exports(module).map(e => e.name);
  if (!exports.includes('_start')) return 'It has no "_start" entry point, so it is not a WASI command program.';
  if (!memories.length && !exports.includes('memory')) return 'It neither exports its memory nor expects one from outside, so its output could not be read.';
  if (usesThreads(module)) {
    if (!memories.length) return 'It starts threads but does not import its memory, so the threads could not share it. Link it with --import-memory and --shared-memory.';
    if (!exports.includes('wasi_thread_start')) return 'It starts threads but has no "wasi_thread_start" export, so they would have nowhere to begin.';
  }
  return null;
}

/** Checks a file as an engine and, if it passes, saves it in this browser. Progress is reported in words. */
export async function addMyEngine(file: File, progress: (step: string) => void): Promise<MyEngine> {
  if (file.size > MAX_ENGINE_BYTES) throw new Error(`The file is larger than ${MAX_ENGINE_BYTES / 1024 / 1024} MB.`);
  progress('Reading the file');
  const original = await file.arrayBuffer();
  const raw = await unpacked(original);
  if (raw.byteLength > MAX_ENGINE_BYTES) throw new Error(`Unpacked, the engine is larger than ${MAX_ENGINE_BYTES / 1024 / 1024} MB.`);
  progress('Checking that it is a WebAssembly program');
  let module: WebAssembly.Module;
  try { module = await WebAssembly.compile(raw); } catch { throw new Error('This is not a WebAssembly file this browser can load. Add a .wasm file (or a gzipped .wasm.gz).'); }
  const problem = wasiProblem(module);
  if (problem) throw new Error(problem);
  progress('Starting it and asking for its name (UCI)');
  const engine = await loadWasiEngine(raw).catch(e => { throw new Error(`It did not answer as a UCI engine: ${(e as Error).message}`); });
  try {
    progress('Asking it for a move');
    const r = await engine.analyse({ fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', limit: { type: 'movetime', value: 300 } }, { wallTimeoutMs: 20_000 });
    const move = r.bestMove ? parseUci(r.bestMove) : undefined;
    if (r.completion !== 'complete' || !move || !Chess.default().isLegal(move)) throw new Error(`It did not return a legal move from the starting position (${r.error ?? r.bestMove ?? r.completion}).`);
    const sha256 = hex(await crypto.subtle.digest('SHA-256', raw));
    const entry: Stored = {
      id: sha256, sha256, bytes: raw, sizeBytes: raw.byteLength, fileName: file.name.slice(0, 120), addedAt: Date.now(),
      name: (engine.idName || file.name.replace(/\.wasm(\.gz)?$/i, '')).slice(0, 60),
      chess960: engine.options.some(o => o.name === 'UCI_Chess960'),
      threads: usesThreads(module),
    };
    progress('Saving it in this browser');
    await tx('readwrite', s => s.put(entry));
    const { bytes: _, ...meta } = entry;
    return meta;
  } finally { engine.dispose(); }
}
