import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_EQUIPPED, EARNED_BADGES, priceAt, RANKS, SHOP, unlockText, type Equipped, type ShopItem } from '../shared/rewards.ts';
import { pieceSetOf } from '../shared/piece-sets.ts';
import { MistakeTrainer } from './review.tsx';
import { createKey, finishOf, forgetKey, rewardKey, setEquipped, useCosmetics, useKey } from './cosmetics.ts';
import { api, Board, Field, when } from './lib.tsx';

interface Me {
  balance: number; earnedFromResults: number; earnedFromChanges: number; fromRatedGames: number; owned: string[]; equipped: Equipped; badges: string[];
  lifetime: number; rank: { id: string; name: string; discount: number }; next: { id: string; name: string; at: number } | null;
  proposals: { id: string; title: string; status: string; updatedAt: number }[];
  rating: { value: number; games: number; peak: number; provisional: boolean };
  fairPlay?: 'ok' | 'closed';
}
interface History { items: { gameId: string; variant: string; color: string; opponent: string | null; opponentRating: number; score: number; before: number; after: number; points: number; at: number }[] }
interface Catalog { earning: { perResult: number; perDayCap: number; patchPassed: number; upstreamAccepted: number } }

/** A position that shows every kind of piece, for previews. */
const PREVIEW = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
const KIND_TITLE: Record<ShopItem['kind'], string> = { feature: 'Features', title: 'Titles', board: 'Boards', pieces: 'Piece sets', finish: 'Piece finishes', mod: 'Board mods', badge: 'Badges' };
const KIND_NOTE: Partial<Record<ShopItem['kind'], string>> = {
  feature: 'Things the site does for you once you own them.',
  title: 'Worn next to your name in online games and on the rating list. One at a time. Some are earned by your rating or your contributions, never sold.',
  finish: 'A finish recolours whichever piece set you use, strongest on drawn sets. Wear one on both sides, or a different one for White and for Black: in online games your opponent sees the style of the side you play. Cheaper finishes change the colour; dearer ones add a material: mirror polish, cut-gem facets, pearl, glass, glaze, or carved wood, veined marble and cast metal.',
};
export const BADGE_NAMES: Record<string, string> = { contributor: 'Contributor', 'patch-author': 'Patch author', upstream: 'Upstream contributor', supporter: 'Supporter', royal: '♛ Royal patron' };

/** Calls a rewards endpoint with this browser's key. */
const rewards = <T,>(path: string, body: object = {}) =>
  api<T>(`/rewards/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${rewardKey()}` } });

function KeyCard({ onChange }: { onChange: () => void }) {
  const { key } = useCosmetics();
  const [shown, setShown] = useState(false);
  const [other, setOther] = useState('');
  const [error, setError] = useState('');
  if (!key) return (
    <section aria-label="Reward key" className="panel">
      <h2>Your reward key</h2>
      <p className="muted">Points belong to a reward key: a long random code kept in this browser. There is no account, email or password.
        Anyone holding the key can spend its points, and a lost key cannot be recovered, so copy it somewhere safe.</p>
      <div className="actions"><button className="primary" onClick={() => { createKey(); onChange(); }}>Create a reward key</button></div>
      <form className="form narrow" onSubmit={e => { e.preventDefault(); setError(''); if (useKey(other)) { setOther(''); onChange(); } else setError('That is not a reward key. It starts with ucrn_rk_.'); }}>
        <Field label="Or use a key you already have" wide><input value={other} onChange={e => setOther(e.target.value)} placeholder="ucrn_rk_…" spellCheck={false} /></Field>
        <button>Use this key</button>
      </form>
      {error && <p className="notice bad" role="alert">{error}</p>}
    </section>
  );
  return (
    <section aria-label="Reward key" className="panel">
      <h2>Your reward key</h2>
      <p className="muted">Kept in this browser. Contributing from this browser, and proposals sent from it, earn points for this key. For the desktop
        worker, pass it as <code>--reward-key</code>. Keep it private: whoever has it can spend the points.</p>
      <p className="key">{shown ? key : `${key.slice(0, 12)}${'•'.repeat(24)}`}</p>
      <div className="actions">
        <button onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Show'}</button>
        <button onClick={() => navigator.clipboard?.writeText(key)}>Copy</button>
        <button onClick={() => { if (confirm('Forget this key in this browser? Without a copy of it, its points are lost.')) { forgetKey(); onChange(); } }}>Forget in this browser</button>
      </div>
    </section>
  );
}

