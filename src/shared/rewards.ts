// Rewards: points earned by contributing or playing, spent on looks and perks for this site. Points have no money value and cannot be bought;
// some perks can also be bought with money directly (see PAID_DEFAULT_PRICES).
import { PIECE_SETS } from './piece-sets.ts';
import { CHARACTER_BOARDS } from './characters.ts';
import { TEXTURE_BOARDS } from './textures.ts';
import { MODEL_SETS } from './models3d.ts';

/** Points for each accepted result (a game or an analysis), counted at most this many a day per reward account. */
export const GAME_POINTS = 1;
export const GAME_POINTS_PER_DAY = 300;
/** For the author of a change that passed both stages of the site's test. Large, because improving an engine is the hardest work here. */
export const PATCH_PASSED_POINTS = 2500;
/** For the author of a change that the engine's own project merged. */
export const UPSTREAM_ACCEPTED_POINTS = 15000;
/** Stakes a rated online game may have. Points move from the loser to the winner; none are created. */
export const PLAY_STAKES = [10, 25, 50, 100] as const;

export type ItemKind = 'board' | 'pieces' | 'finish' | 'mod' | 'badge' | 'title' | 'feature';
/** An item that is earned, never bought: owned once the account reaches the rank, holds the badge, or has reached the rating in
 * online games (any one is enough). */
export interface Unlock { rank?: RankId; badge?: 'patch-author' | 'upstream'; peakRating?: number }
export interface ShopItem { id: string; kind: ItemKind; name: string; price: number; description: string; unlock?: Unlock; category?: string }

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
export const isUnlocked = (u: Unlock, lifetime: number, badges: readonly string[], peakRating = 0) =>
  (u.rank !== undefined && lifetime >= rankById(u.rank)!.at) || (u.badge !== undefined && badges.includes(u.badge)) ||
  (u.peakRating !== undefined && peakRating >= u.peakRating);
