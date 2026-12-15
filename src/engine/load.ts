// Loads a shipped engine into a Web Worker, running exactly the bytes whose hashes were checked.
import { UciEngine, type Transport } from './uci-engine.ts';
import { matchPackage, type ReleasePackage } from '../shared/release.ts';
import { usesThreads, WasiProcess, type ThreadWorker } from './wasi-proc.ts';

export interface Runnable { base: string; files: { path: string; role: string; sha256: string; sizeBytes: number }[] }

async function verified(base: string, f: Runnable['files'][number]): Promise<ArrayBuffer> {
  const res = await fetch(base + f.path);
  if (!res.ok) throw new Error(`Engine file ${f.path} could not be downloaded (${res.status}).`);
  const bytes = await res.arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (bytes.byteLength !== f.sizeBytes || digest !== f.sha256) throw new Error(`Engine file ${f.path} does not match its registered hash. It was not run.`);
  return bytes;
}

export function workerTransport(worker: Worker, cleanup: () => void = () => {}): Transport {
  return {
    post: c => worker.postMessage(c),
    listen(onLine, onFail) {
      worker.onmessage = e => { for (const line of String(e.data).split('\n')) onLine(line); };
      worker.onerror = e => { e.preventDefault(); onFail(`The engine crashed: ${e.message || 'unknown error'}`); };
    },
    terminate: () => { worker.terminate(); cleanup(); },
  };
}

const script = (parts: BlobPart[]) => URL.createObjectURL(new Blob(parts, { type: 'text/javascript' }));
const wasmBlob = (bytes: ArrayBuffer) => URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' }));

// Appended to the zerofish loader to make a worker that speaks UCI to its Lc0 half. The loader starts
// its own thread workers from the unmodified file, so this part stays out of those.
const ZEROFISH_DRIVER = `
;if (!self.name.startsWith('em-pthread')) {
  let engine;
  self.onmessage = async e => {
    const m = e.data;
    if (typeof m === 'string') return engine.zero(m);
    try {
      engine = await Module({ mainScriptUrlOrBlob: m.loader, locateFile: f => f.endsWith('.wasm') ? m.binary : m.loader, noInitialRun: true, printErr: () => {} });
      engine.listenZero = line => postMessage(line);
      engine.listenFish = () => {};
      engine.callMain(['1']);
      engine.setZeroWeights(new Uint8Array(m.network));
      postMessage({ ready: true });
    } catch (x) { postMessage({ failed: String(x) }); }
  };
}`;

async function stockfish(files: ArrayBuffer[], pkg: ReleasePackage): Promise<{ transport: Transport }> {
  if (pkg.threaded && !globalThis.crossOriginIsolated) throw new Error('This multi-threaded build needs a cross-origin isolated page, which this browser tab is not. Use the single-thread build.');
  const [js, wasm] = files as [ArrayBuffer, ArrayBuffer];
  const jsUrl = script([js]), wasmUrl = wasmBlob(wasm);
  const free = () => { URL.revokeObjectURL(jsUrl); URL.revokeObjectURL(wasmUrl); };
  // The Stockfish.js loader reads the wasm address from the part after "#".
  return { transport: workerTransport(new Worker(`${jsUrl}#${encodeURIComponent(wasmUrl)}`), free) };
}

async function zerofish(files: ArrayBuffer[]): Promise<{ transport: Transport }> {
  if (!globalThis.crossOriginIsolated) throw new Error('This engine needs a cross-origin isolated page, which this browser tab is not.');
  const [js, wasm, network] = files as [ArrayBuffer, ArrayBuffer, ArrayBuffer];
  const loader = script([js]), combined = script([js, ZEROFISH_DRIVER]), binary = wasmBlob(wasm);
  const worker = new Worker(combined, { type: 'module' });
  const free = () => { for (const u of [loader, combined, binary]) URL.revokeObjectURL(u); };
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The engine did not start.')), 20_000);
      worker.onmessage = e => { clearTimeout(timer); e.data?.ready ? resolve() : reject(new Error(`The engine did not start: ${e.data?.failed ?? 'unexpected output'}`)); };
      worker.onerror = e => { e.preventDefault(); clearTimeout(timer); reject(new Error(`The engine crashed while starting: ${e.message || 'unknown error'}`)); };
      worker.postMessage({ loader, binary, network });
    });
  } catch (e) { worker.terminate(); free(); throw e; }
  return { transport: workerTransport(worker, free) };
}