type Side = 'both' | 'white' | 'black';
const SIDE_NAME: Record<Side, string> = { both: 'both sides', white: 'White', black: 'Black' };
/** The looks with `id` worn on one side (or both), the other side kept; stored as one finish when both sides match. */
function wearFinish(e: Equipped, side: Side, id: string | null): Equipped {
  const w = side === 'black' ? finishOf(e, 'white') : id, b = side === 'white' ? finishOf(e, 'black') : id;
  return w === b ? { ...e, finish: w, finishWhite: null, finishBlack: null } : { ...e, finish: null, finishWhite: w, finishBlack: b };
}

function Item({ item, me, onDone, side = 'both' }: { item: ShopItem; me: Me; onDone: (m: Me) => void; side?: Side }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const owned = me.owned.includes(item.id), price = priceAt(item, me.lifetime);
  const e = me.equipped;
  const onWhite = finishOf(e, 'white') === item.id, onBlack = finishOf(e, 'black') === item.id;
  const on = e.board === item.id || e.pieces === item.id || onWhite || onBlack || e.title === item.id || e.mods.includes(item.id);
  const wornOn = onWhite && onBlack ? 'both sides' : onWhite ? 'White' : onBlack ? 'Black' : '';
  // A finish is shown on a drawn set, where it shows best, unless a drawn set is already worn.
  const preview: Equipped = item.kind === 'board' ? { ...e, board: item.id } : item.kind === 'pieces' ? { ...e, pieces: item.id }
    : item.kind === 'finish' ? { ...wearFinish(e, side, item.id), pieces: pieceSetOf(e.pieces) ? e.pieces : 'pieces-set-cburnett' }
    : item.kind === 'mod' ? { ...e, mods: [...new Set([...e.mods, item.id])] } : e;
  async function act(fn: () => Promise<Me>) { setBusy(true); setError(''); try { onDone(await fn()); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  const toggle = () => {
    const next: Equipped = item.kind === 'board' ? { ...e, board: item.id } : item.kind === 'pieces' ? { ...e, pieces: item.id }
      : item.kind === 'finish' ? wearFinish(e, side, (side === 'white' ? onWhite : side === 'black' ? onBlack : onWhite && onBlack) ? null : item.id)
      : item.kind === 'title' ? { ...e, title: on ? null : item.id }
      : { ...e, mods: on ? e.mods.filter(m => m !== item.id) : [...e.mods, item.id] };
    return rewards<Me>('equip', next);
  };
  return (
    <article aria-label={item.name + (item.kind === 'board' || item.kind === 'pieces' ? ` ${item.kind}` : item.kind === 'finish' && !/finish$/i.test(item.name) ? ' finish' : '')} className={item.unlock ? `earned${owned ? '' : ' lock'}` : undefined}>
      {item.kind === 'title' ? <p className="title-preview"><span className="player-title">{item.name}</span> Your name</p>
        : item.kind === 'feature' ? <p className="feature-icon" aria-hidden="true">{FEATURE_ICON[item.id] ?? '★'}</p>
        : item.kind !== 'badge' ? <Board fen={PREVIEW} looks={preview} /> : <p><span className="badge">{item.name}</span></p>}
      <h4>{item.name} {owned && <small className="muted">· {on ? (item.kind === 'finish' ? `on ${wornOn}` : 'in use') : 'owned'}</small>}</h4>
      <p className="muted">{item.description}</p>
      <div className="actions">
        {!owned && item.unlock ? <p className="locked">🔒 {unlockText(item.unlock)}</p>
          : !owned ? <button className="primary" disabled={busy || me.balance < price} onClick={() => act(() => rewards<Me>('buy', { itemId: item.id }))}>
            Buy for {price}{price < item.price && <> <s className="muted">{item.price}</s></>}</button>
          : item.kind === 'badge' ? null
          : item.kind === 'feature' ? <p className="muted">{FEATURE_WHERE[item.id] ?? 'Yours.'}</p>
          : item.kind === 'title' ? <button disabled={busy} onClick={() => act(toggle)}>{on ? 'Take off' : 'Wear'}</button>
          : item.kind === 'finish' ? <button disabled={busy} onClick={() => act(toggle)}>{(side === 'white' ? onWhite : side === 'black' ? onBlack : onWhite && onBlack) ? `Take off ${SIDE_NAME[side]}` : `Wear on ${SIDE_NAME[side]}`}</button>
          : item.kind === 'mod' ? <button disabled={busy} onClick={() => act(toggle)}>{on ? 'Turn off' : 'Turn on'}</button>
          : <button disabled={busy || on} onClick={() => act(toggle)}>{on ? 'In use' : 'Use'}</button>}
      </div>
      {error && <p className="notice bad" role="alert">{error}</p>}
    </article>
  );
}

const FEATURE_ICON: Record<string, string> = { 'feature-designer': '🎨', 'feature-history': '📈', 'feature-gm-bot': '♚', 'feature-premove': '⏩', 'feature-openings': '📖', 'feature-accuracy': '🎯', 'feature-deep-review': '🔬', 'feature-mistake-trainer': '🧩', 'feature-coach': '🧑‍🏫' };
const FEATURE_WHERE: Record<string, string> = { 'feature-designer': 'Yours: pick colours under “Your rating and perks”.', 'feature-history': 'Yours: see it under “Your rating and perks”.',
  'feature-gm-bot': 'Yours: choose “Grandmaster” as the computer’s level on the Play page.', 'feature-premove': 'Yours: in an online game, move while your opponent thinks.',
  'feature-openings': 'Yours: see it under “Your rating and perks”.', 'feature-accuracy': 'Yours: see it under “Your rating and perks”.',
  'feature-deep-review': 'Yours: tick “Deep review” when you review a game.', 'feature-mistake-trainer': 'Yours: see it under “Your rating and perks”.',
  'feature-coach': 'Yours: it appears in games against the computer on the Play page.' };

const keyed = <T,>(path: string) => api<T>(path, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${rewardKey()}` } });

interface Openings { games: number; white: { line: string; plies: number; games: number; score: number }[]; black: { line: string; plies: number; games: number; score: number }[] }
/** Opening explorer: your rated openings by colour, as a tree of the first 2, 4 and 6 plies. */
function OpeningExplorer() {
  const [o, setO] = useState<Openings | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { keyed<Openings>('/play/openings').then(setO, x => setError((x as Error).message)); }, []);
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!o) return <p className="muted">Loading your openings…</p>;
  if (!o.games) return <p className="muted">No rated games of ordinary chess yet.</p>;
  const Tree = ({ rows, side }: { rows: Openings['white']; side: string }) => <>
    <h4>As {side}</h4>
    {rows.length ? <table className="openings"><thead><tr><th>Moves</th><th>Games</th><th>Your score</th></tr></thead><tbody>
      {rows.map(r => <tr key={r.line}><td style={{ paddingLeft: `${(r.plies / 2 - 1) * 1.2}rem` }}><code>{r.line}</code></td><td>{r.games}</td>
        <td className={r.games >= 3 && r.score < 40 ? 'down' : r.games >= 3 && r.score > 60 ? 'up' : undefined}>{r.score}%</td></tr>)}
    </tbody></table> : <p className="muted">None yet.</p>}</>;
  return <div className="explorer"><p className="muted">From your last {o.games} rated games. Red: lines where you score under 40% over three games or more.</p>
    <Tree rows={o.white} side="White" /><Tree rows={o.black} side="Black" /></div>;
}

interface Accuracy { waiting: number; items: { gameId: string; color: string; opponent: string | null; result: string; analysed: number; accuracy: number | null; acpl: number | null; inaccuracies: number; mistakes: number; blunders: number; worst: { ply: number; played: string; cpl: number }[]; at: number }[] }
/** Accuracy report: each analysed rated game, with the worst moves. */
function AccuracyReport() {
  const [a, setA] = useState<Accuracy | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { keyed<Accuracy>('/play/accuracy').then(setA, x => setError((x as Error).message)); }, []);
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!a) return <p className="muted">Loading your accuracy…</p>;
  return <div className="accuracy">
    {a.waiting > 0 && <p className="muted">{a.waiting} of your rated games are waiting to be analysed by the site’s engine.</p>}
    {!a.items.length ? <p className="muted">No analysed games yet.</p> :
      <table><thead><tr><th>Game</th><th>Accuracy</th><th>Centipawn loss</th><th>Inaccuracies / mistakes / blunders</th><th>Worst moves</th></tr></thead><tbody>
        {a.items.map(g => <tr key={g.gameId}><td><a href={`#/play/${g.gameId}`}>{g.color} against {g.opponent ?? 'Anonymous'}</a> ({g.result})</td><td>{g.accuracy ?? '–'}%</td><td>{g.acpl ?? '–'}</td>
          <td>{g.inaccuracies} / {g.mistakes} / {g.blunders}</td><td>{g.worst.map(w => `move ${Math.floor(w.ply / 2) + 1} ${w.played} (−${w.cpl})`).join(', ') || '—'}</td></tr>)}
      </tbody></table>}
  </div>;
}