export function unlockText(u: Unlock): string {
  const parts = [u.rank && `reach ${rankById(u.rank)!.name} rank`, u.badge && `earn the ${u.badge === 'patch-author' ? 'Patch author' : 'Upstream contributor'} badge`,
    u.peakRating && `reach a rating of ${u.peakRating} in rated online games`].filter(Boolean);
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
  { id: 'mod-flat', kind: 'mod', name: 'Flat pieces', price: 0, description: 'Drawn pieces are lit as solids, with a bevel and a sheen. This turns that off, for the flat look.' },
  { id: 'badge-supporter', kind: 'badge', name: 'Supporter', price: 1000, description: 'A badge shown with your proposals.' },
  // Luxury and royal looks, a 3D view, and piece sets by other artists (src/shared/piece-sets.ts).
  { id: 'board-ivory', kind: 'board', name: 'Ivory and ebony', price: 600, description: 'Polished ivory and black ebony.' },
  { id: 'board-royal', kind: 'board', name: 'Royal velvet', price: 900, description: 'Purple velvet and gold leaf.' },
  { id: 'board-throne', kind: 'board', name: 'Throne room', price: 1200, description: 'Crimson and gold, fit for a coronation.' },
  { id: 'board-glass', kind: 'board', name: 'Crystal', price: 800, description: 'Frosted glass over light.' },
  { id: 'pieces-royal', kind: 'pieces', name: 'Crown jewels', price: 900, description: 'Gold against amethyst, with a gleam.' },
  ...MODEL_SETS.map(m => ({ id: `mod-3dset-${m.id}`, kind: 'mod' as const, name: `${m.name} (3D pieces)`, price: m.price, description: `Real 3D pieces on the Play page’s 3D board (needs the 3D table). By ${m.author}, ${m.license}.` })),
  ...CHARACTER_BOARDS.map(c => ({ id: `board-char-${c.id}`, kind: 'board' as const, name: c.name, price: c.unlock ? 0 : c.price, category: 'Characters', description: `${c.description} Figure by ${c.art.author}, CC BY 3.0.`, ...(c.unlock ? { unlock: c.unlock } : {}) })),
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
  { id: 'mod-finish-rose', kind: 'finish', name: 'Rose gold finish', price: 500, description: 'Rose gold and dark bronze pieces. Strongest on drawn piece sets.' },
  { id: 'mod-finish-jade', kind: 'finish', name: 'Jade finish', price: 700, description: 'Pale jade against violet obsidian. Strongest on drawn piece sets.' },
  { id: 'mod-finish-sapphire', kind: 'finish', name: 'Sapphire finish', price: 1500, description: 'Cut sapphire: faceted pieces that catch the light, pale sapphire for White and deep sapphire for Black.' },
  // Earned only (see RANKS). Price 0 here means nothing: these are owned when unlocked, and the shop refuses to sell them.
  { id: 'mod-finish-silver', kind: 'finish', name: 'Silver finish', price: 0, unlock: { rank: 'bronze' }, description: 'Polished silver and gunmetal pieces. Strongest on drawn piece sets.' },
  { id: 'mod-finish-gilded', kind: 'finish', name: 'Gilded finish', price: 0, unlock: { rank: 'silver' }, description: 'Gold pieces, and ebony pieces with gold detail. For drawn piece sets.' },
  { id: 'board-lux-gold', kind: 'board', name: 'Gold leaf', price: 0, unlock: { rank: 'gold' }, description: 'Brushed gold leaf and dark stone in a gold border.' },
  { id: 'mod-aura', kind: 'mod', name: 'Royal aura', price: 0, unlock: { rank: 'platinum' }, description: 'A slow golden glow behind both kings. For drawn piece sets.' },
  { id: 'board-lux-grandmaster', kind: 'board', name: 'Grandmaster’s hall', price: 0, unlock: { rank: 'grandmaster', badge: 'upstream' }, description: 'Carrara and bardiglio marble, every square set in gold.' },
  { id: 'mod-finish-ruby', kind: 'finish', name: 'Ruby finish', price: 0, unlock: { badge: 'patch-author' }, description: 'Ivory against deep ruby, for authors of a change that passed. For drawn piece sets.' },
];

