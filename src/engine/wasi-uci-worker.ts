// Web Worker for engines built as WASI programs without threads, on pages without shared memory (see wasi.ts). The first message carries the engine (one file
// or several parts, gzipped or not), already checked by the page; every later message is one UCI command. The program can call
// only the WASI functions in wasi.ts: no network, no page, no storage.
import { UciSession } from './wasi.ts';

let session: UciSession | null = null;

async function start(parts: ArrayBuffer[]) {
  const head = new Uint8Array(parts[0] ?? new ArrayBuffer(0), 0, 2);
  const joined = new Blob(parts);
  const bytes = head[0] === 0x1f && head[1] === 0x8b
    ? await new Response(joined.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : await joined.arrayBuffer();
  const module = await WebAssembly.compile(bytes);
  session = new UciSession(module, line => postMessage(line));
}

self.onmessage = async (e: MessageEvent) => {
  if (typeof e.data === 'string') {
    if (!session) return;
    try { session.command(e.data); } catch (x) { postMessage(`info string engine error: ${String(x)}`); postMessage('bestmove 0000'); }
    return;
  }
  try { await start(e.data.parts); postMessage({ ready: true }); } catch (x) { postMessage({ failed: String(x) }); }
};
