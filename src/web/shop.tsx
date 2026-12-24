// The shop: browse by kind, search and filter, and try any mix of looks on a live board before buying. Buying and wearing go
// through the server, which decides what the key owns; this page only shows it.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { characterOf } from '../shared/characters.ts';
import { pieceSetOf } from '../shared/piece-sets.ts';
import { DEFAULT_EQUIPPED, itemById, NEVER_PAID, priceAt, SHOP, unlockText, type Equipped, type ItemKind, type ShopItem } from '../shared/rewards.ts';
import { boardClass, finishOf, rewardKey } from './cosmetics.ts';
import { api, Board, pieceContent } from './lib.tsx';
import { Board3DView } from './play/board3d.tsx';
import type { Me } from './rewards.tsx';

/** Whether this site takes money for items (the owner turned Stripe on), and the prices in the smallest unit of the currency. */
export interface PayConfig { enabled: boolean; currency: string; prices: Record<string, number> }
/** A price in the currency's smallest unit (cents; yen have none), as Stripe charges it. */
const money = (units: number, currency: string) => {
  const f = new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase() });
  return f.format(units / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
};
const num = (n: number) => n.toLocaleString('en');
/** Calls a rewards endpoint with this browser's key. */
export const rewards = <T,>(path: string, body: object = {}) =>
  api<T>(`/rewards/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${rewardKey()}` } });

/** A middlegame that shows every kind of piece, for the try-on board. */
const PREVIEW = 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7';
const EMPTY = '8/8/8/8/8/8/8/8 w - - 0 1';

const KINDS: { id: ItemKind; title: string; note: string }[] = [
  { id: 'board', title: 'Boards', note: 'Character boards carry a figure inlaid across all 64 squares, kept light enough on one colour and dark enough on the other that the squares and pieces stay easy to read.' },
  { id: 'pieces', title: 'Piece sets', note: 'Drawn sets by other artists, and the site’s own glyphs.' },
  { id: 'finish', title: 'Piece finishes', note: 'A finish recolours whichever piece set you use, strongest on drawn sets. Wear one on both sides, or a different one for White and for Black: in online games your opponent sees the style of the side you play.' },
  { id: 'mod', title: 'Board mods', note: 'Frames, coordinates, shadows and the 3D table.' },
  { id: 'title', title: 'Titles', note: 'Worn next to your name in online games and on the rating list. One at a time. Some are earned by your rating or your contributions, never sold.' },
  { id: 'feature', title: 'Features', note: 'Things the site does for you once you own them.' },
  { id: 'badge', title: 'Badges', note: 'Shown with your proposals.' },
];
const KIND_ONE: Record<ItemKind, string> = { board: 'Board', pieces: 'Pieces', finish: 'Finish', mod: 'Mod', title: 'Title', feature: 'Feature', badge: 'Badge' };
const KIND_TITLE = Object.fromEntries(KINDS.map(k => [k.id, k.title])) as Record<ItemKind, string>;

/** Whole looks put together by the site. Each is only a list of items: nothing here is sold that is not in the shop. */
const LOOKS: { name: string; note: string; board: string; pieces: string; finish?: string; mods?: string[] }[] = [
  { name: 'Dragon’s hoard', note: 'Red marble, cast metal, a gilded frame.', board: 'board-char-dragon', pieces: 'pieces-set-cburnett', finish: 'mod-finish-cast', mods: ['mod-frame'] },
  { name: 'Way of the sword', note: 'Vermilion lacquer over paper and ebony.', board: 'board-char-samurai', pieces: 'pieces-set-merida', finish: 'mod-finish-carved' },
  { name: 'Deep water', note: 'A kraken, porcelain and cobalt.', board: 'board-char-kraken', pieces: 'pieces-set-chessnut', finish: 'mod-finish-porcelain' },
  { name: 'Winter court', note: 'Ice, slate and frosted glass.', board: 'board-char-wyvern', pieces: 'pieces-set-celtic', finish: 'mod-finish-frosted' },
  { name: 'Night flight', note: 'A raven on obsidian, with amethyst pieces.', board: 'board-char-raven', pieces: 'pieces-set-cburnett', finish: 'mod-finish-amethyst' },
  { name: 'Club night', note: 'Hardwood and plain, clear pieces.', board: 'board-lux-walnut', pieces: 'pieces-set-cburnett', mods: ['mod-coordinates', 'mod-shadows'] },
];