/** Board designer: two colours of your own, over whichever board you use. */
function Designer({ me, onDone }: { me: Me; onDone: (m: Me) => void }) {
  const e = me.equipped;
  const [light, setLight] = useState(e.colors?.light ?? '#f0d9b5'), [dark, setDark] = useState(e.colors?.dark ?? '#b58863');
  const [error, setError] = useState('');
  const save = (colors: Equipped['colors']) => rewards<Me>('equip', { ...e, colors }).then(onDone, x => setError((x as Error).message));
  return (
    <div className="designer">
      <h3>Board designer</h3>
      <div className="designer-row">
        <Board fen={PREVIEW} looks={{ ...e, colors: { light, dark } }} />
        <div>
          <Field label="Light squares"><input type="color" value={light} onChange={x => setLight(x.target.value)} /></Field>
          <Field label="Dark squares"><input type="color" value={dark} onChange={x => setDark(x.target.value)} /></Field>
          <div className="actions"><button className="primary" onClick={() => save({ light, dark })}>Use these colours</button>
            {e.colors && <button onClick={() => save(null)}>Back to the board’s own colours</button>}</div>
          {error && <p className="notice bad" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  );
}

/** Rating history: a line of the rating after each rated game, and the games. */
function RatingHistory() {
  const [h, setH] = useState<History | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<History>('/play/history', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${rewardKey()}` } }).then(setH, x => setError((x as Error).message)); }, []);
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!h) return <p className="muted">Loading your rating history…</p>;
  if (!h.items.length) return <p className="muted">No rated games yet.</p>;
  const pts = [...h.items].reverse(), all = [pts[0]!.before, ...pts.map(p => p.after)];
  const lo = Math.min(...all) - 20, hi = Math.max(...all) + 20, W = 600, H = 160;
  const x = (i: number) => (i / Math.max(1, all.length - 1)) * W, y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  return (
    <div className="rating-history">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Rating from ${all[0]} to ${all[all.length - 1]} over ${pts.length} rated games`}>
        <polyline fill="none" stroke="currentColor" strokeWidth="2" points={all.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
        {all.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="3" />)}
      </svg>
      <table><thead><tr><th>When</th><th>Opponent</th><th>Result</th><th>Rating</th><th>Points</th></tr></thead><tbody>
        {h.items.map(g => <tr key={g.gameId}><td>{when(g.at)}</td><td>{g.opponent ?? 'Anonymous'} ({g.opponentRating})</td>
          <td>{g.score === 1 ? 'Won' : g.score === 0 ? 'Lost' : 'Drew'} with {g.color}</td>
          <td>{g.before} → {g.after} ({g.after >= g.before ? '+' : ''}{g.after - g.before})</td><td>{g.points ? (g.points > 0 ? '+' : '') + g.points : '—'}</td></tr>)}
      </tbody></table>
    </div>
  );
}

