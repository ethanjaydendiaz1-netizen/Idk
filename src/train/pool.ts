// Runs tasks on a fixed number of slots. Each slot keeps its own engine processes and reuses them from task to task, so an engine
// starts (and loads its network) once per slot rather than once per game. A slot whose engine dies replaces it and retries the task
// once; a task that fails twice is reported, not hidden. Slots default to one per CPU core with one engine thread each, so the
// machine is never oversubscribed by the pool itself (a game holds two engines, but only one searches at a time).
import { availableParallelism } from 'node:os';
import type { UciEngine } from '../engine/uci-engine.ts';
import { DEFAULT_OPTIONS, type EngineFactory } from './engines.ts';

export interface Slot { index: number; engine(spec: string): Promise<UciEngine>; discard(spec: string): void }
export interface PoolOptions { slots?: number; options?: [string, number][]; retries?: number; onError?: (task: number, error: Error, attempt: number) => void }

export const defaultSlots = () => Math.max(1, availableParallelism());

export async function runPool<T, R>(factory: EngineFactory, tasks: T[], work: (task: T, slot: Slot) => Promise<R>, o: PoolOptions & { onResult?: (r: R, task: T, index: number) => void | Promise<void>; shouldStop?: () => boolean } = {}): Promise<{ results: (R | undefined)[]; failures: { index: number; error: string }[] }> {
  const slots = Math.max(1, Math.min(o.slots ?? defaultSlots(), tasks.length || 1));
  const results: (R | undefined)[] = new Array(tasks.length);
  const failures: { index: number; error: string }[] = [];
  let next = 0;
  const runSlot = async (index: number) => {
    const engines = new Map<string, UciEngine>();
    const slot: Slot = {
      index,
      async engine(spec) {
        const have = engines.get(spec);
        if (have && !have.dead) return have;
        const e = await factory.start(spec, o.options ?? DEFAULT_OPTIONS);
        engines.set(spec, e);
        return e;
      },
      discard(spec) { engines.get(spec)?.dispose(); engines.delete(spec); },
    };
    try {
      while (next < tasks.length && !o.shouldStop?.()) {
        const t = next++;
        for (let attempt = 1; ; attempt++) {
          try {
            const r = await work(tasks[t]!, slot);
            results[t] = r;
            await o.onResult?.(r, tasks[t]!, t);
            break;
          } catch (e) {
            o.onError?.(t, e as Error, attempt);
            // The engines may be in an unknown state after a failure: start fresh ones.
            for (const spec of [...engines.keys()]) slot.discard(spec);
            if (attempt > (o.retries ?? 1)) { failures.push({ index: t, error: (e as Error).message }); break; }
          }
        }
      }
    } finally { for (const e of engines.values()) e.dispose(); }
  };
  await Promise.all(Array.from({ length: slots }, (_, i) => runSlot(i)));
  return { results, failures };
}
