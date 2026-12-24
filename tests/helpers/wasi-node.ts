// Runs wasi-proc.ts engine threads in Node: each thread is a worker_threads Worker running a bundle of the same code the
// browser runs (public/wasi-thread.js), so the tests exercise the real thread start-up, shared memory and stdin.
import { Worker } from 'node:worker_threads';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { WasiProcess, type ThreadWorker } from '../../src/engine/wasi-proc.ts';

let entry: string | null = null;

async function threadEntry(): Promise<string> {
  if (entry) return entry;
  const proc = new URL('../../src/engine/wasi-proc.ts', import.meta.url).pathname;
  const out = await build({
    stdin: { contents: `import { parentPort } from 'node:worker_threads';\nimport { runThread } from ${JSON.stringify(proc)};\nparentPort.on('message', s => runThread(s, m => parentPort.postMessage(m)));\n`, loader: 'ts', resolveDir: '.' },
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const file = join(mkdtempSync(join(tmpdir(), 'ucrn-wasi-')), 'thread.mjs');
  writeFileSync(file, out.outputFiles[0]!.text);
  return (entry = file);
}

export interface Running {
  proc: WasiProcess;
  lines: string[];
  ended: Promise<{ reason: string; code: number | null }>;
  /** Told of every line as it arrives. */
  onLine: (line: string) => void;
  /** Sends commands and waits for the first line that starts with prefix. */
  until(prefix: string, ...commands: string[]): Promise<string>;
}

/** Starts an engine as a process with Node worker threads. */
export async function startProcess(bytes: Uint8Array, module = new WebAssembly.Module(bytes)): Promise<Running> {
  const file = await threadEntry();
  const workers = (): ThreadWorker => {
    const w = new Worker(file);
    return { postMessage: m => w.postMessage(m), onMessage: fn => w.on('message', fn), onError: fn => w.on('error', e => fn(String(e))), terminate: () => { void w.terminate(); } };
  };
  const lines: string[] = [];
  const waiters: { prefix: string; resolve: (l: string) => void }[] = [];
  let endNow: (v: { reason: string; code: number | null }) => void = () => {};
  const ended = new Promise<{ reason: string; code: number | null }>(r => { endNow = r; });
  const proc = new WasiProcess(module, bytes, workers, l => {
    lines.push(l);
    running.onLine(l);
    const i = waiters.findIndex(w => l.startsWith(w.prefix));
    if (i >= 0) waiters.splice(i, 1)[0]!.resolve(l);
  }, (reason, code) => endNow({ reason, code }));
  const until = (prefix: string, ...commands: string[]) => {
    const p = new Promise<string>((resolve, reject) => {
      waiters.push({ prefix, resolve });
      void ended.then(e => reject(new Error(`ended before "${prefix}": ${e.reason}`)));
    });
    for (const c of commands) proc.send(c);
    return p;
  };
  const running: Running = { proc, lines, ended, until, onLine: () => {} };
  proc.start();
  return running;
}
