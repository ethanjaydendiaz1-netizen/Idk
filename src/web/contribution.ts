// The contributing session. It lives outside any page, so it keeps its controls visible while you browse.
// Nothing here runs until start() is called by a click, and no choice to contribute is stored.
import { useSyncExternalStore } from 'react';
import { rewardKey } from './cosmetics.ts';
import { PauseControl, runContributor, TemporaryLoadError, type Identity, type Job, type WorkerEvent } from '../engine/contributor.ts';
import { loadEngine } from '../engine/load.ts';
import { matchPackage } from '../shared/release.ts';
import { api } from './lib.tsx';
import type { BuildItem } from './analyse.tsx';

export interface Contribution {
  phase: 'off' | 'starting' | 'on' | 'stopping';
  pausedByYou: boolean; pausedHidden: boolean;
  activity: string;
  job: { id: string; fen: string; ply?: number } | null;
  accepted: number; rejected: number;
  log: { at: number; text: string }[];
  error: string;
  duty: number;
  whileHidden: boolean;
  /** Public name to credit, as typed; empty means anonymous. Not remembered after the tab closes. */
  creditName: string;
}

let state: Contribution = { phase: 'off', pausedByYou: false, pausedHidden: false, activity: '', job: null, accepted: 0, rejected: 0, log: [], error: '', duty: 1, whileHidden: false, creditName: '' };
const listeners = new Set<() => void>();
const set = (patch: Partial<Contribution>) => { state = { ...state, ...patch }; for (const fn of listeners) fn(); };
export const useContribution = () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state);

let stopper: AbortController | null = null;
const control = new PauseControl();
control.subscribe(() => set({ pausedByYou: control.has('user'), pausedHidden: control.has('hidden') }));
const applyVisibility = () => control.set('hidden', !state.whileHidden && document.visibilityState === 'hidden');
document.addEventListener('visibilitychange', applyVisibility);

export const setDuty = (duty: number) => set({ duty });
export const setCreditName = (creditName: string) => set({ creditName });
/** This tab's worker identity, if it has registered, so the page can ask the server for its own credit. */
export const currentIdentity = () => identity.load();
export const setWhileHidden = (whileHidden: boolean) => { set({ whileHidden }); applyVisibility(); };
export const pause = () => control.set('user', true);
export const resume = () => control.set('user', false);
export function stop() {
  if (!stopper || state.phase === 'stopping') return;
  set({ phase: 'stopping', activity: 'Stopping' });
  stopper.abort();
}

// Kept for this tab only: a reload or Stop then Start stays the same worker, so it cannot count as two.
const KEY = 'ucrn.worker';
let memory: Identity | null = null;
let memoryKey = (() => { try { return sessionStorage.getItem(`${KEY}.key`) ?? ''; } catch { return ''; } })();
const identity = {
  load(): Identity | null {
    try { const stored = sessionStorage.getItem(KEY); if (stored) memory = JSON.parse(stored); } catch { /* storage may be blocked */ }
    // The reward key is given at registration, so a worker registered under another key (or none) registers again.
    if (memory && memoryKey !== (rewardKey() ?? '')) memory = null;
    return memory && memory.expiresAt > Date.now() ? memory : null;
  },
  save(next: Identity | null) {
    memory = next; memoryKey = rewardKey() ?? '';
    try {
      if (next) { sessionStorage.setItem(KEY, JSON.stringify(next)); sessionStorage.setItem(`${KEY}.key`, memoryKey); } else sessionStorage.removeItem(KEY);
    } catch { /* memory copy still works */ }
  },
};

const runsHere = (pkg: ReturnType<typeof matchPackage>) => pkg !== undefined && ((pkg.family !== 'zerofish' && !pkg.threaded) || crossOriginIsolated);
const family = () => (/Firefox\//.test(navigator.userAgent) ? 'Firefox' : /Chrom(e|ium)\//.test(navigator.userAgent) ? 'Chromium' : /Safari\//.test(navigator.userAgent) ? 'Safari' : 'Other browser');

/** Runs only engines this release ships, and only after their bytes match the hashes. */
async function load(build: Job['build']) {
  const files = build.files.map(f => ({ path: f.path, role: f.role, sha256: f.sha256, sizeBytes: f.size }));
  const pkg = matchPackage(files);
  if (!pkg) throw new Error('This build is not one of the engines shipped with this release. Reload the page.');
  try { return await loadEngine({ base: `/engines/${pkg.id}/`, files }); }
  catch (e) {
    const message = (e as Error).message;
    if (e instanceof TypeError || message.includes('could not be downloaded')) throw new TemporaryLoadError('The engine could not be downloaded');
    throw e;
  }
}

function describe(e: WorkerEvent) {
  const add = (text: string) => set({ log: [{ at: Date.now(), text }, ...state.log].slice(0, 30) });
  switch (e.type) {
    case 'registered': return set({ activity: 'Asking for work' });
    case 'idle': return set({ job: null, activity: `No work for this browser right now. Checking again in ${Math.round(e.waitMs / 1000)} s` });
    case 'claimed': return set({ job: { id: e.jobId, fen: e.fen }, activity: 'Searching' });
    case 'moved': return set({ job: { id: e.jobId, fen: e.fen, ply: e.ply }, activity: 'Playing a game' });
    case 'accepted': add(`Accepted: ${e.summary} (${e.jobId})`); return set({ job: null, accepted: state.accepted + 1, activity: 'Asking for work' });
    case 'rejected': add(`Rejected: ${e.reason} (${e.jobId})`); return set({ job: null, rejected: state.rejected + 1, activity: 'Asking for work' });
    case 'released': add(e.reason === 'stopped' ? `Returned unfinished (${e.jobId})` : `Returned, ${e.detail ?? e.reason} (${e.jobId})`); return set({ job: null });
    case 'abandoned': add(`Not submitted: ${e.why} (${e.jobId})`); return set({ job: null });
    case 'resting': return set({ job: null, activity: `Resting ${Math.max(1, Math.round(e.waitMs / 1000))} s` });
    case 'problem': add(e.message); return set({ activity: e.message });
  }
}

export async function start() {
  if (state.phase !== 'off') return;
  const abort = (stopper = new AbortController());
  control.set('user', false);
  applyVisibility();
  set({ phase: 'starting', error: '', activity: 'Looking for approved engines', accepted: 0, rejected: 0, log: [], job: null });
  try {
    const { items } = await api<{ items: BuildItem[] }>('/builds');
    const buildIds = items.filter(b => b.status === 'approved' && b.runtime && runsHere(matchPackage(b.runtime.files))).map(b => b.id).slice(0, 20);
    if (!buildIds.length) throw new Error('No engine build is approved to run, so there is nothing to compute.');
    if (abort.signal.aborted) return;
    set({ phase: 'on', activity: 'Registering this tab' });
    await runContributor({
      server: location.origin, kind: 'browser', buildIds, loadEngine: load, signal: abort.signal, control, identity,
      duty: () => state.duty, onEvent: describe, ...(state.creditName.trim() ? { creditName: state.creditName.trim() } : {}), ...(rewardKey() ? { rewardKey: rewardKey()! } : {}),
      environment: { userAgentFamily: family(), threads: 1, crossOriginIsolated },
    });
    if (!abort.signal.aborted) set({ error: 'This browser could not run any of the engines, so it stopped.' });
  } catch (e) { set({ error: (e as Error).message }); }
  finally { stopper = null; control.set('user', false); set({ phase: 'off', job: null, activity: '' }); }
}