/** Your rating in online games, and the perks you own. */
function RatingCard({ me, onDone }: { me: Me; onDone: (m: Me) => void }) {
  const r = me.rating;
  return (
    <section aria-label="Your rating and perks" className="panel">
      <h2>Rating {r.value}{r.provisional && <small className="muted"> (provisional)</small>}</h2>
      <p className="muted">{r.games} rated online game{r.games === 1 ? '' : 's'}, best {r.peak}. Everyone starts at 1500. The rating moves by the Elo rule: more for beating a stronger player, less for beating a weaker one;
        it settles after {20} games. <a href="#/play">Play rated games</a> and see the rating list on the Play page.</p>
      {me.equipped.title && <p>Wearing the title <span className="player-title">{SHOP.find(i => i.id === me.equipped.title)?.name}</span></p>}
      {me.owned.includes('feature-designer') && <Designer me={me} onDone={onDone} />}
      {me.owned.includes('feature-history') && <><h3>Rating history</h3><RatingHistory /></>}
      {me.owned.includes('feature-openings') && <><h3>Opening explorer</h3><OpeningExplorer /></>}
      {me.owned.includes('feature-accuracy') && <><h3>Accuracy report</h3><AccuracyReport /></>}
      {me.owned.includes('feature-mistake-trainer') && <><h3>Mistake trainer</h3><MistakeTrainer /></>}
      {me.fairPlay === 'closed' && <p className="notice bad">This key was closed for fair play: it cannot play rated games, and what it won in rated games went back to its opponents.</p>}
    </section>
  );
}