// More looks. Boards use the textures in src/web/looks/ (scripts/gen-looks.mjs); finishes are CSS treatments.
const board = (id: string, name: string, price: number, category: string, description: string): ShopItem => ({ id: `board-lux-${id}`, kind: 'board', name, price, category, description });
const finish = (id: string, name: string, price: number, category: string, description: string): ShopItem => ({ id: `mod-finish-${id}`, kind: 'finish', name, price, category, description });
SHOP.push(
  board('ebony', 'Ebony and boxwood', 700, 'Wood', 'Near-black ebony and pale yellow boxwood, the traditional pairing.'),
  board('zebra', 'Zebrawood', 750, 'Wood', 'Bold dark stripes over golden wood, with ebony.'),
  board('olive', 'Olive and walnut', 650, 'Wood', 'Swirling olive wood and dark walnut.'),
  board('cherry', 'Cherry and birch', 550, 'Wood', 'Warm red cherry and creamy birch.'),
  board('teak', 'Teak and bamboo', 500, 'Wood', 'Oiled teak and jointed bamboo.'),
  board('travertine', 'Travertine and slate', 600, 'Stone & marble', 'Pitted Roman travertine and grey-blue slate.'),
  board('granite', 'Granite', 650, 'Stone & marble', 'Speckled granite on white marble.'),
  board('sandstone', 'Sandstone and slate', 550, 'Stone & marble', 'Layered desert sandstone and slate.'),
  board('verde', 'Verde Alpi marble', 850, 'Stone & marble', 'Deep green marble with pale veins, on white.'),
  board('rosso', 'Rosso Levanto marble', 850, 'Stone & marble', 'Red marble with cream veins, on white.'),
  board('noir', 'Nero Marquina marble', 950, 'Stone & marble', 'Black marble veined with gold, on white.'),
  board('terrazzo', 'Terrazzo', 600, 'Stone & marble', 'Coloured chips set in pale stone, with slate.'),
  board('amethyst', 'Amethyst', 1200, 'Gemstone', 'Violet amethyst and pearl.'),
  board('rosequartz', 'Rose quartz and obsidian', 1200, 'Gemstone', 'Soft pink quartz against black obsidian.'),
  board('turquoise', 'Turquoise', 1100, 'Gemstone', 'Veined turquoise on white marble.'),
  board('tigerseye', 'Tiger’s eye', 1150, 'Gemstone', 'Banded gold-brown tiger’s eye and boxwood.'),
  board('emerald', 'Emerald', 1400, 'Gemstone', 'Clouded green emerald and pearl.'),
  board('sapphire', 'Sapphire', 1400, 'Gemstone', 'Deep blue sapphire and pearl.'),
  board('ruby', 'Ruby', 1400, 'Gemstone', 'Blood-red ruby and pearl.'),
  board('obsidian', 'Obsidian and pearl', 1300, 'Gemstone', 'Glassy black obsidian and lustrous pearl.'),
  board('baize', 'Club baize', 450, 'Cloth, leather & paper', 'Billiard-green felt, like a club table.'),
  board('denim', 'Denim and linen', 450, 'Cloth, leather & paper', 'Indigo denim and natural linen.'),
  board('navy', 'Navy leather', 700, 'Cloth, leather & paper', 'Navy and cream hide.'),
  board('washi', 'Washi and slate', 550, 'Cloth, leather & paper', 'Fibrous Japanese paper and slate.'),
  board('chalk', 'Chalk and paper', 400, 'Cloth, leather & paper', 'A schoolroom chalkboard and paper.'),
  board('ice', 'Ice palace', 900, 'Colour & pattern', 'Frosted ice and glacier blue.'),
  board('blueprint', 'Blueprint', 350, 'Colour & pattern', 'White grid lines on drafting blue.'),
  board('neon', 'Neon grid', 500, 'Colour & pattern', 'Glowing magenta and cyan lines on black.'),
  board('sunset', 'Sunset', 400, 'Colour & pattern', 'Peach and violet, like the sky at dusk.'),
  board('mint', 'Mint and coral', 300, 'Colour & pattern', 'Soft pastel mint and coral.'),
  board('contrast', 'High contrast', 150, 'Colour & pattern', 'Pure white and deep grey, for the clearest view of the pieces.'),
  board('artdeco', 'Art deco', 1000, 'Royal', 'Black lacquer and champagne gold, with gilded lines.'),
  finish('bronze', 'Bronze', 450, 'Metals', 'Warm cast bronze and dark patina.'),
  finish('copper', 'Copper', 450, 'Metals', 'Bright copper and oxidised dark copper.'),
  finish('brass', 'Brass', 400, 'Metals', 'Polished brass and blackened brass.'),
  finish('platinum', 'Platinum', 1600, 'Metals', 'Mirror-polished platinum and dark steel: the brightest metal, with streaked reflections.'),
  finish('gunmetal', 'Gunmetal', 500, 'Metals', 'Bright steel against dark gunmetal.'),
  finish('titanium', 'Anodised titanium', 1200, 'Metals', 'Mirror-polished anodised titanium: hard highlights and streaked reflections, not just a colour.'),
  finish('emerald', 'Emerald', 1500, 'Gems', 'Cut emerald: faceted pieces that catch the light, pale emerald for White and deep emerald for Black.'),
  finish('amethyst', 'Amethyst', 1500, 'Gems', 'Cut amethyst: faceted pieces that catch the light, pale amethyst for White and deep amethyst for Black.'),
  finish('topaz', 'Topaz', 1400, 'Gems', 'Cut golden topaz: faceted pieces that catch the light, pale golden topaz for White and deep golden topaz for Black.'),
  finish('pearl', 'Pearl', 1500, 'Gems', 'White pearl and black pearl, with a soft rainbow sheen across each piece.'),
  finish('opal', 'Opal', 1900, 'Gems', 'Faceted opal whose colour plays slowly across both sides. Still with reduced motion.'),
  finish('marble', 'Marble', 600, 'Stone & glass', 'White marble and grey bardiglio.'),
  finish('frosted', 'Frosted glass', 1200, 'Stone & glass', 'Translucent frosted glass with a bright rim, lit from within.'),
  finish('smoked', 'Smoked glass', 1200, 'Stone & glass', 'Clear and smoked glass with a bright rim; the board shows through.'),
  finish('porcelain', 'Porcelain', 1100, 'Stone & glass', 'Glazed blue-and-white porcelain against cobalt, with a wet shine.'),
  finish('neon', 'Neon', 600, 'Glow', 'Cyan and magenta neon tubes.'),
  finish('ember', 'Ember', 650, 'Glow', 'Pieces that smoulder like coals.'),
  finish('frost', 'Frost', 650, 'Glow', 'An icy blue glow.'),
  finish('shadow', 'Shadow', 550, 'Glow', 'A dark smoke around every piece.'),
  finish('holo', 'Holographic', 2000, 'Glow', 'Faceted holographic foil whose rainbow shifts as you watch. Still with reduced motion.'),
  // Material finishes, textures made inside each piece and lit as a solid (src/web/piece-filters.ts).
  finish('carved', 'Carved boxwood and ebony', 2400, 'Sculpted materials', 'Hand-carved look: pale boxwood with grain, against dark ebony. For drawn piece sets.'),
  finish('stone', 'Carrara and Nero marble', 2800, 'Sculpted materials', 'Polished white Carrara with grey veins, against black Nero Marquina with white veins. For drawn piece sets.'),
  finish('cast', 'Cast silver and iron', 2600, 'Sculpted materials', 'Brushed cast silver against blackened iron, with hard highlights. For drawn piece sets.'),
);
// Titles and features, the big perks. A title is shown next to your name in online games and on the rating list;
// the server checks you own it when you sit down. A feature is something the site does for you. Prices are set against what
// points take to earn: results give at most 300 a day, a change that passes the test 2,500, a merge upstream 15,000.
const title = (id: string, name: string, price: number, category: string, description: string, unlock?: Unlock): ShopItem =>
  ({ id: `title-${id}`, kind: 'title', name, price, category, description, ...(unlock ? { unlock } : {}) });