const FEATURE_ICON: Record<string, string> = { 'feature-designer': '🎨', 'feature-history': '📈', 'feature-gm-bot': '♚', 'feature-premove': '⏩', 'feature-openings': '📖', 'feature-accuracy': '🎯', 'feature-deep-review': '🔬', 'feature-mistake-trainer': '🧩' };
const FEATURE_WHERE: Record<string, string> = { 'feature-designer': 'Yours: pick colours under “Rating and perks”.', 'feature-history': 'Yours: see it under “Rating and perks”.',
  'feature-gm-bot': 'Yours: choose “Grandmaster” as the computer’s level on the Play page.', 'feature-premove': 'Yours: in an online game, move while your opponent thinks.',
  'feature-openings': 'Yours: see it under “Rating and perks”.', 'feature-accuracy': 'Yours: see it under “Rating and perks”.',
  'feature-deep-review': 'Yours: tick “Deep review” when you review a game.', 'feature-mistake-trainer': 'Yours: see it under “Rating and perks”.',
  'feature-coach': 'Yours: it appears in games against the computer on the Play page.' };

export type Side = 'both' | 'white' | 'black';
const SIDE_NAME: Record<Side, string> = { both: 'both sides', white: 'White', black: 'Black' };
/** The looks with `id` worn on one side (or both), the other side kept; stored as one finish when both sides match. */
function wearFinish(e: Equipped, side: Side, id: string | null): Equipped {
  const w = side === 'black' ? finishOf(e, 'white') : id, b = side === 'white' ? finishOf(e, 'black') : id;
  return w === b ? { ...e, finish: w, finishWhite: null, finishBlack: null } : { ...e, finish: null, finishWhite: w, finishBlack: b };
}
const wears = (e: Equipped, id: string) => e.board === id || e.pieces === id || finishOf(e, 'white') === id || finishOf(e, 'black') === id || e.title === id || e.mods.includes(id);
/** Every item a set of looks is made of. */
const partsOf = (e: Equipped) => [...new Set([e.board, e.pieces, finishOf(e, 'white'), finishOf(e, 'black'), ...e.mods, e.title].filter((x): x is string => !!x))];
/** `e` with an item put on (or, for mods, finishes and titles, taken off if it is already worn). */
function toggled(e: Equipped, item: ShopItem, side: Side): Equipped {
  const on = wears(e, item.id);
  if (item.kind === 'board') return { ...e, board: item.id, colors: null };
  if (item.kind === 'pieces') return { ...e, pieces: item.id };
  if (item.kind === 'title') return { ...e, title: on ? null : item.id };
  if (item.kind === 'mod') return { ...e, mods: on ? e.mods.filter(m => m !== item.id) : [...e.mods, item.id] };
  if (item.kind !== 'finish') return e;
  const w = finishOf(e, 'white') === item.id, b = finishOf(e, 'black') === item.id;
  return wearFinish(e, side, (side === 'white' ? w : side === 'black' ? b : w && b) ? null : item.id);
}

/** Two rows of pieces on a plain board: the closest view of a piece set or finish. */
function Swatch({ looks }: { looks: Equipped }) {
  return <div className={`board swatch ${boardClass({ ...looks, board: 'board-walnut', mods: [], colors: null })}`} aria-hidden="true">
    {[...'KQNPkqnp'].map((p, i) => <span key={p} className={`${(i + Math.floor(i / 4)) % 2 ? 'dark' : 'light'} ${i < 4 ? 'white' : 'black'}`}>{pieceContent(p, looks)}</span>)}
  </div>;
}

function Preview({ item, looks }: { item: ShopItem; looks: Equipped }) {
  if (item.kind === 'title') return <span className="title-preview"><span><span className="player-title">{item.name}</span> Your name</span></span>;
  if (item.kind === 'feature') return <span className="feature-icon" aria-hidden="true">{item.id === 'feature-coach' ? <span className="coach-mark big">?</span> : FEATURE_ICON[item.id] ?? '★'}</span>;
  if (item.kind === 'badge') return <span className="title-preview"><span className={`badge${item.id === 'badge-royal' ? ' royal' : ''}`}>{item.name}</span></span>;
  if (item.id.startsWith('mod-3dset-')) return <span className="feature-icon three" aria-hidden="true">3D</span>;
  if (item.kind === 'pieces') return <Swatch looks={{ ...DEFAULT_EQUIPPED, pieces: item.id }} />;
  if (item.kind === 'finish') return <Swatch looks={{ ...DEFAULT_EQUIPPED, pieces: 'pieces-set-cburnett', finish: item.id }} />;
  return <Board fen={item.kind === 'board' ? EMPTY : PREVIEW} looks={item.kind === 'board' ? { ...DEFAULT_EQUIPPED, board: item.id } : { ...DEFAULT_EQUIPPED, board: looks.board, pieces: looks.pieces, mods: [item.id] }} />;
}