/** One kind of item, with a row of category buttons to narrow it down. */
function ShopSection({ kind, me, onDone }: { kind: ShopItem['kind']; me: Me; onDone: (m: Me) => void }) {
  const items = SHOP.filter(i => i.kind === kind);
  const cats = [...new Set(items.map(i => i.category ?? ''))].filter(Boolean);
  const [cat, setCat] = useState(() => sessionStorage.getItem(`ucrn-shop-cat:${kind}`) ?? '');
  const pick = (c: string) => { sessionStorage.setItem(`ucrn-shop-cat:${kind}`, c); setCat(c); };
  const shown = items.filter(i => !cat || i.category === cat);
  const [side, setSide] = useState<Side>('both');
  const e = me.equipped, nameOf = (id: string | null) => (id ? SHOP.find(i => i.id === id)?.name ?? id : 'none');
  return (
    <div className="shop-section">
      <h3>{KIND_TITLE[kind]} <small className="muted">{items.length}</small></h3>
      {KIND_NOTE[kind] && <p className="muted">{KIND_NOTE[kind]}</p>}
      {cats.length > 1 && <div className="chips" role="group" aria-label={`${KIND_TITLE[kind]} categories`}>
        <button aria-pressed={!cat} onClick={() => pick('')}>All</button>
        {cats.map(c => <button key={c} aria-pressed={cat === c} onClick={() => pick(c)}>{c} <small>{items.filter(i => i.category === c).length}</small></button>)}
      </div>}
      {kind === 'finish' && <>
        <p>Your White pieces: <b>{nameOf(finishOf(e, 'white'))}</b> · your Black pieces: <b>{nameOf(finishOf(e, 'black'))}</b></p>
        <div className="chips" role="group" aria-label="Which pieces">
          {(['both', 'white', 'black'] as const).map(s => <button key={s} aria-pressed={side === s} onClick={() => setSide(s)}>{s === 'both' ? 'Both sides' : s === 'white' ? 'White pieces' : 'Black pieces'}</button>)}
        </div></>}
      <div className="shop">{shown.map(i => <Item key={i.id} item={i} me={me} onDone={onDone} side={kind === 'finish' ? side : 'both'} />)}</div>
    </div>
  );
}

/** The rank from every point ever earned, the next one, and what each rank gives. */
function RankCard({ me }: { me: Me }) {
  const from = RANKS.find(r => r.id === me.rank.id)!.at, to = me.next?.at ?? me.lifetime;
  return (
    <div className={`rank rank-${me.rank.id}`}>
      <p><span className="rank-name">{me.rank.name}</span> rank · {me.lifetime.toLocaleString('en')} points earned in all
        {me.rank.discount > 0 && <> · {me.rank.discount}% off in the shop</>}</p>
      {me.next ? <>
        <progress max={to - from} value={me.lifetime - from} aria-label={`Progress to ${me.next.name}`} />
        <p className="muted">{(me.next.at - me.lifetime).toLocaleString('en')} more points to {me.next.name}. Spending points never lowers your rank.</p>
      </> : <p className="muted">The highest rank. Spending points never lowers it.</p>}
      <details><summary>What each rank gives</summary>
        <table><thead><tr><th>Rank</th><th>Points earned</th><th>Discount</th><th>Unlocks</th></tr></thead><tbody>
          {RANKS.map(r => <tr key={r.id} className={r.id === me.rank.id ? 'chosen' : undefined}><td>{r.name}</td><td>{r.at.toLocaleString('en')}</td><td>{r.discount}%</td>
            <td>{SHOP.filter(i => i.unlock?.rank === r.id).map(i => i.name).join(', ') || '—'}</td></tr>)}
        </tbody></table>
        <p className="muted">Also earned: {SHOP.filter(i => i.unlock?.badge && !i.unlock.rank).map(i => `${i.name} (${i.unlock!.badge === 'patch-author' ? 'Patch author' : 'Upstream contributor'} badge)`).join(', ')}; and Grandmaster’s hall comes with the Upstream contributor badge too.</p>
      </details>
    </div>
  );
}

