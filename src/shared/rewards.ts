// Rewards: points earned by contributing, spent on looks for this site. They buy nothing else and have no money value.
import { PIECE_SETS } from './piece-sets.ts';
import { TEXTURE_BOARDS } from './textures.ts';
import { MODEL_SETS } from './models3d.ts';

/** Points for each accepted result (a game or an analysis), counted at most this many a day per reward account. */
export const GAME_POINTS = 1;
export const GAME_POINTS_PER_DAY = 300;
/** For the author of a change that passed both stages of the site's test. */
export const PATCH_PASSED_POINTS = 200;
/** For the author of a change that the engine's own project merged. */
export const UPSTREAM_ACCEPTED_POINTS = 2000;

export type ItemKind = 'board' | 'pieces' | 'mod' | 'badge';
/** An item that is earned, never bought: owned once the account reaches the rank, or holds the badge (either is enough). */
export interface Unlock { rank?: RankId; badge?: 'patch-author' | 'upstream' }
export interface ShopItem { id: string; kind: ItemKind; name: string; price: number; description: string; unlock?: Unlock }

/**
 * Ranks, from every point ever earned (results plus points from changes; spending never lowers a rank). Each rank takes a shop
 * discount and unlocks items that cannot be bought. Results earn at most GAME_POINTS_PER_DAY a day, so the upper ranks take months
 * of steady contributing, or changes that pass the site's test.
 */
export const RANKS = [
  { id: 'apprentice', name: 'Apprentice', at: 0, discount: 0 },
  { id: 'bronze', name: 'Bronze', at: 250, discount: 5 },
  { id: 'silver', name: 'Silver', at: 1000, discount: 10 },
  { id: 'gold', name: 'Gold', at: 5000, discount: 15 },
  { id: 'platinum', name: 'Platinum', at: 20000, discount: 20 },
  { id: 'grandmaster', name: 'Grandmaster', at: 75000, discount: 25 },
] as const;
export type RankId = typeof RANKS[number]['id'];
export type Rank = typeof RANKS[number];
export const rankOf = (lifetime: number): Rank => [...RANKS].reverse().find(r => lifetime >= r.at)!;
export const nextRank = (lifetime: number): Rank | null => RANKS.find(r => r.at > lifetime) ?? null;
export const rankById = (id: string): Rank | undefined => RANKS.find(r => r.id === id);
/** What an item costs at a rank: the discount, rounded so the price stays a whole number of points. */
export const priceAt = (item: ShopItem, lifetime: number) => Math.ceil(item.price * (100 - rankOf(lifetime).discount) / 100);
/** Whether an earned item is unlocked for an account with this lifetime total and these badges. */
export const isUnlocked = (u: Unlock, lifetime: number, badges: readonly string[]) =>
  (u.rank !== undefined && lifetime >= rankById(u.rank)!.at) || (u.badge !== undefined && badges.includes(u.badge));
