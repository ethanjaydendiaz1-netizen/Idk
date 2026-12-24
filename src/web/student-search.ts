// The student engine in its own thread (public/student.js), so a long search never freezes the page. Stopping a search ends the
// thread; the next search starts a new one.
import type { SearchLimits } from '../mini/search.ts';

export interface StudentResult { score: number; best: string | null; pv: string[] }
export interface StudentThread { search(fen: string, limits: SearchLimits, signal: AbortSignal): Promise<StudentResult>; dispose(): void }

export function studentThread(): StudentThread {
  let worker: Worker | null = null, next = 0;
  const end = () => { worker?.terminate(); worker = null; };
  return {
    search(fen, limits, signal) {
      if (signal.aborted) return Promise.reject(new Error('Stopped.'));
      const w = (worker ??= new Worker('/student.js', { type: 'module' })), id = ++next;
      return new Promise((resolve, reject) => {
        const stop = () => { end(); reject(new Error('Stopped.')); };
        signal.addEventListener('abort', stop, { once: true });
        w.onmessage = (e: MessageEvent) => {
          if (e.data.id !== id) return;
          signal.removeEventListener('abort', stop);
          if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data);
        };
        w.onerror = e => { signal.removeEventListener('abort', stop); end(); reject(new Error(`The student engine failed: ${e.message}`)); };
        w.postMessage({ id, fen, limits });
      });
    },
    dispose: end,
  };
}
