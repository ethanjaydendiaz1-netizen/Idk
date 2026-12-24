// What a visitor has chosen on the Settings page: colours, sound and motion. Kept in this browser only.
import { useSyncExternalStore } from 'react';

export type Theme = 'dark' | 'light' | 'system';
export interface Prefs { theme: Theme; sound: boolean; volume: number; calm: boolean; confirmMoves: boolean }
export const DEFAULT_PREFS: Prefs = { theme: 'dark', sound: true, volume: 0.6, calm: false, confirmMoves: false };
const KEY = 'ucrn-prefs';

/** Anything stored that is not a valid choice falls back to the default for that choice. */
export function readPrefs(text: string | null): Prefs {
  let v: Partial<Prefs> = {};
  try { v = (JSON.parse(text ?? '{}') ?? {}) as Partial<Prefs>; } catch { /* not ours */ }
  const flag = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  return {
    theme: v.theme === 'light' || v.theme === 'system' ? v.theme : 'dark',
    sound: flag(v.sound, DEFAULT_PREFS.sound), calm: flag(v.calm, DEFAULT_PREFS.calm), confirmMoves: flag(v.confirmMoves, DEFAULT_PREFS.confirmMoves),
    volume: typeof v.volume === 'number' && v.volume >= 0 && v.volume <= 1 ? v.volume : DEFAULT_PREFS.volume,
  };
}

const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
let current = readPrefs(typeof localStorage === 'undefined' ? null : stored());
const listeners = new Set<() => void>();

/** Puts the choices on the page: the stylesheet reads these two attributes. */
export function applyPrefs(): void {
  const root = document.documentElement;
  const light = current.theme === 'light' || (current.theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  root.dataset.theme = light ? 'light' : 'dark';
  root.toggleAttribute('data-calm', current.calm);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', light ? '#f3f4f6' : '#121519');
}

export const prefs = () => current;
export function setPrefs(p: Partial<Prefs>): void {
  current = { ...current, ...p };
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* storage off: the choice lasts for this page */ }
  applyPrefs();
  for (const l of listeners) l();
}
export const usePrefs = () => useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, prefs);

/** Starts following the visitor's choices, the system's colours and changes made in another tab. */
export function startPrefs(): void {
  applyPrefs();
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyPrefs);
  addEventListener('storage', e => { if (e.key === KEY) { current = readPrefs(e.newValue); applyPrefs(); for (const l of listeners) l(); } });
}
