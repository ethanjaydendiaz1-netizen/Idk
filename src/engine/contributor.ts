// The worker side of the job protocol: register, claim, compute, submit. No Node or DOM APIs,
// so the command-line worker and the browser contributor page (Milestone 4) share this one loop.
import { canonicalJson, sha256Hex } from '../shared/canonical.ts';
import { searchLimitValid, type SearchLimit } from './limits.ts';
import type { UciEngine } from './uci-engine.ts';
import { playGame } from './play.ts';
import { MAX_PLIES, type GameSetup } from '../shared/game.ts';
import { DEFAULT_RESOURCES } from '../shared/resources.ts';

export interface BuildFileRef { path: string; role: string; sha256: string; size: number }
interface Build { id: string; files: BuildFileRef[] }
interface JobBase { id: string; build: Build; payloadHash: string }
export interface AnalysisJob extends JobBase { type: 'analysis'; payload: { fen: string; multipv: number; move?: string; threads?: number; hashMb?: number }; limits: SearchLimit & { wallTimeoutMs: number } }
export interface GameJob extends JobBase {
  type: 'game'; build2: Build;
  payload: GameSetup & { gameNo: number; whiteSlot: 0 | 1; openingName: string; threads?: number; hashMb?: number };
  /** Limits for engine A (build) and engine B (build2). */
  limits: { a: SearchLimit; b: SearchLimit; wallTimeoutMs: number };
}
export type Job = AnalysisJob | GameJob;
interface Lease { id: string; token: string; expiresAt: number }
export interface Identity { workerId: string; token: string; expiresAt: number }

/** Why the loop is holding back. It computes only when there is no reason left. */
export class PauseControl {
  private reasons = new Set<string>();
  private listeners = new Set<() => void>();
  get paused() { return this.reasons.size > 0; }
  has(reason: string) { return this.reasons.has(reason); }
  set(reason: string, on: boolean) {
    if (this.reasons.has(reason) === on) return;
    if (on) this.reasons.add(reason); else this.reasons.delete(reason);
    for (const fn of [...this.listeners]) fn();
  }
  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
}

/** Thrown by loadEngine when the engine could not be fetched this time. The job is returned without penalty. */
export class TemporaryLoadError extends Error {}

export type WorkerEvent =
  | { type: 'registered'; workerId: string }
  | { type: 'idle'; waitMs: number }
  | { type: 'claimed'; jobId: string; fen: string }
  | { type: 'accepted'; jobId: string; summary: string }
  /** Sent after each move of a game. */
  | { type: 'moved'; jobId: string; fen: string; ply: number }
  | { type: 'rejected'; jobId: string; reason: string }
  | { type: 'released'; jobId: string; reason: string; detail?: string }
  | { type: 'abandoned'; jobId: string; why: string }
  | { type: 'resting'; waitMs: number }
  | { type: 'problem'; message: string };

export interface ContributorOptions {
  server: string;
  kind: 'browser' | 'desktop';
  buildIds: string[];
  /** Must refuse (throw) unless the files are ones this program already trusts and their bytes match. */
  loadEngine(build: Build): Promise<UciEngine>;
  environment: { userAgentFamily: string; threads: number; crossOriginIsolated: boolean };
  /**
   * How many jobs to compute at once, each with its own engine process (default 1). They share one worker identity,
   * so a computer with several jobs running is still one worker to the server, never several independent ones.
   */
  slots?: number;
  /** The most threads and hash memory (MB) one search may use here. Without it the worker offers only the defaults. */
  capacity?: { maxThreads: number; maxHashMb: number };
  signal: AbortSignal;
  onEvent?(e: WorkerEvent): void;
  /** Stop as soon as the server has no job, instead of waiting for more. */
  drain?: boolean;
  /** Optional public name to credit this worker's games under. Sent only when registering a new worker. */
  creditName?: string;
  /** Optional reward key: this worker's accepted results earn points for it. Sent only when registering. */
  rewardKey?: string;
  /** Builds that became available after starting (community patches), asked for before each claim. Builds that failed to load stay out. */
  extraBuilds?(): string[];
  maxJobs?: number;
  fetch?: typeof fetch;
  /** Pausing stops the current search, returns that job and claims nothing until resumed. */
  control?: PauseControl;
  /** Share of time spent searching, 0 to 1. The rest is waited out between jobs. */
  duty?(): number;
  /** Keeps the same worker identity across restarts, so one device is not counted as two independent workers. */
  identity?: { load(): Identity | null; save(identity: Identity | null): void };
}

