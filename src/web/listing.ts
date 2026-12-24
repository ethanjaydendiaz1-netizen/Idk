// What the Engines page and the shop list for a set of filters. No browser parts, so it can be tested on its own.
import { characterOf } from '../shared/characters.ts';
import { priceAt, SHOP, type ItemKind, type ShopItem } from '../shared/rewards.ts';

/** Where an engine can run, from its builds. */
export type Where = 'plays' | 'worker' | 'waiting' | 'none';
export const ENGINE_FILTERS = [['all', 'All'], ['plays', 'Play here'], ['worker', 'Desktop worker'], ['waiting', 'Not running yet'], ['yours', 'Yours']] as const;
export type EngineFilter = typeof ENGINE_FILTERS[number][0];
/** The cards a filter and a search show: every word must be in the card's text. */
export function matchCards<T extends { name: string; note: string; summary: string; facts: string[]; where: Where; group: string }>(cards: T[], filter: EngineFilter, search: string): T[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return cards.filter(c => (filter === 'all' || (filter === 'yours' ? c.group === 'yours' : filter === 'waiting' ? c.where === 'waiting' || c.where === 'none' : c.where === filter))
    && words.every(w => [c.name, c.note, c.summary, ...c.facts].join(' ').toLowerCase().includes(w)));
}

export const KINDS: { id: ItemKind; title: string; note: string }[] = [
  { id: 'board', title: 'Boards', note: 'Character boards carry a figure inlaid across all 64 squares, kept light enough on one colour and dark enough on the other that the squares and pieces stay easy to read.' },
  { id: 'pieces', title: 'Piece sets', note: 'Drawn sets by other artists, and the site’s own glyphs.' },
  { id: 'finish', title: 'Piece finishes', note: 'A finish recolours whichever piece set you use, strongest on drawn sets. Wear one on both sides, or a different one for White and for Black: in online games your opponent sees the style of the side you play.' },
  { id: 'mod', title: 'Board mods', note: 'Frames, coordinates, shadows and the 3D table.' },
  { id: 'title', title: 'Titles', note: 'Worn next to your name in online games and on the rating list. One at a time. Some are earned by your rating or your contributions, never sold.' },
  { id: 'feature', title: 'Features', note: 'Things the site does for you once you own them.' },
  { id: 'badge', title: 'Badges', note: 'Shown with your proposals.' },
];
export const KIND_TITLE = Object.fromEntries(KINDS.map(k => [k.id, k.title])) as Record<ItemKind, string>;
export type View = 'featured' | ItemKind;
export type Show = 'all' | 'afford' | 'new' | 'owned' | 'earned';
export type Sort = 'default' | 'low' | 'high' | 'name';
export interface Filters { view: View; cat: string; q: string; show: Show; sort: Sort }

/** The items a set of filters leaves, in order. Searching looks through every kind. */
export function filterItems(f: Pick<Filters, 'cat' | 'q' | 'show' | 'sort'> & { view: View | 'any' }, me: { owned: string[]; balance: number; lifetime: number }): ShopItem[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = SHOP.filter(i => (words.length > 0 || f.view === 'any' || i.kind === f.view) && (words.length > 0 || !f.cat || i.category === f.cat)
    && words.every(w => `${i.name} ${i.category} ${KIND_TITLE[i.kind]} ${i.description}`.toLowerCase().includes(w))
    && (f.show === 'all' || (f.show === 'owned' ? me.owned.includes(i.id) : f.show === 'earned' ? !!i.unlock : !me.owned.includes(i.id) && !i.unlock && (f.show === 'new' || priceAt(i, me.lifetime) <= me.balance))));
  if (f.sort === 'name') return out.sort((a, b) => a.name.localeCompare(b.name));
  if (f.sort === 'low' || f.sort === 'high') return out.sort((a, b) => (f.sort === 'low' ? 1 : -1) * (a.price - b.price));
  // As listed, with the character boards first among the boards.
  return out.sort((a, b) => Number(!!characterOf(b.id)) - Number(!!characterOf(a.id)));
}
