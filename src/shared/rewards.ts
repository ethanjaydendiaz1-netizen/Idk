// Rewards: points earned by contributing, spent on looks for this site. They buy nothing else and have no money value.

/** Points for each accepted result (a game or an analysis), counted at most this many a day per reward account. */
export const GAME_POINTS = 1;
export const GAME_POINTS_PER_DAY = 300;
/** For the author of a change that passed both stages of the site's test. */
export const PATCH_PASSED_POINTS = 200;
/** For the author of a change that the engine's own project merged. */
export const UPSTREAM_ACCEPTED_POINTS = 2000;

export type ItemKind = 'board' | 'pieces' | 'mod' | 'badge';
export interface ShopItem { id: string; kind: ItemKind; name: string; price: number; description: string }

/** Everything the shop offers. Prices are in points; price 0 is owned by everyone. Ids are stored: never rename one. */
export const SHOP: ShopItem[] = [
  { id: 'board-classic', kind: 'board', name: 'Classic', price: 0, description: 'The site’s slate-blue board.' },
  { id: 'board-tournament', kind: 'board', name: 'Tournament', price: 100, description: 'Green and white, like a club vinyl board.' },
  { id: 'board-walnut', kind: 'board', name: 'Walnut', price: 150, description: 'Dark wood and maple.' },
  { id: 'board-marble', kind: 'board', name: 'Marble', price: 200, description: 'Grey stone and white marble.' },
  { id: 'board-ocean', kind: 'board', name: 'Ocean', price: 250, description: 'Deep blue and sea foam.' },
  { id: 'board-midnight', kind: 'board', name: 'Midnight', price: 400, description: 'Near-black and slate, for dark rooms.' },
  { id: 'pieces-classic', kind: 'pieces', name: 'Classic', price: 0, description: 'Solid pieces.' },
  { id: 'pieces-letters', kind: 'pieces', name: 'Letters', price: 100, description: 'K, Q, R, B, N and P, as in notation.' },
  { id: 'pieces-outline', kind: 'pieces', name: 'Outline', price: 150, description: 'Hollow pieces with a strong edge.' },
  { id: 'pieces-gold', kind: 'pieces', name: 'Gold and silver', price: 300, description: 'Metallic colours for both sides.' },
  { id: 'pieces-neon', kind: 'pieces', name: 'Neon', price: 500, description: 'Glowing pieces.' },
  { id: 'mod-coordinates', kind: 'mod', name: 'Coordinates', price: 75, description: 'Files and ranks along the board edge.' },
  { id: 'mod-rounded', kind: 'mod', name: 'Rounded board', price: 50, description: 'Soft corners on the board.' },
  { id: 'mod-shadows', kind: 'mod', name: 'Piece shadows', price: 100, description: 'A drop shadow under every piece.' },
  { id: 'badge-supporter', kind: 'badge', name: 'Supporter', price: 1000, description: 'A badge shown with your proposals.' },
];

/** Badges that are earned, never sold. */
export const EARNED_BADGES = {
  contributor: 'Contributor: computed accepted results',
  'patch-author': 'Patch author: a change passed the site’s two-stage test',
  upstream: 'Upstream contributor: a change was merged by the engine’s own project',
} as const;

export interface Equipped { board: string; pieces: string; mods: string[] }
export const DEFAULT_EQUIPPED: Equipped = { board: 'board-classic', pieces: 'pieces-classic', mods: [] };
export const itemById = (id: string) => SHOP.find(i => i.id === id);

/** A reward key is made in the browser and never leaves it except to prove ownership: 32 random bytes, base64url. */
export const REWARD_KEY = /^ucrn_rk_[A-Za-z0-9_-]{43}$/;
export function newRewardKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return 'ucrn_rk_' + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
