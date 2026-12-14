// Web Worker for engines built as WASI programs without threads (see wasi.ts). The first message carries the gzipped
// engine, already checked against its pinned hashes; every later message is one UCI command.
import { UciSession } from './wasi.ts';

let session: UciSession | null = null;

async function start(parts: ArrayBuffer[]) {
  const gz = new Blob(parts).stream().pipeThrough(new DecompressionStream('gzip'));
  const module = await WebAssembly.compile(await new Response(gz).arrayBuffer());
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
