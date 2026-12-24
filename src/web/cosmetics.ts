import type { CSSProperties } from 'react';
import { characterOf, figureFile, materialFile } from '../shared/characters.ts';
import { textureFile, textureOf } from '../shared/textures.ts';
// The reward key and the looks it has equipped, kept in this browser. The key is the only proof of a reward account: it is
// stored in localStorage (so it survives closing the tab) and sent only to this site, as a bearer token.
import { useSyncExternalStore } from 'react';
import { DEFAULT_EQUIPPED, newRewardKey, normalizeEquipped, REWARD_KEY, type Equipped } from '../shared/rewards.ts';

const KEY = 'ucrn-reward-key', LOOKS = 'ucrn-equipped';
const listeners = new Set<() => void>();
const read = <T,>(name: string, fallback: T): T => { try { const v = localStorage.getItem(name); return v ? JSON.parse(v) as T : fallback; } catch { return fallback; } };
let snapshot = { key: read<string | null>(KEY, null), equipped: normalizeEquipped(read<Equipped>(LOOKS, DEFAULT_EQUIPPED)) };
function write(next: Partial<typeof snapshot>) {
  snapshot = { ...snapshot, ...next };
  try {
    if (snapshot.key) localStorage.setItem(KEY, JSON.stringify(snapshot.key)); else localStorage.removeItem(KEY);
    localStorage.setItem(LOOKS, JSON.stringify(snapshot.equipped));
  } catch { /* storage off: the key lasts for this page only */ }
  for (const l of listeners) l();
}
addEventListener('storage', () => { snapshot = { key: read(KEY, null), equipped: normalizeEquipped(read(LOOKS, DEFAULT_EQUIPPED)) }; for (const l of listeners) l(); });

export const rewardKey = () => snapshot.key;
export const useCosmetics = () => useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, () => snapshot);
export const createKey = () => write({ key: newRewardKey() });
/** Uses a key from another browser or a backup. Returns false if it is not a reward key. */
export function useKey(key: string): boolean {
  if (!REWARD_KEY.test(key.trim())) return false;
  write({ key: key.trim(), equipped: DEFAULT_EQUIPPED });
  return true;
}
export const forgetKey = () => write({ key: null, equipped: DEFAULT_EQUIPPED });
export const setEquipped = (equipped: Equipped) => write({ equipped: normalizeEquipped(equipped) });

/** Luxury boards drawn with colours and lines only, not textures: they keep their own background sizes. */
const PLAIN_LUX = new Set(['board-lux-blueprint', 'board-lux-neon', 'board-lux-sunset', 'board-lux-mint', 'board-lux-contrast', 'board-lux-artdeco']);
/** Class names for a board with the equipped looks. */
/** The finish of each colour: its own if set, else the one for both. Classes look-fw-<name> (White) and look-fb-<name> (Black). */
export const finishOf = (e: Equipped, c: 'white' | 'black') => (c === 'white' ? e.finishWhite : e.finishBlack) ?? e.finish ?? null;
const finishClasses = (e: Equipped) => [['fw', finishOf(e, 'white')], ['fb', finishOf(e, 'black')]].filter(([, f]) => f).map(([k, f]) => `look-${k}-${f!.replace('mod-finish-', '')}`);
export const boardClass = (e: Equipped) => [`look-${e.board}`, ...(e.board.startsWith('board-lux-') && !PLAIN_LUX.has(e.board) ? ['look-mat'] : []), ...(textureOf(e.board) ? ['look-tex'] : []), ...(characterOf(e.board) ? ['look-char'] : []), `look-${e.pieces}`, ...finishClasses(e), ...e.mods.map(m => `look-${m}`), ...(e.colors ? ['look-custom'] : [])].join(' ');
/** Inline style for a texture or character board: its files and colours as CSS variables, so one set of rules draws them all. */
export const boardStyle = (e: Equipped): CSSProperties | undefined => {
  const t = textureOf(e.board), c = characterOf(e.board);
  const style = { ...(t ? { '--tex': `url(${textureFile(t.id)})` } : {}),
    ...(c ? { '--fig-l': `url(${figureFile(c, 'light')})`, '--fig-d': `url(${figureFile(c, 'dark')})`, '--mat-l': `url(${materialFile(c.light)})`, '--mat-d': `url(${materialFile(c.dark)})`,
      '--base-l': c.colors[0], '--base-d': c.colors[1], '--frame': c.frame[0], '--edge': c.frame[1] } : {}), ...(e.colors ? { '--c-light': e.colors.light, '--c-dark': e.colors.dark } : {}) };
  return Object.keys(style).length ? style as CSSProperties : undefined;
};