SHOP.push(
  title('patron', 'Patron', 2000, 'Honours', 'For those who keep the engines running.'),
  title('tactician', 'Tactician', 3000, 'Honours', 'For the sharp of eye.'),
  title('strategist', 'Strategist', 3000, 'Honours', 'For the patient planner.'),
  title('theorist', 'Opening Theorist', 5000, 'Honours', 'For those who know the books.'),
  title('virtuoso', 'Endgame Virtuoso', 5000, 'Honours', 'For those who win the won positions.'),
  title('whisperer', 'Engine Whisperer', 8000, 'Honours', 'For those who understand the machines.'),
  title('grand-patron', 'Grand Patron', 25000, 'Prestige', 'A title few will hold.'),
  title('legend', 'Living Legend', 60000, 'Prestige', 'The most expensive title on the site.'),
  // Earned by playing: peak rating in rated online games on this site (not a FIDE title).
  title('club', 'Club Player', 0, 'Earned in rated games', 'Reached 1600 in rated online games here.', { peakRating: 1600 }),
  title('expert', 'Expert', 0, 'Earned in rated games', 'Reached 1800 in rated online games here.', { peakRating: 1800 }),
  title('site-master', 'Site Master', 0, 'Earned in rated games', 'Reached 2000 in rated online games here. Not a FIDE title.', { peakRating: 2000 }),
  title('site-grandmaster', 'Site Grandmaster', 0, 'Earned in rated games', 'Reached 2300 in rated online games here. Not a FIDE title.', { peakRating: 2300 }),
  // Earned by contributing.
  title('researcher', 'Researcher', 0, 'Earned by contributing', 'Reached Gold rank.', { rank: 'gold' }),
  title('engine-builder', 'Engine Builder', 0, 'Earned by contributing', 'A change was merged by the engine’s own project.', { badge: 'upstream' }),
  title('grandmaster-research', 'Grandmaster of Research', 0, 'Earned by contributing', 'Reached Grandmaster rank.', { rank: 'grandmaster' }),
  { id: 'feature-designer', kind: 'feature', name: 'Board designer', price: 4000, category: 'Features', description: 'Pick your own two square colours, on any board in the site. Overrides the board’s colours while it is on.' },
  { id: 'feature-history', kind: 'feature', name: 'Rating history', price: 2500, category: 'Features', description: 'A chart of your rating and a list of your rated games, with each opponent’s rating and the points won or lost.' },
  { id: 'feature-gm-bot', kind: 'feature', name: 'Grandmaster computer', price: 6000, category: 'Features', description: 'An extra computer level on the Play page that searches ten times longer than the strongest free level.' },
  { id: 'feature-premove', kind: 'feature', name: 'Premoves', price: 8000, category: 'Features', description: 'Make your next move while your opponent is still thinking; it is played the moment it is your turn, if it is still legal. Saves seconds in fast online games.' },
  { id: 'feature-openings', kind: 'feature', name: 'Opening explorer', price: 12000, category: 'Features', description: 'Every opening you have played in rated games, as White and as Black, with how often and how well: see where your repertoire leaks points.' },
  { id: 'feature-accuracy', kind: 'feature', name: 'Accuracy report', price: 20000, category: 'Features', description: 'For each of your analysed rated games: your accuracy, centipawn loss, and your inaccuracies, mistakes and blunders, with the worst moves listed. Games are analysed by the site’s engine after they end.' },
  { id: 'feature-deep-review', kind: 'feature', name: 'Deep review', price: 25000, category: 'Features', description: 'Game review with ten times the search and three engine lines per position: finds more brilliant and great moves and catches subtler mistakes.' },
  { id: 'feature-mistake-trainer', kind: 'feature', name: 'Mistake trainer', price: 30000, category: 'Features', description: 'Every mistake, blunder and miss from your reviewed games becomes a puzzle: find the move you missed, until you have mastered it.' },
  { id: 'feature-coach', kind: 'feature', name: 'Coach', price: 40000, category: 'Features', description: 'A coach beside you in games against the computer: says after each move whether it was strong, an inaccuracy or a blunder and what was better, and gives a hint when you ask. Never in online games.' },
);