export class ServerError extends Error {
  constructor(public status: number, public code: string, message: string, public retryAfterMs = 0) { super(message); }
}

const RENEW_BEFORE_MS = 32 * 60_000; // longer than the longest possible lease (a game)
const MIN_CLAIM_GAP_MS = 1100; // the server allows 60 claims a minute for each slot
const MAX_IDLE_MS = 300_000;

/** Ends early when stopped, or when the pause state changes. */
const sleep = (ms: number, signal: AbortSignal, control?: PauseControl) => new Promise<void>(resolve => {
  if (signal.aborted) return resolve();
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); unsubscribe?.(); resolve(); };
  const timer = setTimeout(done, ms);
  const unsubscribe = control?.subscribe(done);
  signal.addEventListener('abort', done);
});

/** Drops the oldest info lines until the result fits the server's 256 KB request limit. */
export function trimOutput(lines: string[], maxChars = 200_000): string[] {
  const kept = lines.filter(l => l.length <= 2000);
  let size = kept.reduce((n, l) => n + l.length + 3, 0);
  let from = 0;
  while (size > maxChars && from < kept.length - 1) size -= kept[from++]!.length + 3;
  return kept.slice(from);
}

export async function runContributor(o: ContributorOptions): Promise<{ accepted: number; rejected: number }> {
  const emit = o.onEvent ?? (() => {});
  const http = o.fetch ?? ((input, init) => fetch(input, init));
  const base = `${o.server.replace(/\/+$/, '')}/api`;
  const supported = new Set(o.buildIds);
  const refused = new Set<string>();
  const totals = { accepted: 0, rejected: 0 };
  const control = o.control ?? new PauseControl();
  const slots = Math.min(8, Math.max(1, Math.floor(o.slots ?? 1)));
  const capacity = { maxThreads: o.capacity?.maxThreads ?? DEFAULT_RESOURCES.threads, maxHashMb: o.capacity?.maxHashMb ?? DEFAULT_RESOURCES.hashMb };
  // One failing lane stops the others, so nothing is left running unobserved.
  const halt = new AbortController();
  const signal = halt.signal;
  if (o.signal.aborted) halt.abort(); else o.signal.addEventListener('abort', () => halt.abort(), { once: true });
  let me: Identity | null = o.identity?.load() ?? null;
  if (me) emit({ type: 'registered', workerId: me.workerId });
  const become = (next: Identity | null) => { me = next; o.identity?.save(next); };

  async function call<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await http(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(me ? { authorization: `Bearer ${me.token}` } : {}), ...headers },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null) as any;
    if (!res.ok) throw new ServerError(res.status, data?.error?.code ?? 'unknown', data?.error?.message ?? `HTTP ${res.status}`, Number(res.headers.get('retry-after') ?? 0) * 1000);
    return data as T;
  }

  // Lanes share one identity, so only one of them may register or renew at a time.
  let registering: Promise<void> | null = null;
  async function ensureRegistered() {
    if (me && me.expiresAt - Date.now() > RENEW_BEFORE_MS) return;
    registering ??= (async () => {
      try {
        if (me && me.expiresAt - Date.now() > RENEW_BEFORE_MS) return;
        if (me && me.expiresAt > Date.now()) { become(await call('/workers/renew', {})); return; }
        become(null);
        become(await call('/workers/register', { kind: o.kind, buildsSupported: [...supported], crossOriginIsolated: o.environment.crossOriginIsolated, threads: o.environment.threads,
          slots, maxThreads: capacity.maxThreads, maxHashMb: capacity.maxHashMb, ...(o.creditName ? { creditName: o.creditName } : {}), ...(o.rewardKey ? { rewardKey: o.rewardKey } : {}) }));
        emit({ type: 'registered', workerId: me!.workerId });
      } finally { registering = null; }
    })();
    await registering;
  }

  /** Retries only failures where sending the same request again is safe and may succeed. */
  async function retrying<T>(send: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try { return await send(); }
      catch (e) {
        const temporary = !(e instanceof ServerError) || e.status >= 500 || e.status === 429;
        if (!temporary || attempt >= 4 || signal.aborted) throw e;
        await sleep((e instanceof ServerError && e.retryAfterMs) || attempt * 1500, signal);
      }
    }
  }

  async function release(job: Job, lease: Lease, reason: 'stopped' | 'engine_error' | 'unsupported', detail?: string) {
    const clean = detail?.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 300);
    try {
      await call(`/workers/${me!.workerId}/release`, { jobId: job.id, leaseId: lease.id, reason, ...(clean ? { detail: clean } : {}) }, { 'x-lease-token': lease.token });
      emit({ type: 'released', jobId: job.id, reason, detail: clean });
    } catch (e) { emit({ type: 'abandoned', jobId: job.id, why: (e as Error).message }); } // the lease will expire on its own
  }

  const resourcesOf = (job: Job) => ({ threads: job.payload.threads ?? DEFAULT_RESOURCES.threads, hashMb: job.payload.hashMb ?? DEFAULT_RESOURCES.hashMb });

  /** A job is data only. Anything outside the known shape is refused before an engine sees it. */
  function runnable(job: Job): boolean {
    const r = resourcesOf(job);
    if (!(Number.isInteger(r.threads) && r.threads >= 1 && r.threads <= capacity.maxThreads && Number.isInteger(r.hashMb) && r.hashMb >= 1 && r.hashMb <= capacity.maxHashMb)) return false;
    if (job.type === 'analysis') return searchLimitValid(job.limits) && supported.has(job.build.id);
    return job.type === 'game' && searchLimitValid(job.limits.a) && searchLimitValid(job.limits.b) && supported.has(job.build.id) && supported.has(job.build2.id)
      && Number.isInteger(job.payload.maxPlies) && job.payload.maxPlies <= MAX_PLIES;
  }

  async function search(job: Job, ready: UciEngine[], stopSignal: AbortSignal): Promise<{ completion: string; error?: string; output?: object; summary?: string }> {
    const wallTimeoutMs = Math.min(job.limits.wallTimeoutMs, 570_000);
    if (job.type === 'analysis') {
      const r = await ready[0]!.analyse({ fen: job.payload.fen, limit: { type: job.limits.type, value: job.limits.value }, multipv: job.payload.multipv,
        searchMoves: job.payload.move ? [job.payload.move] : undefined }, { signal: stopSignal, wallTimeoutMs });
      return { ...r, output: { bestMove: r.bestMove, completion: r.completion, rawLines: trimOutput(r.rawLines) }, summary: `best move ${r.bestMove ?? 'none (game over)'}` };
    }
    const white = job.payload.whiteSlot, black = white === 0 ? 1 : 0;
    const limits = [job.limits.a, job.limits.b];
    const r = await playGame(job.payload, [ready[white]!, ready[black]!], [limits[white]!, limits[black]!],
      { signal: stopSignal, wallTimeoutMs, onMove: (fen, ply) => emit({ type: 'moved', jobId: job.id, fen, ply }) });
    return r.completion === 'complete' ? { completion: r.completion, output: r, summary: `game ${job.payload.gameNo + 1} played, ${r.moves.length} moves after the opening` } : r;
  }

  // The loop is shared by every lane, so the pacing of claims and the count of jobs are too.
  let lastClaim = 0, quietUntil = 0, reserved = 0;
  const maxJobs = o.maxJobs ?? Infinity;

  /** One lane: its own engine processes, and a loop that claims one job at a time. */
  function lane() {
    // One engine for analysis, two for a game (even of the same build, so neither side sees the other's memory).
    const engines = new Map<string, UciEngine>();
    const drop = () => { for (const e of engines.values()) e.dispose(); engines.clear(); };

    /** The engines a job needs, loading any that are missing. Returns the build that failed, with the error. */
    async function prepare(builds: Build[]): Promise<{ ready: UciEngine[] } | { failed: Build; error: unknown }> {
      const keys = builds.map((b, slot) => `${slot}:${b.id}`);
      for (const [key, e] of engines) if (!keys.includes(key) || e.dead) { e.dispose(); engines.delete(key); }
      for (let i = 0; i < builds.length; i++) {
        if (engines.has(keys[i]!)) continue;
        try { engines.set(keys[i]!, await o.loadEngine(builds[i]!)); }
        catch (error) { return { failed: builds[i]!, error }; }
      }
      return { ready: keys.map(k => engines.get(k)!) };
    }

    /** Returns the time spent searching, in milliseconds. */
    async function work(job: Job, lease: Lease): Promise<number> {
      if (!runnable(job)) { await release(job, lease, 'unsupported', 'this worker cannot run that kind of job'); return 0; }
      emit({ type: 'claimed', jobId: job.id, fen: job.type === 'analysis' ? job.payload.fen : job.payload.startFen });
      const prepared = await prepare(job.type === 'game' ? [job.build, job.build2] : [job.build]);
      if ('failed' in prepared) {
        const { failed, error } = prepared;
        if (error instanceof TemporaryLoadError) {
          await release(job, lease, 'stopped');
          throw error; // the loop waits before claiming again
        }
        supported.delete(failed.id); refused.add(failed.id);
        await release(job, lease, 'unsupported', (error as Error).message);
        return 0;
      }
      // Threads and hash for this job. A build that cannot honour them returns the job instead of searching with something else.
      const want = resourcesOf(job);
      try { for (const e of prepared.ready) await e.configure([['Threads', want.threads, DEFAULT_RESOURCES.threads], ['Hash', want.hashMb, DEFAULT_RESOURCES.hashMb]]); }
      catch (e) { drop(); await release(job, lease, 'unsupported', (e as Error).message); return 0; }
      if (signal.aborted || control.paused) { await release(job, lease, 'stopped'); return 0; }

      const stop = new AbortController();
      let lost = '';
      const onStop = () => stop.abort();
      signal.addEventListener('abort', onStop);
      const unwatch = control.subscribe(() => { if (control.paused) stop.abort(); });
      // Only work longer than a third of the lease ever sends a progress call.
      const every = Math.min(30_000, Math.max(5000, (lease.expiresAt - Date.now()) / 3));
      const beat = setInterval(async () => {
        try {
          const r = await call<{ cancel: boolean }>(`/workers/${me!.workerId}/progress`, { jobId: job.id, leaseId: lease.id, state: 'running' }, { 'x-lease-token': lease.token });
          if (r.cancel) { lost = 'the job was cancelled'; stop.abort(); }
        } catch (e) {
          if (e instanceof ServerError && (e.status === 409 || e.status === 410 || e.status === 403)) { lost = e.message; stop.abort(); }
        }
      }, every);

      const started = Date.now();
      let result: Awaited<ReturnType<typeof search>>;
      try { result = await search(job, prepared.ready, stop.signal); }
      catch (e) {
        drop();
        await release(job, lease, 'engine_error', (e as Error).message);
        return Date.now() - started;
      } finally {
        clearInterval(beat);
        unwatch();
        signal.removeEventListener('abort', onStop);
      }

      const spent = Date.now() - started;
      if (lost) { emit({ type: 'abandoned', jobId: job.id, why: lost }); return spent; }
      // Work that finished before a pause took effect is still submitted. Work cut short never is.
      if (signal.aborted || result.completion === 'stopped') { await release(job, lease, 'stopped'); return spent; }
      if (result.completion !== 'complete') {
        drop();
        await release(job, lease, 'engine_error', result.error ?? `search ended with ${result.completion}`);
        return spent;
      }

      const body = {
        jobId: job.id, leaseId: lease.id, payloadHash: job.payloadHash, outputHash: await sha256Hex(canonicalJson(result.output)), output: result.output,
        environment: { userAgentFamily: o.environment.userAgentFamily, threads: want.threads, wallMs: Math.min(3_600_000, spent) },
      };
      try {
        // Safe to repeat: the server stores one result per lease and answers a repeat with the same record.
        const r = await retrying(() => call<{ status: string; reason?: string }>(`/workers/${me!.workerId}/submit`, body, { 'x-lease-token': lease.token }));
        if (r.status === 'accepted') { totals.accepted++; emit({ type: 'accepted', jobId: job.id, summary: result.summary! }); }
        else { totals.rejected++; emit({ type: 'rejected', jobId: job.id, reason: r.reason ?? r.status }); }
      } catch (e) { emit({ type: 'abandoned', jobId: job.id, why: (e as Error).message }); }
      return spent;
    }

    async function run() {
      let idle = 0;
      while (!signal.aborted && (supported.size > 0 || o.extraBuilds) && reserved < maxJobs) {
        let counted = false;
        try {
          if (control.paused) { await sleep(3_600_000, signal, control); continue; }
          await ensureRegistered();
          if (Date.now() < quietUntil) { await sleep(quietUntil - Date.now(), signal, control); continue; }
          // Claim times are handed out in order, so lanes never exceed the server's claim rate between them.
          const at = Math.max(Date.now(), lastClaim + MIN_CLAIM_GAP_MS / slots);
          lastClaim = at;
          await sleep(at - Date.now(), signal);
          if (signal.aborted) break;
          if (control.paused) continue;
          if (reserved >= maxJobs) break;
          reserved++; counted = true;
          for (const id of o.extraBuilds?.() ?? []) if (!refused.has(id) && supported.size < 20) supported.add(id);
          if (!supported.size) { reserved--; counted = false; if (o.drain) break; await sleep(60_000, signal, control); continue; }
          const r = await call<{ job: Job | null; lease: Lease; retryAfterMs?: number }>('/workers/claim', { buildsSupported: [...supported], jobTypes: ['analysis', 'game', 'restricted'] });
          if (!r.job) {
            reserved--; counted = false;
            if (o.drain) break;
            const wait = Math.min(MAX_IDLE_MS, (r.retryAfterMs ?? 10_000) * 2 ** Math.min(idle++, 5));
            emit({ type: 'idle', waitMs: wait });
            quietUntil = Date.now() + wait; // the other lanes need not ask too
            await sleep(wait, signal, control);
            continue;
          }
          idle = 0; counted = false;
          const spent = await work(r.job, r.lease);
          const duty = Math.min(1, Math.max(0.1, o.duty?.() ?? 1));
          const rest = Math.min(MAX_IDLE_MS, spent * (1 / duty - 1));
          if (rest >= 1 && !signal.aborted && !control.paused && reserved < maxJobs) {
            emit({ type: 'resting', waitMs: rest });
            await sleep(rest, signal, control);
          }
        } catch (e) {
          if (counted) reserved--;
          if (e instanceof ServerError && e.code === 'token_expired') { become(null); continue; }
          // A stored identity the server no longer knows: forget it and register again.
          if (e instanceof ServerError && e.status === 401 && me) { become(null); continue; }
          // Blocked, or a request this program will keep getting wrong: stop instead of hammering the server.
          if (e instanceof ServerError && e.status < 500 && e.status !== 429) throw e;
          const wait = (e instanceof ServerError && e.retryAfterMs) || Math.min(MAX_IDLE_MS, 5000 * 2 ** Math.min(idle++, 5));
          emit({ type: 'problem', message: `${(e as Error).message}. Trying again in ${Math.round(wait / 1000)} s.` });
          await sleep(wait, signal, control);
        }
      }
    }
    return { run, drop };
  }

  const all = Array.from({ length: slots }, lane);
  try {
    const settled = await Promise.allSettled(all.map(l => l.run().catch(e => { halt.abort(); throw e; })));
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  } finally { for (const l of all) l.drop(); }
  return totals;
}