/** The name a card is announced by: "Midnight board", "Ruby finish". */
const labelOf = (item: ShopItem) => item.name + (item.kind === 'board' || item.kind === 'pieces' ? ` ${item.kind}` : item.kind === 'finish' && !/finish$/i.test(item.name) ? ' finish' : '');
const wearable = (item: ShopItem) => item.kind !== 'feature' && item.kind !== 'badge';

interface CardProps { item: ShopItem; me: Me; guest: boolean; onDone: (m: Me) => void; side: Side; pay: PayConfig | null; trying: Equipped; onTry: (item: ShopItem) => void }
function Card({ item, me, guest, onDone, side, pay, trying, onTry }: CardProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const owned = me.owned.includes(item.id), price = priceAt(item, me.lifetime), e = me.equipped, on = wears(e, item.id);
  const onWhite = finishOf(e, 'white') === item.id, onBlack = finishOf(e, 'black') === item.id;
  const wornHere = side === 'white' ? onWhite : side === 'black' ? onBlack : onWhite && onBlack;
  async function act(fn: () => Promise<Me>) { setBusy(true); setError(''); try { onDone(await fn()); } catch (x) { setError((x as Error).message); } finally { setBusy(false); } }
  /** Money: the server starts a Stripe Checkout and the browser goes there; the item arrives only once Stripe confirms payment. */
  async function checkout() {
    setBusy(true); setError('');
    try { location.assign((await api<{ url: string }>('/pay/checkout', { method: 'POST', body: JSON.stringify({ itemId: item.id }), headers: { authorization: `Bearer ${rewardKey()}` } })).url); }
    catch (x) { setError((x as Error).message); setBusy(false); }
  }
  const wear = () => act(() => rewards<Me>('equip', toggled(e, item, side)));
  const tried = wearable(item) && wears(trying, item.id);
  const state = !owned ? '' : on ? (item.kind === 'finish' ? `on ${onWhite && onBlack ? 'both sides' : onWhite ? 'White' : 'Black'}` : 'in use') : 'owned';
  const preview = <Preview item={item} looks={e} />;
  return (
    <article aria-label={labelOf(item)} className={`card${item.unlock ? ' earned' : ''}${item.unlock && !owned ? ' lock' : ''}${tried ? ' tried' : ''}`}>
      {wearable(item) ? <button type="button" className="card-preview" aria-label={`Try ${labelOf(item)}`} aria-pressed={tried} onClick={() => onTry(item)}>{preview}</button> : <div className="card-preview">{preview}</div>}
      <div className="card-head"><h4>{item.name}</h4>{state && <small className={on ? 'state on' : 'state'}>{state}</small>}</div>
      <p className="muted" title={item.description}>{item.description}</p>
      <div className="actions">
        {!owned && item.unlock ? <p className="locked">🔒 {unlockText(item.unlock)}</p>
          : !owned && guest ? <a className="button" href="#/rewards/key">{num(price)} points</a>
          : !owned ? <><button className="buy" disabled={busy || me.balance < price} title={me.balance < price ? `${num(price - me.balance)} more points needed` : undefined} onClick={() => act(() => rewards<Me>('buy', { itemId: item.id }))}>
            Buy for {price}{price < item.price && <> <s>{item.price}</s></>}</button>
            {pay?.enabled && pay.prices[item.id] !== undefined && !NEVER_PAID.has(item.id) && <button disabled={busy} onClick={checkout}>Pay {money(pay.prices[item.id]!, pay.currency)}</button>}</>
          : guest || item.kind === 'badge' ? null
          : item.kind === 'feature' ? <p className="muted">{FEATURE_WHERE[item.id] ?? 'Yours.'}</p>
          : item.kind === 'title' ? <button disabled={busy} onClick={wear}>{on ? 'Take off' : 'Wear'}</button>
          : item.kind === 'finish' ? <button disabled={busy} onClick={wear}>{wornHere ? `Take off ${SIDE_NAME[side]}` : `Wear on ${SIDE_NAME[side]}`}</button>
          : item.kind === 'mod' ? <button disabled={busy} onClick={wear}>{on ? 'Turn off' : 'Turn on'}</button>
          : <button disabled={busy || on} onClick={wear}>{on ? 'In use' : 'Use'}</button>}
      </div>
      {error && <p className="notice bad" role="alert">{error}</p>}
    </article>
  );
}