async function unpack(files: ArrayBuffer[]): Promise<ArrayBuffer> {
  const head = new Uint8Array(files[0] ?? new ArrayBuffer(0), 0, Math.min(2, files[0]?.byteLength ?? 0));
  const joined = new Blob(files);
  return head[0] === 0x1f && head[1] === 0x8b
    ? new Response(joined.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : joined.arrayBuffer();
}

function threadWorker(): ThreadWorker {
  const w = new Worker('/wasi-thread.js', { type: 'module' });
  return {
    postMessage: m => w.postMessage(m),
    onMessage: fn => { w.onmessage = e => fn(e.data); },
    onError: fn => { w.onerror = e => { e.preventDefault(); fn(e.message || 'unknown error'); }; },
    terminate: () => w.terminate(),
  };
}

/** A WASI engine running as one process (wasi-proc.ts): it keeps its state between searches and reads "stop" while it searches if it has threads. */
function processTransport(module: WebAssembly.Module, bytes: Uint8Array): Transport {
  const threaded = usesThreads(module);
  let onLine: (line: string) => void = () => {}, onFail: (reason: string) => void = () => {};
  let quitting = false;
  const proc = new WasiProcess(module, bytes, threadWorker, l => onLine(l), reason => { if (!quitting) onFail(reason); });
  return {
    post(c) {
      // An engine without threads searches on the thread that reads commands, so a search without a limit would never end.
      if (!threaded && /^go\b/.test(c) && /\binfinite\b/.test(c)) { onLine('info string this engine cannot search without a limit'); onLine('bestmove 0000'); return; }
      if (c.trim() === 'quit') quitting = true;
      try { proc.send(c); } catch (e) { onFail((e as Error).message); }
    },
    listen(line, fail) { onLine = line; onFail = fail; proc.start(); },
    terminate: () => { quitting = true; proc.terminate(); },
  };
}

// The engine arrives as parts (gzipped ones are each under the host's file size limit), joined and unpacked here. With shared
// memory (a cross-origin isolated page) it runs as a process; otherwise only an engine without threads can run, one search at
// a time in the batch worker (wasi.ts).
async function wasiUci(files: ArrayBuffer[]): Promise<{ transport: Transport }> {
  const bytes = await unpack(files);
  const module = await WebAssembly.compile(bytes);
  if (typeof SharedArrayBuffer === 'function' && globalThis.crossOriginIsolated !== false) return { transport: processTransport(module, new Uint8Array(bytes)) };
  if (usesThreads(module)) throw new Error('This engine uses threads, which need a cross-origin isolated page, which this browser tab is not.');
  const worker = new Worker('/wasi-uci.js', { type: 'module' });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The engine did not start.')), 60_000);
      worker.onmessage = e => { clearTimeout(timer); e.data?.ready ? resolve() : reject(new Error(`The engine did not start: ${e.data?.failed ?? 'unexpected output'}`)); };
      worker.onerror = e => { e.preventDefault(); clearTimeout(timer); reject(new Error(`The engine crashed while starting: ${e.message || 'unknown error'}`)); };
      worker.postMessage({ parts: [bytes] }, [bytes]);
    });
  } catch (e) { worker.terminate(); throw e; }
  return { transport: workerTransport(worker) };
}

const FAMILIES: Record<ReleasePackage['family'], (files: ArrayBuffer[], pkg: ReleasePackage) => Promise<{ transport: Transport }>> = { 'stockfish-js': stockfish, zerofish, 'wasi-uci': wasiUci };

export async function loadEngine(build: Runnable): Promise<UciEngine> {
  const pkg = matchPackage(build.files);
  if (!pkg) throw new Error('This build is not one of the engines this release can run.');
  // In the order loader, binary, network. Every one is checked against its hash before any of it runs.
  const files = await Promise.all(pkg.files.filter(f => f.role !== 'license').map(f => verified(build.base, build.files.find(x => x.path === f.path)!)));
  const engine = new UciEngine((await FAMILIES[pkg.family](files, pkg)).transport);
  try { await engine.start(pkg.options); } catch (e) { engine.dispose(); throw e; }
  return engine;
}

/** Starts a WASI engine from bytes the visitor supplied from their own computer (see web/play/my-engines.ts). */
export async function loadWasiEngine(bytes: ArrayBuffer): Promise<UciEngine> {
  const engine = new UciEngine((await wasiUci([bytes.slice(0)])).transport);
  try { await engine.start(); } catch (e) { engine.dispose(); throw e; }
  return engine;
}