/** Categories of the items from before categories existed. */
const FIRST_CATEGORIES: Record<string, string> = {
  'board-classic': 'Classic', 'board-tournament': 'Classic', 'board-walnut': 'Classic', 'board-marble': 'Classic', 'board-ocean': 'Classic', 'board-midnight': 'Classic',
  'board-ivory': 'Royal', 'board-royal': 'Royal', 'board-throne': 'Royal', 'board-glass': 'Royal', 'board-lux-gold': 'Earned', 'board-lux-grandmaster': 'Earned',
  'board-lux-diagram': 'Cloth, leather & paper', 'board-lux-leather': 'Cloth, leather & paper', 'board-lux-walnut': 'Wood', 'board-lux-rosewood': 'Wood',
  'board-lux-carrara': 'Stone & marble', 'board-lux-malachite': 'Gemstone', 'board-lux-lapis': 'Gemstone',
  'pieces-classic': 'Glyphs', 'pieces-letters': 'Glyphs', 'pieces-outline': 'Glyphs', 'pieces-gold': 'Glyphs', 'pieces-neon': 'Glyphs', 'pieces-royal': 'Glyphs',
  'pieces-set-cburnett': 'Classic', 'pieces-set-merida': 'Classic', 'pieces-set-chessnut': 'Classic', 'pieces-set-mpchess': 'Classic',
  'pieces-set-spatial': 'Artistic', 'pieces-set-celtic': 'Artistic', 'pieces-set-fantasy': 'Artistic', 'pieces-set-papercut': 'Artistic',
  'pieces-set-pirouetti': 'Playful', 'pieces-set-totoy': 'Playful', 'pieces-set-kiwen-suwi': 'Playful',
  'pieces-set-shapes': 'Minimal', 'pieces-set-rhosgfx': 'Retro', 'pieces-set-pixel': 'Retro',
  'mod-finish-rose': 'Metals', 'mod-finish-jade': 'Gems', 'mod-finish-sapphire': 'Gems',
  'mod-finish-silver': 'Earned', 'mod-finish-gilded': 'Earned', 'mod-finish-ruby': 'Earned',
};
for (const i of SHOP) i.category ??= i.unlock ? 'Earned' : FIRST_CATEGORIES[i.id] ?? (i.id.startsWith('board-tex-') ? 'Photo texture' : i.kind === 'pieces' ? 'More sets' : i.kind === 'mod' ? 'Mods' : 'Badges');

