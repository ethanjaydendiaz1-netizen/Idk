import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_EQUIPPED, EARNED_BADGES, priceAt, RANKS, SHOP, unlockText, type Equipped, type ShopItem } from '../shared/rewards.ts';
import { pieceSetOf } from '../shared/piece-sets.ts';
import { createKey, forgetKey, rewardKey, setEquipped, useCosmetics, useKey } from './cosmetics.ts';
import { api, Board, Field, when } from './lib.tsx';

interface Me {
  balance: number; earnedFromResults: number; earnedFromChanges: number; fromRatedGames: number; owned: string[]; equipped: Equipped; badges: string[];
  lifetime: number; rank: { id: string; name: string; discount: number }; next: { id: string; name: string; at: number } | null;
  proposals: { id: string; title: string; status: string; updatedAt: number }[];
}
interface Catalog { earning: { perResult: number; perDayCap: number; patchPassed: number; upstreamAccepted: number } }

/** A position that shows every kind of piece, for previews. */
const PREVIEW = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
const KIND_TITLE: Record<ShopItem['kind'], string> = { board: 'Boards', pieces: 'Piece sets', finish: 'Piece finishes', mod: 'Board mods', badge: 'Badges' };
const KIND_NOTE: Partial<Record<ShopItem['kind'], string>> = { finish: 'A finish recolours whichever piece set you use. One at a time; strongest on drawn sets.' };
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

function Item({ item, me, onDone }: { item: ShopItem; me: Me; onDone: (m: Me) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const owned = me.owned.includes(item.id), price = priceAt(item, me.lifetime);
  const e = me.equipped;
  const on = e.board === item.id || e.pieces === item.id || e.finish === item.id || e.mods.includes(item.id);
  // A finish is shown on a drawn set, where it shows best, unless a drawn set is already worn.
  const preview: Equipped = item.kind === 'board' ? { ...e, board: item.id } : item.kind === 'pieces' ? { ...e, pieces: item.id }
    : item.kind === 'finish' ? { ...e, finish: item.id, pieces: pieceSetOf(e.pieces) ? e.pieces : 'pieces-set-cburnett' }
    : item.kind === 'mod' ? { ...e, mods: [...new Set([...e.mods, item.id])] } : e;
  async function act(fn: () => Promise<Me>) { setBusy(true); setError(''); try { onDone(await fn()); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  const toggle = () => {
    const next: Equipped = item.kind === 'board' ? { ...e, board: item.id } : item.kind === 'pieces' ? { ...e, pieces: item.id }
      : item.kind === 'finish' ? { ...e, finish: on ? null : item.id }
      : { ...e, mods: on ? e.mods.filter(m => m !== item.id) : [...e.mods, item.id] };
    return rewards<Me>('equip', next);
  };
  return (
    <article aria-label={item.name + (item.kind === 'board' || item.kind === 'pieces' ? ` ${item.kind}` : item.kind === 'finish' && !/finish$/i.test(item.name) ? ' finish' : '')} className={item.unlock ? `earned${owned ? '' : ' lock'}` : undefined}>
      {item.kind !== 'badge' ? <Board fen={PREVIEW} looks={preview} /> : <p><span className="badge">{item.name}</span></p>}
      <h4>{item.name} {owned && <small className="muted">· {on ? 'in use' : 'owned'}</small>}</h4>
      <p className="muted">{item.description}</p>
      <div className="actions">
        {!owned && item.unlock ? <p className="locked">🔒 {unlockText(item.unlock)}</p>
          : !owned ? <button className="primary" disabled={busy || me.balance < price} onClick={() => act(() => rewards<Me>('buy', { itemId: item.id }))}>
            Buy for {price}{price < item.price && <> <s className="muted">{item.price}</s></>}</button>
          : item.kind === 'badge' ? null
          : item.kind === 'mod' || item.kind === 'finish' ? <button disabled={busy} onClick={() => act(toggle)}>{on ? 'Turn off' : 'Turn on'}</button>
          : <button disabled={busy || on} onClick={() => act(toggle)}>{on ? 'In use' : 'Use'}</button>}
      </div>
      {error && <p className="notice bad" role="alert">{error}</p>}
    </article>
  );
}

/** One kind of item, with a row of category buttons to narrow it down. */
function ShopSection({ kind, me, onDone }: { kind: ShopItem['kind']; me: Me; onDone: (m: Me) => void }) {
  const items = SHOP.filter(i => i.kind === kind);
  const cats = [...new Set(items.map(i => i.category ?? ''))].filter(Boolean);
  const [cat, setCat] = useState(() => sessionStorage.getItem(`ucrn-shop-cat:${kind}`) ?? '');
  const pick = (c: string) => { sessionStorage.setItem(`ucrn-shop-cat:${kind}`, c); setCat(c); };
  const shown = items.filter(i => !cat || i.category === cat);
  return (
    <div className="shop-section">
      <h3>{KIND_TITLE[kind]} <small className="muted">{items.length}</small></h3>
      {KIND_NOTE[kind] && <p className="muted">{KIND_NOTE[kind]}</p>}
      {cats.length > 1 && <div className="chips" role="group" aria-label={`${KIND_TITLE[kind]} categories`}>
        <button aria-pressed={!cat} onClick={() => pick('')}>All</button>
        {cats.map(c => <button key={c} aria-pressed={cat === c} onClick={() => pick(c)}>{c} <small>{items.filter(i => i.category === c).length}</small></button>)}
      </div>}
      <div className="shop">{shown.map(i => <Item key={i.id} item={i} me={me} onDone={onDone} />)}</div>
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
        <li>Rated online games (Play, Online): each player stakes 10 to 100 points, and the winner takes both stakes. Game points move between players, so they do not count toward your rank.</li>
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
        <section aria-label="Shop" className="panel">
          <h2>Shop</h2>
          {(['board', 'pieces', 'finish', 'mod', 'badge'] as const).map(kind => <ShopSection key={kind} kind={kind} me={me} onDone={got} />)}
          <button onClick={() => rewards<Me>('equip', DEFAULT_EQUIPPED).then(got, e => setError((e as Error).message))}>Back to the classic look</button>
        </section>
      </>}
    </>
  );
}
