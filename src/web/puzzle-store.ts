// What this browser remembers about its visitor's puzzles: rating, history, days in a row and best runs. Nothing is sent anywhere.
import { useSyncExternalStore } from 'react';
import { afterPuzzle, BANDS, bandOf, DAILY_BAND, dailyIndex, parsePuzzle, type Puzzle } from '../shared/puzzles.ts';
import { NEW_PLAYER, type Rated } from '../shared/rating.ts';

export interface PuzzleRecord {
  rating: Rated;
  /** The latest rated puzzles, oldest first: when, whether solved, and the rating after. */
  history: { id: string; at: number; ok: boolean; rating: number }[];
  solved: number; tried: number;
  /** Ids already given, so none comes back soon. */
  seen: string[];
  /** Days (UTC) with a daily puzzle solved, the latest last, and how the last ones went. */
  daily: Record<string, boolean>;
  best: { climb: number; clock: number };
  /** For each theme: solved without help, and tried. */
  themes: Record<string, [number, number]>;
}
const KEY = 'ucrn-puzzles', SEEN = 4000, HISTORY = 500, DAYS = 400;
const fresh = (): PuzzleRecord => ({ rating: NEW_PLAYER, history: [], solved: 0, tried: 0, seen: [], daily: {}, best: { climb: 0, clock: 0 }, themes: {} });

/** Reads what was stored. Anything that is not in the right shape starts afresh, part by part. */
export function readRecord(text: string | null): PuzzleRecord {
  const d = fresh();
  let v: Partial<PuzzleRecord>;
  try { v = (JSON.parse(text ?? '{}') ?? {}) as Partial<PuzzleRecord>; } catch { return d; }
  const count = (x: unknown) => (Number.isInteger(x) && (x as number) >= 0 ? x as number : 0), num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  const r = v.rating, plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  return {
    rating: r && num(r.rating) && num(r.deviation) && r.deviation > 0 && num(r.volatility) && r.volatility > 0 && (r.at === null || num(r.at)) ? { rating: r.rating, deviation: r.deviation, volatility: r.volatility, at: r.at } : d.rating,
    history: Array.isArray(v.history) ? v.history.filter(h => h && typeof h.id === 'string' && num(h.at) && typeof h.ok === 'boolean' && num(h.rating)).slice(-HISTORY) : [],
    solved: count(v.solved), tried: count(v.tried), seen: Array.isArray(v.seen) ? v.seen.filter(x => typeof x === 'string').slice(-SEEN) : [],
    daily: plain(v.daily) ? Object.fromEntries(Object.entries(v.daily).filter(([k, x]) => /^\d{4}-\d\d-\d\d$/.test(k) && typeof x === 'boolean')) as Record<string, boolean> : {},
    best: { climb: count(v.best?.climb), clock: count(v.best?.clock) },
    themes: plain(v.themes) ? Object.fromEntries(Object.entries(v.themes).filter(([, x]) => Array.isArray(x) && x.length === 2 && x.every(n => Number.isInteger(n) && n >= 0))) as Record<string, [number, number]> : {},
  };
}

export type Kind = 'rated' | 'practice' | 'daily' | 'run';
/** The record after one puzzle. Only `rated` puzzles move the rating; every kind counts for the themes and is not given again soon. A daily puzzle counts once. */
export function withPuzzle(r: PuzzleRecord, p: Puzzle, ok: boolean, kind: Kind, now: number, day: string): PuzzleRecord {
  if (kind === 'daily' && day in r.daily) return r;
  const themes = { ...r.themes };
  for (const t of p.themes) { const [s, n] = themes[t] ?? [0, 0]; themes[t] = [s + (ok ? 1 : 0), n + 1]; }
  const rating = kind === 'rated' ? afterPuzzle(r.rating, p, ok, now) : r.rating;
  const days = kind === 'daily' ? Object.fromEntries(Object.entries({ ...r.daily, [day]: ok }).sort().slice(-DAYS)) : r.daily;
  return { ...r, themes, rating, daily: days, solved: r.solved + (ok ? 1 : 0), tried: r.tried + 1, seen: [...r.seen.filter(x => x !== p.id), p.id].slice(-SEEN),
    history: kind === 'rated' ? [...r.history, { id: p.id, at: now, ok, rating: Math.round(rating.rating) }].slice(-HISTORY) : r.history };
}

export const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
/** Days in a row with the daily puzzle solved, up to today, or up to yesterday while today's is still open. */
export function daysInARow(daily: Record<string, boolean>, today: string): number {
  let n = 0, t = Date.parse(`${today}T00:00:00Z`);
  if (!(today in daily)) t -= 86_400_000;
  for (; daily[dayOf(t)]; t -= 86_400_000) n++;
  return n;
}

const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
let current: PuzzleRecord | null = null;
const listeners = new Set<() => void>(), tell = () => { for (const l of listeners) l(); };
export const puzzleRecord = () => (current ??= readRecord(stored()));
export function keepRecord(r: PuzzleRecord) { current = r; try { localStorage.setItem(KEY, JSON.stringify(r)); } catch { /* storage off or full: kept until the page is closed */ } tell(); }
if (typeof addEventListener === 'function') addEventListener('storage', e => { if (e.key === KEY || e.key === null) { current = null; tell(); } });
export const usePuzzleRecord = () => useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, puzzleRecord);

// ------------------------------------------------------------------ the puzzles themselves

const files = new Map<number, Promise<Puzzle[]>>();
export function loadBand(band: number): Promise<Puzzle[]> {
  let f = files.get(band);
  if (!f) {
    f = fetch(`/puzzles/${band}.txt`).then(async r => { if (!r.ok) throw new Error('The puzzles could not be loaded.'); return (await r.text()).trim().split('\n').filter(Boolean).map(parsePuzzle); });
    files.set(band, f);
    f.catch(() => files.delete(band));
  }
  return f;
}
export async function dailyPuzzle(day: string): Promise<Puzzle> { const all = await loadBand(DAILY_BAND); return all[dailyIndex(day, all.length)]!; }

/** Bands from the nearest to a rating outwards. */
export const bandsAround = (rating: number) => { const at = Math.min(BANDS.at(-1)! + 99, Math.max(BANDS[0]!, rating)); return [...BANDS].sort((a, b) => Math.abs(a + 50 - at) - Math.abs(b + 50 - at) || a - b); };

/** A puzzle near a rating, with a theme if one is asked for, that this visitor has not been given yet (or, when they have had them all, long ago). */
export async function pickPuzzle(rating: number, theme: string | null, seen: readonly string[], random = Math.random): Promise<Puzzle | null> {
  const given = new Map(seen.map((id, i) => [id, i]));
  let oldest: { p: Puzzle; i: number } | null = null;
  const target = theme ? rating : rating + (random() - 0.5) * 200;
  for (const band of theme ? bandsAround(target) : [bandOf(target), ...bandsAround(target)]) {
    const all = (await loadBand(band)).filter(p => !theme || p.themes.includes(theme)), left = all.filter(p => !given.has(p.id));
    if (left.length) return left[Math.floor(random() * left.length)]!;
    for (const p of all) { const i = given.get(p.id)!; if (!oldest || i < oldest.i) oldest = { p, i }; }
  }
  return oldest?.p ?? null;
}