/** Piece finishes recolour the same pieces, so only one is worn at a time. */
export const isFinish = (id: string) => id.startsWith('mod-finish-');

/** Badges that are earned, never sold. */
export const EARNED_BADGES = {
  contributor: 'Contributor: computed accepted results',
  'patch-author': 'Patch author: a change passed the site’s two-stage test',
  upstream: 'Upstream contributor: a change was merged by the engine’s own project',
} as const;

/** Board colours of your own, with the Board designer feature: two #rrggbb colours. */
export interface CustomColors { light: string; dark: string }
export const HEX_COLOR = /^#[0-9a-f]{6}$/;
/** What is worn: one board, one piece set, at most one piece finish, any board mods, at most one title, and custom colours. */
/** finish is worn by both colours unless finishWhite or finishBlack names another for that colour. */
export interface Equipped { board: string; pieces: string; finish?: string | null; finishWhite?: string | null; finishBlack?: string | null; mods: string[]; title?: string | null; colors?: CustomColors | null }
export const DEFAULT_EQUIPPED: Equipped = { board: 'board-classic', pieces: 'pieces-classic', finish: null, finishWhite: null, finishBlack: null, mods: [], title: null, colors: null };
/** Looks saved before finishes had their own slot kept them among the mods: move the first one over. */
export function normalizeEquipped(e: Partial<Equipped> | null | undefined): Equipped {
  const mods = (e?.mods ?? []).filter(m => typeof m === 'string');
  const old = mods.find(isFinish);
  const c = e?.colors;
  const colors = c && HEX_COLOR.test(c.light) && HEX_COLOR.test(c.dark) ? { light: c.light, dark: c.dark } : null;
  return { board: e?.board ?? DEFAULT_EQUIPPED.board, pieces: e?.pieces ?? DEFAULT_EQUIPPED.pieces, finish: e?.finish ?? old ?? null, finishWhite: isFinish(e?.finishWhite ?? '') ? e!.finishWhite! : null, finishBlack: isFinish(e?.finishBlack ?? '') ? e!.finishBlack! : null, mods: mods.filter(m => !isFinish(m)), title: e?.title ?? null, colors };
}
export const itemById = (id: string) => SHOP.find(i => i.id === id);
/** What an account may show of what it saved: anything it no longer owns (refunded, or an earned item lost) is taken off. */
export function wornOnly(e: Equipped, owned: readonly string[]): Equipped {
  const has = (id: string | null | undefined) => !!id && owned.includes(id);
  return { board: has(e.board) ? e.board : DEFAULT_EQUIPPED.board, pieces: has(e.pieces) ? e.pieces : DEFAULT_EQUIPPED.pieces,
    finish: has(e.finish) ? e.finish! : null, finishWhite: has(e.finishWhite) ? e.finishWhite! : null, finishBlack: has(e.finishBlack) ? e.finishBlack! : null,
    mods: e.mods.filter(has), title: has(e.title) ? e.title! : null, colors: owned.includes('feature-designer') ? e.colors ?? null : null };
}

