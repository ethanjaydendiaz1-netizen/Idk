// Web Worker for one thread of a WASI engine (see wasi-proc.ts): the main thread or one the engine started.
import { runThread, type ThreadStart } from './wasi-proc.ts';

self.onmessage = (e: MessageEvent<ThreadStart>) => runThread(e.data, m => postMessage(m));
