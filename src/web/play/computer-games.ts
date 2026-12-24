// Games against the computer, kept in this browser: the unfinished ones can be carried on later, the finished ones reviewed.
import { useSyncExternalStore } from 'react';
import { play, variantOf, type VariantId } from '../../shared/variants.ts';

/** An opponent as it was chosen: which one, and how strong. */
export interface SavedSeat { id: string; name: string; level: number; levelName: string }
export interface ComputerGame {
  id: string; variant: VariantId; startFen: string; n960: number | null; moves: string[];
  you: 'white' | 'black'; opponent: SavedSeat;
  result: '1-0' | '0-1' | '1/2-1/2' | null; reason: string | null;
  /** When the last move was made. */
  at: number;
}
const KEY = 'ucrn-computer-games', FINISHED = 60, UNFINISHED = 6;

const text = (x: unknown, max: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= max;
/** Reads what was stored; a game that is not in the right shape is left out. */
export function readGames(stored: string | null): ComputerGame[] {
  let v: unknown;
  try { v = JSON.parse(stored ?? '[]'); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return (v as Partial<ComputerGame>[]).filter((g): g is ComputerGame => !!g && typeof g === 'object' && text(g.id, 60) && typeof g.variant === 'string' && !!variantOf(g.variant) && text(g.startFen, 200)
    && (g.n960 === null || Number.isInteger(g.n960)) && Array.isArray(g.moves) && g.moves.length <= 2000 && g.moves.every(m => text(m, 8)) && (g.you === 'white' || g.you === 'black')
    && !!g.opponent && text(g.opponent.id, 200) && text(g.opponent.name, 200) && Number.isInteger(g.opponent.level) && typeof g.opponent.levelName === 'string'
    && (g.result === null || ['1-0', '0-1', '1/2-1/2'].includes(g.result as string)) && (g.reason === null || typeof g.reason === 'string') && Number.isFinite(g.at));
}
/** The list with this game in it, the latest first, and the oldest beyond what is kept left out. */
export function withGame(list: ComputerGame[], g: ComputerGame): ComputerGame[] {
  let done = 0, open = 0;
  return [g, ...list.filter(x => x.id !== g.id)].sort((a, b) => b.at - a.at).filter(x => (x.result ? ++done <= FINISHED : ++open <= UNFINISHED));
}
/** The positions of a game, or null if a move in it is not legal. */
export function positionsOf(g: Pick<ComputerGame, 'variant' | 'startFen' | 'moves'>): string[] | null {
  const out = [g.startFen];
  for (const m of g.moves) { const next = play(g.variant, out.at(-1)!, m); if (!next) return null; out.push(next); }
  return out;
}

let current: ComputerGame[] | null = null;
const listeners = new Set<() => void>(), tell = () => { for (const l of listeners) l(); };
export const computerGames = () => (current ??= readGames((() => { try { return localStorage.getItem(KEY); } catch { return null; } })()));
function store(list: ComputerGame[]) { current = list; try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage off or full: kept until the page is closed */ } tell(); }
export const keepGame = (g: ComputerGame) => store(withGame(computerGames(), g));
export const dropGame = (id: string) => store(computerGames().filter(g => g.id !== id));
if (typeof addEventListener === 'function') addEventListener('storage', e => { if (e.key === KEY || e.key === null) { current = null; tell(); } });
export const useComputerGames = () => useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, computerGames);