/** A reward key is made in the browser and never leaves it except to prove ownership: 32 random bytes, base64url. */
export const REWARD_KEY = /^ucrn_rk_[A-Za-z0-9_-]{43}$/;
export function newRewardKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return 'ucrn_rk_' + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

// --- Earning without improving an engine ---
//
// Two ways, both counted by the server from what it saw happen; nothing the page says is trusted:
// 1. Playing rated games: ACTIVITY.perGame points for a finished rated game of at least ACTIVITY.minPlies plies in which each
//    side thought for ACTIVITY.minSecondsEach seconds in all (server clock), against an opponent who has not already earned you this today, from a different network, at most ACTIVITY.perDay games a UTC day.
//    The points are written in the same transaction that settles the game, once per game and player.
// 2. Milestones, once each: qualifying rated games played and analysis results contributed (the worker on the Contribute page).
// These points count toward your rank, like every point earned. Closed fair-play accounts earn none.
export const ACTIVITY = { perGame: 20, perDay: 5, minPlies: 20, minSecondsEach: 20 } as const;

/** Whether each side of a game spent at least ACTIVITY.minSecondsEach thinking, by the server's clock (times[ply] in ms). */
export function playedForReal(times: (number | null)[]): boolean {
  const spent = [0, 0];
  times.forEach((t, i) => { spent[i % 2]! += t ?? 0; });
  return spent.every(ms => ms >= ACTIVITY.minSecondsEach * 1000);
}

export interface Milestone { id: string; name: string; points: number; games?: number; results?: number; description: string }
export const MILESTONES: Milestone[] = [
  { id: 'games-1', name: 'First rated game', points: 100, games: 1, description: 'Finish a rated game of at least 20 plies.' },
  { id: 'games-10', name: 'Regular', points: 400, games: 10, description: '10 qualifying rated games.' },
  { id: 'games-50', name: 'Club player', points: 1500, games: 50, description: '50 qualifying rated games.' },
  { id: 'games-200', name: 'Tournament hall', points: 5000, games: 200, description: '200 qualifying rated games.' },
  { id: 'results-100', name: 'Helper', points: 300, results: 100, description: '100 accepted analysis results from your contributing worker.' },
  { id: 'results-1000', name: 'Volunteer', points: 2000, results: 1000, description: '1,000 accepted analysis results.' },
  { id: 'results-10000', name: 'Compute patron', points: 8000, results: 10000, description: '10,000 accepted analysis results.' },
];
export const milestonesReached = (games: number, results: number) =>
  MILESTONES.filter(m => (m.games !== undefined && games >= m.games) || (m.results !== undefined && results >= m.results));

// --- Buying with money ---
//
// Some perks can also be bought with money, as well as with points. Money buys the item itself, never points: points can be
// staked on rated games, and points bought with money would turn those stakes into betting with money. Perks that change how a
// rated game is played (premoves) are not sold, and nothing that is earned (titles from rating, ranks, milestones) is sold.
// Prices are in the smallest unit of PAID_CURRENCY (cents); the site owner can replace this list with the PAID_PRICES secret.
export const PAID_CURRENCY = 'usd';
export const PAID_DEFAULT_PRICES: Record<string, number> = {
  'feature-deep-review': 499, 'feature-mistake-trainer': 399, 'feature-coach': 599, 'feature-accuracy': 399, 'feature-openings': 299,
  'feature-history': 199, 'feature-designer': 199, 'feature-gm-bot': 299, 'badge-supporter': 299, 'badge-royal': 799,
};
/** Items that may never be sold for money, whatever PAID_PRICES says. */
export const NEVER_PAID = new Set(['feature-premove']);