export function Rewards() {
  const { key } = useCosmetics();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const load = useCallback(() => {
    setError('');
    if (!rewardKey()) { setMe(null); return; }
    rewards<Me>('me').then(m => { setMe(m); setEquipped(m.equipped); }, e => setError((e as Error).message));
  }, []);
  useEffect(load, [load, key]);
  useEffect(() => { api<Catalog>('/rewards/catalog').then(setCatalog, () => {}); }, []);
  const got = (m: Me) => { setMe(m); setEquipped(m.equipped); };
  const earn = catalog?.earning;
  return (
    <>
      <header className="page"><h1>Rewards</h1></header>
      <p className="lede">Points for helping: computing results, and changes to engines that pass the site’s test or get merged by the engine’s own project.
        Spend them on boards, pieces and mods for this site. Points have no money value and buy nothing else.</p>
      {earn && <ul className="terms">
        <li>{earn.perResult} point for each accepted result from a browser or desktop worker using your key, up to {earn.perDayCap} a day.</li>
        <li>{earn.patchPassed.toLocaleString('en')} points when a change you proposed passes both stages of the site’s test.</li>
        <li>{earn.upstreamAccepted.toLocaleString('en')} points when the engine’s own project merges it, and the Upstream contributor badge.</li>
        <li>Rated online games (Play, Online) change your Elo rating. They can also carry a stake: the pot is twice the stake, and each player puts in their expected share by rating, so the favourite risks more and wins less, the underdog the reverse. The winner takes the pot; a draw splits it. Game points move between players, so they do not count toward your rank.</li>
        <li>Every point you earn counts toward your rank, and spending never lowers it. Higher ranks get up to 25% off in the shop and looks that are never sold.</li>
      </ul>}
      <KeyCard onChange={load} />
      {error && <p className="notice bad" role="alert">{error}</p>}
      {key && me && <>
        <section aria-label="Your points" className="panel">
          <h2>{me.balance} points</h2>
          <p className="muted">{me.earnedFromResults} from results, {me.earnedFromChanges} from changes{me.fromRatedGames ? `, ${me.fromRatedGames > 0 ? '+' : ''}${me.fromRatedGames} from rated games (held stakes included)` : ''}, {me.earnedFromResults + me.earnedFromChanges + me.fromRatedGames - me.balance} spent.</p>
          <RankCard me={me} />
          {me.badges.length > 0 && <p>Badges: {me.badges.map(b => <span key={b} className="badge" title={(EARNED_BADGES as Record<string, string>)[b] ?? ''}>{BADGE_NAMES[b] ?? b}</span>)}</p>}
          {me.proposals.length > 0 && <><h3>Your proposals</h3><ul className="log">{me.proposals.map(p => <li key={p.id}><a href="#/contribute">{p.title}</a> <span className={`status s-${p.status}`}>{p.status}</span> <small className="muted">{when(p.updatedAt)}</small></li>)}</ul></>}
        </section>
        <RatingCard me={me} onDone={got} />
        <section aria-label="Shop" className="panel">
          <h2>Shop</h2>
          {(['feature', 'title', 'board', 'pieces', 'finish', 'mod', 'badge'] as const).map(kind => <ShopSection key={kind} kind={kind} me={me} onDone={got} />)}
          <button onClick={() => rewards<Me>('equip', { ...DEFAULT_EQUIPPED, title: undefined, colors: null }).then(got, e => setError((e as Error).message))}>Back to the classic look</button>
        </section>
      </>}
    </>
  );
}
