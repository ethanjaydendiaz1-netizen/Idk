// The engine behind game review, the evaluation bar and the coach, run in this tab: an approved Stockfish build (single- or
// multi-threaded) or the built-in student engine, with the threads, hash, search limit and lines from the review settings.
// The site's engine lock applies: while you play an online game, no engine runs in any tab of this browser.
import { parseFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { loadEngine } from '../engine/load.ts';
import type { UciEngine } from '../engine/uci-engine.ts';
import { MATE, MATE_BOUND, type SearchLimits } from '../mini/search.ts';
import { matchPackage } from '../shared/release.ts';
import { terminalEval, type PositionEval } from '../shared/review.ts';
import { summarise } from '../shared/uci.ts';
import type { BuildItem } from './analyse.tsx';
import { api } from './lib.tsx';
import { assertEnginesAllowed, noteEngineUse } from './fairplay.ts';

import { clampSettings, describeSettings, REVIEW_CAPS, REVIEW_DEFAULTS, wallTimeout, type ReviewSettings } from '../shared/review-settings.ts';

export interface ReviewEngine { name: string; twoLines: boolean; budget: string; settings: ReviewSettings; evaluate(fen: string, signal: AbortSignal): Promise<PositionEval>; dispose(): void }

/** An engine that can review: an approved Stockfish build this release runs in the browser, or the student engine. */
export interface ReviewChoice { id: string; name: string; threaded: boolean; student: boolean; usable: boolean; why?: string }

const SAVED = 'ucrn-review-settings';
export const cores = () => Math.max(1, Math.min(64, (globalThis.navigator?.hardwareConcurrency ?? 1) | 0));

export function savedSettings(): Partial<ReviewSettings> {
  try { return JSON.parse(localStorage.getItem(SAVED) ?? 'null') ?? REVIEW_DEFAULTS; } catch { return REVIEW_DEFAULTS; }
}
export function saveSettings(s: ReviewSettings) { try { localStorage.setItem(SAVED, JSON.stringify(s)); } catch { /* storage off */ } }

const STUDENT: ReviewChoice = { id: 'student', name: 'UCRN Student (material only, weak)', threaded: false, student: true, usable: true };

let builds: Promise<{ choices: ReviewChoice[]; items: BuildItem[] }> | null = null, fetchedAt = 0;
/**
 * Every engine that can review on this page, best first. The list is asked for again after a minute (builds are approved and
 * revoked by the administrator), and after a failed request, which offers the student engine for now and is not kept.
 */
export function reviewEngines(): Promise<ReviewChoice[]> {
  if (Date.now() - fetchedAt > 60_000) builds = null;
  builds ??= (fetchedAt = Date.now(), api<{ items: BuildItem[] }>('/builds').then(({ items }) => {
    const ok = items.filter(x => x.status === 'approved' && x.runtime && (() => { const p = matchPackage(x.runtime.files); return p?.family === 'stockfish-js' && !p.humanModel; })());
    const choices = ok.map(x => {
      const pkg = matchPackage(x.runtime!.files)!;
      const threaded = !!pkg.threaded;
      const usable = !threaded || !!globalThis.crossOriginIsolated;
      return { id: x.id, name: `${x.engine} ${x.version} (${x.label})`, threaded, student: false, usable, ...(usable ? {} : { why: 'needs a cross-origin isolated page' }) };
    }).sort((a, b) => Number(b.usable) - Number(a.usable) || Number(b.threaded) - Number(a.threaded));
    return { choices: [...choices, STUDENT], items };
  }, () => { builds = null; return { choices: [STUDENT], items: [] }; }));
  return builds.then(b => b.choices);
}

/** Which engine a setting means: 'auto' is the first usable Stockfish build, else the student engine. */
export async function resolveEngine(id: string): Promise<ReviewChoice> {
  const list = await reviewEngines();
  if (id === 'auto') return list.find(c => c.usable && !c.student) ?? STUDENT;
  const c = list.find(x => x.id === id);
  if (!c) throw new Error('That engine is no longer approved on this server. Choose another in the review settings.');
  if (!c.usable) throw new Error(`${c.name} ${c.why}.`);
  return c;
}

/** Starts the chosen engine with the given settings, brought inside the caps (Deep review raises them). */
export async function startReviewEngine(wanted: Partial<ReviewSettings>, deep = false): Promise<ReviewEngine> {
  assertEnginesAllowed();
  const choice = await resolveEngine(wanted.engine ?? 'auto');
  const settings = clampSettings(wanted, REVIEW_CAPS[deep ? 'deep' : 'standard'], { threaded: choice.threaded, cores: cores(), student: choice.student });
  if (choice.student) return student(settings);
  const b = (await (builds ?? Promise.resolve({ items: [] as BuildItem[] }))).items.find(x => x.id === choice.id);
  if (!b) throw new Error('That engine is no longer approved on this server. Choose another in the review settings.');
  return stockfish(b, settings);
}

async function stockfish(b: BuildItem, settings: ReviewSettings): Promise<ReviewEngine> {
  const engine: UciEngine = await loadEngine(b.runtime!);
  try { await engine.configure([['Threads', settings.threads, 1], ['Hash', settings.hashMb, 16]]); } catch (e) { engine.dispose(); throw e; }
  return {
    name: `${b.engine} ${b.version} (${b.label})`, twoLines: settings.lines >= 2, settings, budget: describeSettings(settings, false),
    async evaluate(fen, signal) {
      assertEnginesAllowed(); noteEngineUse();
      const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
      const end = terminalEval(pos);
      if (end) return end;
      const r = await engine.analyse({ fen, limit: settings.limit, multipv: settings.lines }, { signal, wallTimeoutMs: wallTimeout(settings) });
      if (r.completion !== 'complete') throw new Error(`The engine did not finish (${r.completion}).`);
      const lines = summarise(r.rawLines);
      const one = lines[0], two = lines[1];
      if (!one?.score) throw new Error('The engine gave no score.');
      const of = (l: typeof one) => (l.score!.type === 'mate' ? { cp: 0, mate: l.score!.value } : { cp: l.score!.value, mate: null });
      return { ...of(one), best: r.bestMove ?? one.pv[0] ?? null, pv: one.pv, second: two?.score && two.pv[0] ? { move: two.pv[0], ...of(two) } : null };
    },
    dispose() { engine.dispose(); },
  };
}

/** The student engine, searching in its own thread (public/student.js); aborting ends that thread and the next search starts a new one. */
function student(settings: ReviewSettings): ReviewEngine {
  const l = settings.limit;
  const limits: SearchLimits = l.type === 'nodes' ? { nodes: l.value } : l.type === 'depth' ? { depth: l.value } : { movetimeMs: l.value };
  let worker: Worker | null = null, next = 0;
  const end = () => { worker?.terminate(); worker = null; };
  return {
    name: STUDENT.name, twoLines: false, settings, budget: describeSettings(settings, true),
    async evaluate(fen, signal) {
      assertEnginesAllowed(); noteEngineUse();
      const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
      const over = terminalEval(pos);
      if (over) return over;
      if (signal.aborted) throw new Error('Stopped.');
      const w = (worker ??= new Worker('/student.js', { type: 'module' })), id = ++next;
      const r = await new Promise<{ score: number; best: string | null; pv: string[] }>((resolve, reject) => {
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
      const mate = Math.abs(r.score) >= MATE_BOUND ? Math.sign(r.score) * Math.ceil((MATE - Math.abs(r.score)) / 2) : null;
      return { cp: mate === null ? r.score : 0, mate, best: r.best, pv: r.pv };
    },
    dispose: end,
  };
}