export function unlockText(u: Unlock): string {
  const parts = [u.rank && `reach ${rankById(u.rank)!.name} rank`, u.badge && `earn the ${u.badge === 'patch-author' ? 'Patch author' : 'Upstream contributor'} badge`].filter(Boolean);
  return `Earned, never sold: ${parts.join(' or ')}.`;
}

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
  // Milestone 13: luxury and royal looks, a 3D view, and piece sets by other artists (src/shared/piece-sets.ts).
  { id: 'board-ivory', kind: 'board', name: 'Ivory and ebony', price: 600, description: 'Polished ivory and black ebony.' },
  { id: 'board-royal', kind: 'board', name: 'Royal velvet', price: 900, description: 'Purple velvet and gold leaf.' },
  { id: 'board-throne', kind: 'board', name: 'Throne room', price: 1200, description: 'Crimson and gold, fit for a coronation.' },
  { id: 'board-glass', kind: 'board', name: 'Crystal', price: 800, description: 'Frosted glass over light.' },
  { id: 'pieces-royal', kind: 'pieces', name: 'Crown jewels', price: 900, description: 'Gold against amethyst, with a gleam.' },
  ...MODEL_SETS.map(m => ({ id: `mod-3dset-${m.id}`, kind: 'mod' as const, name: `${m.name} (3D pieces)`, price: m.price, description: `Real 3D pieces on the Play page’s 3D board (needs the 3D table). By ${m.author}, ${m.license}.` })),
  ...TEXTURE_BOARDS.map(t => ({ id: `board-tex-${t.id}`, kind: 'board' as const, name: t.name, price: t.price, description: `A board of real ${t.name.toLowerCase()} texture. ${t.authors.length ? `By ${t.authors.join(', ')}, ` : ''}CC0, from Poly Haven.` })),
  ...PIECE_SETS.map(s => ({ id: `pieces-set-${s.id}`, kind: 'pieces' as const, name: s.name, price: s.price, description: `${s.description} By ${s.author}, ${s.license}.` })),
  { id: 'mod-frame', kind: 'mod', name: 'Gilded frame', price: 350, description: 'A carved gold frame around the board.' },
  { id: 'mod-3d', kind: 'mod', name: '3D table', price: 700, description: 'Tilts the board onto a table in perspective; the Play page also gets a full 3D board.' },
  { id: 'badge-royal', kind: 'badge', name: 'Royal patron', price: 2500, description: 'A crowned badge shown with your proposals.' },
  // Luxury boards with material textures drawn by this project (src/web/looks/), and piece finishes. One finish at a time.
  { id: 'board-lux-diagram', kind: 'board', name: 'Book diagram', price: 400, description: 'Hatched squares on old paper, like a printed chess book.' },
  { id: 'board-lux-walnut', kind: 'board', name: 'Maple and walnut', price: 450, description: 'Straight-grained hardwoods, like a club set.' },
  { id: 'board-lux-leather', kind: 'board', name: 'Tooled leather', price: 600, description: 'Tan and oxblood hide with a stitched edge.' },
  { id: 'board-lux-rosewood', kind: 'board', name: 'Rosewood and maple', price: 650, description: 'Red rosewood inlaid with pale maple.' },
  { id: 'board-lux-carrara', kind: 'board', name: 'Carrara marble', price: 750, description: 'Veined white Carrara and grey bardiglio.' },
  { id: 'board-lux-malachite', kind: 'board', name: 'Malachite and onyx', price: 900, description: 'Banded green malachite and white onyx.' },
  { id: 'board-lux-lapis', kind: 'board', name: 'Lapis lazuli', price: 1100, description: 'Deep blue lapis flecked with gold, on white marble.' },
  { id: 'mod-finish-rose', kind: 'mod', name: 'Rose gold finish', price: 500, description: 'Rose gold and dark bronze pieces. For drawn piece sets; one finish at a time.' },
  { id: 'mod-finish-jade', kind: 'mod', name: 'Jade finish', price: 700, description: 'Pale jade against violet obsidian. For drawn piece sets; one finish at a time.' },
  { id: 'mod-finish-sapphire', kind: 'mod', name: 'Sapphire finish', price: 900, description: 'Ivory against deep sapphire. For drawn piece sets; one finish at a time.' },
  // Earned only (see RANKS). Price 0 here means nothing: these are owned when unlocked, and the shop refuses to sell them.
  { id: 'mod-finish-silver', kind: 'mod', name: 'Silver finish', price: 0, unlock: { rank: 'bronze' }, description: 'Polished silver and gunmetal pieces. For drawn piece sets.' },
  { id: 'mod-finish-gilded', kind: 'mod', name: 'Gilded finish', price: 0, unlock: { rank: 'silver' }, description: 'Gold pieces, and ebony pieces with gold detail. For drawn piece sets.' },
  { id: 'board-lux-gold', kind: 'board', name: 'Gold leaf', price: 0, unlock: { rank: 'gold' }, description: 'Brushed gold leaf and dark stone in a gold border.' },
  { id: 'mod-aura', kind: 'mod', name: 'Royal aura', price: 0, unlock: { rank: 'platinum' }, description: 'A slow golden glow behind both kings. For drawn piece sets.' },
  { id: 'board-lux-grandmaster', kind: 'board', name: 'Grandmaster’s hall', price: 0, unlock: { rank: 'grandmaster', badge: 'upstream' }, description: 'Carrara and bardiglio marble, every square set in gold.' },
  { id: 'mod-finish-ruby', kind: 'mod', name: 'Ruby finish', price: 0, unlock: { badge: 'patch-author' }, description: 'Ivory against deep ruby, for authors of a change that passed. For drawn piece sets.' },
];
/** Piece finishes recolour the same pieces, so only one is worn at a time. */
export const isFinish = (id: string) => id.startsWith('mod-finish-');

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
