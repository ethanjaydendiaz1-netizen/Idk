// Character boards: a figure inlaid across the whole board, dark on the light squares and light on the dark ones, over the site's
// own material textures. The figures are from Game-icons.net (CC BY 3.0); assets/figures/manifest.json names each one's artist and
// pins its hash, and build.mjs draws the two coloured versions this module points to.
import manifest from '../../assets/figures/manifest.json';
import type { Unlock } from './rewards.ts';

export interface CharacterBoard {
  id: string; name: string; description: string; price: number; unlock?: Unlock;
  /** Material textures (src/web/looks) of the light and dark squares. */ light: string; dark: string;
  /** The materials' plain colours, light then dark. */ colors: [string, string];
  /** The figure's colour on light squares and on dark ones. */ ink: string; glow: string;
  /** How strongly the figure is laid over light squares and over dark ones, 0 to 1. */ strength: [number, number];
  /** The border: its body and the line around it. */ frame: [string, string];
  /** The figure's size as a share of the board. */ size: number;
  art: { file: string; sha256: string; title: string; author: string; authorUrl: string; source: string; license: string };
}
export const CHARACTER_BOARDS = manifest as unknown as CharacterBoard[];
export const characterOf = (itemId: string) => itemId.startsWith('board-char-') ? CHARACTER_BOARDS.find(c => `board-char-${c.id}` === itemId) ?? null : null;
export const figureFile = (c: CharacterBoard, square: 'light' | 'dark') => `/figures/${c.id}-${square}.svg`;
export const materialFile = (name: string) => `/figures/materials/${name}.svg`;

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
export const mix = (under: string, over: string, opacity: number) => `#${rgb(under).map((u, i) => Math.round(u + (rgb(over)[i]! - u) * opacity).toString(16).padStart(2, '0')).join('')}`;
/** CIE L*: 0 is black, 100 is white, and equal steps look about equal. */
export function lightness(hex: string): number {
  const [r, g, b] = rgb(hex).map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (y * 24389) / 27;
}
/** Inside the figure, light squares stay at least this much lighter than dark ones, so the board is always easy to read. */
export const MIN_SQUARE_GAP = 24;