/** The live board beside the shop: the looks being tried, what each part costs, and one button to buy the missing ones and wear it all. */
function TryOn({ me, guest, trying, reset, onDone }: { me: Me; guest: boolean; trying: Equipped | null; reset: () => void; onDone: (m: Me) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [three, setThree] = useState(false);
  const looks = trying ?? me.equipped;
  useEffect(() => setError(''), [trying]);
  const parts = partsOf(looks).map(id => itemById(id)!).filter(Boolean);
  const missing = parts.filter(i => !me.owned.includes(i.id)), locked = missing.filter(i => i.unlock), buyable = missing.filter(i => !i.unlock);
  const total = buyable.reduce((n, i) => n + priceAt(i, me.lifetime), 0);
  async function wearAll() {
    setBusy(true); setError('');
    try {
      for (const i of buyable) await rewards<Me>('buy', { itemId: i.id });
      onDone(await rewards<Me>('equip', { ...looks, title: looks.title ?? null, colors: looks.colors ?? null }));
      reset();
    } catch (x) { setError((x as Error).message); rewards<Me>('me').then(onDone, () => {}); } finally { setBusy(false); }
  }
  return (
    <aside className={`tryon${trying ? ' active' : ''}`} aria-label="Try-on board">
      <div className="tryon-head"><h3>{trying ? 'Trying on' : guest ? 'The free look' : 'What you wear'}</h3>
        <button type="button" className="ghost" aria-pressed={three} onClick={() => setThree(!three)}>{three ? 'Flat view' : '3D view'}</button></div>
      <div className="tryon-board">{three
        ? <Board3DView fen={PREVIEW} orientation="white" legal={[]} looks={looks} label="Try-on board" />
        : <Board fen={PREVIEW} looks={looks} />}</div>
      <ul className="tryon-parts">
        {parts.map(i => <li key={i.id}><span><small>{KIND_ONE[i.kind]}</small> {i.name}</span>
          <span className={me.owned.includes(i.id) ? 'have' : 'cost'}>{me.owned.includes(i.id) ? '✓' : i.unlock ? '🔒' : num(priceAt(i, me.lifetime))}</span></li>)}
      </ul>
      {trying && <div className="actions">
        {guest ? <a className="button primary" href="#/rewards/key">Get a key to use this</a>
          : locked.length ? <p className="locked">{locked.map(i => i.name).join(', ')} {locked.length === 1 ? 'is' : 'are'} earned, not sold.</p>
          : <button className="primary" disabled={busy || me.balance < total} onClick={wearAll}>{buyable.length ? `Buy ${buyable.length === 1 ? 'it' : `all ${buyable.length}`} for ${num(total)} and wear` : 'Wear this'}</button>}
        <button type="button" disabled={busy} onClick={reset}>Reset</button>
      </div>}
      {trying && !guest && !locked.length && me.balance < total && <p className="muted">You have {num(me.balance)} points: {num(total - me.balance)} more needed. <a href="#/rewards/earn">Ways to earn</a></p>}
      {error && <p className="notice bad" role="alert">{error}</p>}
    </aside>
  );
}

type View = 'featured' | ItemKind;
type Show = 'all' | 'afford' | 'new' | 'owned' | 'earned';
type Sort = 'default' | 'low' | 'high' | 'name';
interface Filters { view: View; cat: string; q: string; show: Show; sort: Sort }
const NO_FILTERS: Filters = { view: 'featured', cat: '', q: '', show: 'all', sort: 'default' };
const saved = (): Filters => { try { return { ...NO_FILTERS, ...JSON.parse(sessionStorage.getItem('ucrn-shop') ?? '{}') }; } catch { return NO_FILTERS; } };

/** The items a set of filters leaves, in order. Searching looks through every kind. */
export function filterItems(f: Pick<Filters, 'cat' | 'q' | 'show' | 'sort'> & { view: View | 'any' }, me: Pick<Me, 'owned' | 'balance' | 'lifetime'>): ShopItem[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = SHOP.filter(i => (words.length > 0 || f.view === 'any' || i.kind === f.view) && (words.length > 0 || !f.cat || i.category === f.cat)
    && words.every(w => `${i.name} ${i.category} ${KIND_TITLE[i.kind]} ${i.description}`.toLowerCase().includes(w))
    && (f.show === 'all' || (f.show === 'owned' ? me.owned.includes(i.id) : f.show === 'earned' ? !!i.unlock : !me.owned.includes(i.id) && !i.unlock && (f.show === 'new' || priceAt(i, me.lifetime) <= me.balance))));
  if (f.sort === 'name') return out.sort((a, b) => a.name.localeCompare(b.name));
  if (f.sort === 'low' || f.sort === 'high') return out.sort((a, b) => (f.sort === 'low' ? 1 : -1) * (a.price - b.price));
  // As listed, with the character boards first among the boards.
  return out.sort((a, b) => Number(!!characterOf(b.id)) - Number(!!characterOf(a.id)));
}

export function Shop({ me, guest, onDone, pay, mine = false }: { me: Me; guest: boolean; onDone: (m: Me) => void; pay: PayConfig | null; mine?: boolean }) {
  const [f, setF] = useState<Filters>(() => mine ? { ...NO_FILTERS, show: 'owned', view: 'board' } : saved());
  const set = (p: Partial<Filters>) => setF(old => { const next = { ...old, ...p }; if (!mine) sessionStorage.setItem('ucrn-shop', JSON.stringify(next)); return next; });
  const [trying, setTrying] = useState<Equipped | null>(null);
  const [side, setSide] = useState<Side>('both');
  const looks = trying ?? me.equipped;
  const onTry = (item: ShopItem) => {
    let next = toggled(looks, item, side);
    // A finish shows best on a drawn set, so trying one on glyphs brings a drawn set with it.
    if (item.kind === 'finish' && !pieceSetOf(next.pieces) && wears(next, item.id)) next = { ...next, pieces: 'pieces-set-cburnett' };
    setTrying(JSON.stringify(next) === JSON.stringify(me.equipped) ? null : next);
  };
  const cardProps = { me, guest, onDone, side, pay, trying: looks, onTry };
  const cards = (items: ShopItem[]) => <div className="shop">{items.map(i => <Card key={i.id} item={i} {...cardProps} />)}</div>;
  const searching = f.q.trim() !== '', kind = f.view === 'featured' ? null : f.view;
  const items = useMemo(() => filterItems(f, me), [f, me]);
  const cats = kind && !searching ? [...new Set(SHOP.filter(i => i.kind === kind && (!mine || me.owned.includes(i.id))).map(i => i.category!))] : [];
  const nameOf = (id: string | null) => (id ? itemById(id)?.name ?? id : 'none');
  const count = (k: ItemKind) => SHOP.filter(i => i.kind === k && (!mine || me.owned.includes(i.id))).length;

  const featured = (): ReactNode => {
    const soon = SHOP.filter(i => i.unlock && !me.owned.includes(i.id) && (i.unlock.rank || i.unlock.peakRating)).slice(0, 3);
    return <>
      <div className="shop-section"><h3>Character boards</h3>
        <p className="muted">A figure inlaid across the whole board, in the board’s own wood, stone or leather.</p>
        {cards(SHOP.filter(i => characterOf(i.id) && !i.unlock).slice(0, 6))}
        <button type="button" onClick={() => set({ view: 'board', cat: 'Characters' })}>See all {SHOP.filter(i => i.category === 'Characters').length} character boards</button></div>
      <div className="shop-section"><h3>Complete looks</h3>
        <p className="muted">Try a whole look at once. Buying one buys only the parts you do not own yet.</p>
        <div className="looks">{LOOKS.map(l => {
          const e: Equipped = { ...DEFAULT_EQUIPPED, board: l.board, pieces: l.pieces, finish: l.finish ?? null, mods: l.mods ?? [], title: me.equipped.title ?? null };
          const cost = partsOf(e).map(id => itemById(id)!).filter(i => i && !me.owned.includes(i.id)).reduce((n, i) => n + priceAt(i, me.lifetime), 0);
          return <button type="button" key={l.name} className="look" aria-pressed={!!trying && partsOf(trying).join() === partsOf(e).join()} onClick={() => setTrying(e)}>
            <Board fen={PREVIEW} looks={{ ...e, mods: e.mods.filter(m => m !== 'mod-frame') }} /><b>{l.name}</b><small>{l.note}</small><small className="cost">{cost ? `${num(cost)} points` : 'You own all of it'}</small></button>;
        })}</div></div>
      <div className="shop-section"><h3>Features</h3>{cards(SHOP.filter(i => i.kind === 'feature').slice(-3))}
        <button type="button" onClick={() => set({ view: 'feature', cat: '' })}>See all features</button></div>
      {soon.length > 0 && <div className="shop-section"><h3>Earned, never sold</h3>{cards(soon)}
        <button type="button" onClick={() => set({ view: 'board', cat: '', show: 'earned' })}>See what else can be earned</button></div>}
    </>;
  };

  return (
    <section aria-label={mine ? 'Your items' : 'Shop'} className="shop-page">
      <div className="shop-tools">
        <div className="kinds" role="group" aria-label="Kinds of item">
          {!mine && <button type="button" aria-pressed={!searching && f.view === 'featured'} onClick={() => set({ ...NO_FILTERS, sort: f.sort })}>Featured</button>}
          {KINDS.filter(k => count(k.id) > 0).map(k => <button type="button" key={k.id} aria-pressed={!searching && f.view === k.id} onClick={() => set({ view: k.id, cat: '', q: '' })}>{k.title} <small>{count(k.id)}</small></button>)}
        </div>
        {!mine && <div className="shop-filters">
          <input type="search" aria-label="Search the shop" placeholder="Search: dragon, marble, coach…" value={f.q} onChange={e => set({ q: e.target.value })} />
          <select aria-label="Show" value={f.show} onChange={e => set({ show: e.target.value as Show, ...(f.view === 'featured' ? { view: 'board' as const } : {}) })}>
            <option value="all">Everything</option><option value="afford">I can afford</option><option value="new">Not owned yet</option><option value="owned">Owned</option><option value="earned">Earned, never sold</option></select>
          <select aria-label="Sort by" value={f.sort} onChange={e => set({ sort: e.target.value as Sort, ...(f.view === 'featured' ? { view: 'board' as const } : {}) })}>
            <option value="default">Our order</option><option value="low">Price: low to high</option><option value="high">Price: high to low</option><option value="name">Name</option></select>
        </div>}
      </div>
      <div className="shop-layout">
        <div className="shop-main">
          {searching || kind ? <div className="shop-section">
            <h3>{searching ? `Results for “${f.q.trim()}”` : KIND_TITLE[kind!]} <small className="muted">{items.length}</small></h3>
            {kind && !searching && <p className="muted">{KINDS.find(k => k.id === kind)!.note}</p>}
            {cats.length > 1 && <div className="chips" role="group" aria-label={`${KIND_TITLE[kind!]} categories`}>
              <button type="button" aria-pressed={!f.cat} onClick={() => set({ cat: '' })}>All</button>
              {cats.map(c => <button type="button" key={c} aria-pressed={f.cat === c} onClick={() => set({ cat: c })}>{c} <small>{SHOP.filter(i => i.kind === kind && i.category === c && (!mine || me.owned.includes(i.id))).length}</small></button>)}
            </div>}
            {kind === 'finish' && !searching && <>
              <p>Your White pieces: <b>{nameOf(finishOf(me.equipped, 'white'))}</b> · your Black pieces: <b>{nameOf(finishOf(me.equipped, 'black'))}</b></p>
              <div className="chips" role="group" aria-label="Which pieces">
                {(['both', 'white', 'black'] as const).map(s => <button type="button" key={s} aria-pressed={side === s} onClick={() => setSide(s)}>{s === 'both' ? 'Both sides' : s === 'white' ? 'White pieces' : 'Black pieces'}</button>)}
              </div></>}
            {items.length ? cards(items) : <p className="empty">Nothing matches. <button type="button" className="link" onClick={() => set({ q: '', show: mine ? 'owned' : 'all', cat: '' })}>Clear the filters</button></p>}
          </div> : featured()}
        </div>
        <TryOn me={me} guest={guest} trying={trying} reset={() => setTrying(null)} onDone={onDone} />
      </div>
    </section>
  );
}
