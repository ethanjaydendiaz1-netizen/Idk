import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_EQUIPPED, EARNED_BADGES, MILESTONES, RANKS, SHOP, type Equipped } from '../shared/rewards.ts';
import { ESTABLISHED, POOL_NAMES, type Pool, type PoolRating } from '../shared/rating.ts';
import { MistakeTrainer } from './review.tsx';
import { createKey, forgetKey, rewardKey, setEquipped, useCosmetics, useKey } from './cosmetics.ts';
import { api, Board, Field, when } from './lib.tsx';
import { keepMe } from './me.ts';
import { rewards, Shop, type PayConfig } from './shop.tsx';

export interface Me {
  balance: number; earnedFromResults: number; earnedFromChanges: number; fromRatedGames: number; owned: string[]; equipped: Equipped; badges: string[];
  lifetime: number; rank: { id: string; name: string; discount: number }; next: { id: string; name: string; at: number } | null;
  proposals: { id: string; title: string; status: string; updatedAt: number }[];
  rating: { value: number; games: number; peak: number; provisional: boolean; deviation: number; pool: Pool; pools: (PoolRating & { provisional: boolean })[] };
  fairPlay?: 'ok' | 'closed';
  earnedFromPlaying: number;
  activity: { qualifyingGames: number; today: number; perDay: number; results: number; milestones: string[] };
}
interface History { items: { gameId: string; variant: string; pool: Pool | null; color: string; opponent: string | null; opponentRating: number; score: number; before: number; after: number; points: number; at: number }[] }
interface Catalog { earning: { perResult: number; perDayCap: number; patchPassed: number; upstreamAccepted: number; perRatedGame: number; ratedGamesPerDay: number; minPlies: number; minSecondsEach: number } }

/** A position that shows every kind of piece, for the board designer. */
const PREVIEW = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
export const BADGE_NAMES: Record<string, string> = { contributor: 'Contributor', 'patch-author': 'Patch author', upstream: 'Upstream contributor', supporter: 'Supporter', royal: '♛ Royal patron' };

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
  const [pool, setPool] = useState<Pool | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<History>('/play/history', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${rewardKey()}` } }).then(setH, x => setError((x as Error).message)); }, []);
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!h) return <p className="muted">Loading your rating history…</p>;
  if (!h.items.length) return <p className="muted">No rated games yet.</p>;
  const pools = [...new Set(h.items.map(i => i.pool ?? 'chess'))], shown = pool && pools.includes(pool) ? pool : pools[0]!, items = h.items.filter(i => (i.pool ?? 'chess') === shown);
  const pts = [...items].reverse(), all = [pts[0]!.before, ...pts.map(p => p.after)];
  const lo = Math.min(...all) - 20, hi = Math.max(...all) + 20, W = 600, H = 160;
  const x = (i: number) => (i / Math.max(1, all.length - 1)) * W, y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  return (
    <div className="rating-history">
      {pools.length > 1 && <div className="chips" role="group" aria-label="Rating pool">{pools.map(p => <button key={p} type="button" aria-pressed={p === shown} onClick={() => setPool(p)}>{POOL_NAMES[p]}</button>)}</div>}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Rating from ${all[0]} to ${all[all.length - 1]} over ${pts.length} rated games`}>
        <polyline fill="none" stroke="currentColor" strokeWidth="2" points={all.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
        {all.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="3" />)}
      </svg>
      <table><thead><tr><th>When</th><th>Opponent</th><th>Result</th><th>Rating</th><th>Points</th></tr></thead><tbody>
        {items.map(g => <tr key={g.gameId}><td>{when(g.at)}</td><td>{g.opponent ?? 'Anonymous'} ({g.opponentRating})</td>
          <td>{g.score === 1 ? 'Won' : g.score === 0 ? 'Lost' : 'Drew'} with {g.color}</td>
          <td>{g.before} → {g.after} ({g.after >= g.before ? '+' : ''}{g.after - g.before})</td><td>{g.points ? (g.points > 0 ? '+' : '') + g.points : '—'}</td></tr>)}
      </tbody></table>
    </div>
  );
}

/** Where a rating probably lies: the 95% interval on a fixed scale. */
function PoolRange({ rating, deviation }: { rating: number; deviation: number }) {
  const at = (v: number) => Math.max(0, Math.min(100, ((v - 400) / 2400) * 100)), lo = rating - 2 * deviation, hi = rating + 2 * deviation;
  return <span className="pool-range" role="img" aria-label={`Probably between ${Math.round(lo)} and ${Math.round(hi)}`} title={`Probably between ${Math.round(lo)} and ${Math.round(hi)}`}>
    <i style={{ left: `${at(lo)}%`, right: `${100 - at(hi)}%` }} /><b style={{ left: `${at(rating)}%` }} /></span>;
}

/** Your ratings in online games, and the perks you own. */
function RatingCard({ me, onDone }: { me: Me; onDone: (m: Me) => void }) {
  const r = me.rating;
  return (
    <section aria-label="Your rating and perks" className="panel">
      <h2>Your ratings</h2>
      {r.pools.length === 0 ? <p className="empty">You have not finished a rated game yet. Everyone starts at 1500. <a href="#/play">Find a rated game</a></p> :
        <ul className="pools">{r.pools.map(p => <li key={p.pool}>
          <span className="pool-name">{POOL_NAMES[p.pool]}</span>
          <b className="pool-value">{Math.round(p.rating)}{p.provisional && <abbr className="provisional" title="Provisional">?</abbr>}</b>
          <PoolRange rating={p.rating} deviation={p.deviation} />
          <small className="muted">{p.games} game{p.games === 1 ? '' : 's'} · {p.peak ? `best ${Math.round(p.peak)}` : 'no best yet'}</small></li>)}</ul>}
      <details className="how"><summary>How ratings work</summary>
        <p>Each rating comes with a measure of how sure it is, shown as the bar: your true level is very probably inside it. While the rating is unsure, each result moves it a lot; as you play, the bar narrows and the rating settles. If you stop playing, the bar slowly widens again.</p>
        <p>Beating a stronger player gains more than beating a weaker one, and a result against a new player, whose rating is unsure, counts for less. A rating is provisional, marked ?, until it is sure to within about {2 * ESTABLISHED} points, which takes around a dozen games. Your best counts only once it is not provisional.</p>
        <p>Ordinary chess has one rating at every speed. Each variant has its own, and starts from the rating you play most. The method is Glicko-2.</p></details>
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

/** What a visitor without a key sees: the free items owned, nothing earned yet. */
const GUEST: Me = { balance: 0, earnedFromResults: 0, earnedFromChanges: 0, fromRatedGames: 0, earnedFromPlaying: 0, owned: SHOP.filter(i => i.price === 0 && !i.unlock).map(i => i.id), equipped: DEFAULT_EQUIPPED, badges: [],
  lifetime: 0, rank: RANKS[0], next: RANKS[1], proposals: [], rating: { value: 1500, games: 0, peak: 1500, provisional: true, deviation: 350, pool: 'chess', pools: [] }, activity: { qualifyingGames: 0, today: 0, perDay: 0, results: 0, milestones: [] } };

const TABS = [['', 'Shop'], ['items', 'My items'], ['earn', 'Earn points'], ['perks', 'Rating and perks'], ['key', 'Reward key']] as const;

/** The balance and rank, on every tab. */
function Wallet({ me }: { me: Me }) {
  const from = RANKS.find(r => r.id === me.rank.id)!.at;
  return (
    <section aria-label="Your points" className={`wallet rank-${me.rank.id}`}>
      <div><h2>{me.balance.toLocaleString('en')} points</h2><p className="muted">to spend</p></div>
      <div className="wallet-rank"><p><span className="rank-name">{me.rank.name}</span> rank{me.rank.discount > 0 && <> · {me.rank.discount}% off everything</>}</p>
        {me.next ? <><progress max={me.next.at - from} value={me.lifetime - from} aria-label={`Progress to ${me.next.name}`} /><small>{(me.next.at - me.lifetime).toLocaleString('en')} more points to {me.next.name}</small></> : <small>The highest rank</small>}</div>
      <a className="wallet-rating" href="#/rewards/perks"><b>{me.rating.value}{me.rating.provisional && '?'}</b><small>{me.rating.games ? `${POOL_NAMES[me.rating.pool]} rating` : 'rating'}</small></a>
    </section>
  );
}

/** Where points come from, how far each milestone is, and what the ranks give. */
function Earn({ me, guest, earning: earn, paid }: { me: Me; guest: boolean; earning: Catalog['earning'] | undefined; paid: boolean }) {
  return (
    <>
      <h2>Ways to earn points</h2>
      {earn && <ul className="ways">
        <li><b>Play rated games</b><span className="ways-points">{earn.perRatedGame} points a game</span>
          <p>{earn.perRatedGame} points for each finished rated online game of at least {earn.minPlies} plies in which each player thought for at least {earn.minSecondsEach} seconds, win or lose. Up to {earn.ratedGamesPerDay} games a day, once a day per opponent, against someone on another network.</p><a href="#/play">Find a game</a></li>
        <li><b>Lend your computer</b><span className="ways-points">{earn.perResult} point a result</span>
          <p>Leave the Contribute page open, or run the desktop worker: no chess or coding needed. Up to {earn.perDayCap} points a day.</p><a href="#/contribute">Contribute</a></li>
        <li><b>Improve an engine</b><span className="ways-points">{earn.patchPassed.toLocaleString('en')} to {earn.upstreamAccepted.toLocaleString('en')} points</span>
          <p>{earn.patchPassed.toLocaleString('en')} points when a change you proposed passes both stages of the site’s test, and {earn.upstreamAccepted.toLocaleString('en')} with the Upstream contributor badge when the engine’s own project merges it.</p><a href="#/contribute">Propose a change</a></li>
        <li><b>Win a stake</b><span className="ways-points">set by you</span>
          <p>A rated game can carry a stake. Each player puts in their expected share by rating, so the favourite risks more and wins less. The winner takes the pot; a draw splits it. Staked points move between players and do not count toward your rank.</p><a href="#/play">Play for a stake</a></li>
      </ul>}
      <h2>Milestones</h2>
      <p>One-off points for reaching {MILESTONES.map(m => `${m.name.toLowerCase()} (${m.points.toLocaleString('en')})`).join(', ')}.</p>
      {!guest && <>
        <p className="muted">Milestones ({me.activity.milestones.length} of {MILESTONES.length}). Rated games that paid today: {me.activity.today} of {me.activity.perDay}. Qualifying games in all: {me.activity.qualifyingGames}. Accepted results: {me.activity.results}.</p>
        <ul className="milestones">{MILESTONES.map(m => {
          const got = me.activity.milestones.includes(m.id), have = m.games ? me.activity.qualifyingGames : me.activity.results, need = m.games ?? m.results ?? 0;
          return <li key={m.id} className={got ? 'done' : undefined}><b>{got ? '✓ ' : ''}{m.name}</b><span>{m.points.toLocaleString('en')} points</span><small>{m.description}</small>{!got && <><progress max={need} value={Math.min(have, need)} aria-label={`${m.name} progress`} /><small>{Math.min(have, need)} of {need.toLocaleString('en')}</small></>}</li>;
        })}</ul>
        <h2>Your points so far</h2>
        <p>{me.earnedFromResults} from results, {me.earnedFromChanges} from changes, {me.earnedFromPlaying} from playing and milestones{me.fromRatedGames ? `, ${me.fromRatedGames > 0 ? '+' : ''}${me.fromRatedGames} from rated games (held stakes included)` : ''}, {me.earnedFromResults + me.earnedFromChanges + me.earnedFromPlaying + me.fromRatedGames - me.balance} spent.</p>
        {me.badges.length > 0 && <p>Badges: {me.badges.map(b => <span key={b} className="badge" title={(EARNED_BADGES as Record<string, string>)[b] ?? ''}>{BADGE_NAMES[b] ?? b}</span>)}</p>}
        {me.proposals.length > 0 && <><h3>Your proposals</h3><ul className="log">{me.proposals.map(p => <li key={p.id}><a href="#/contribute">{p.title}</a> <span className={`status s-${p.status}`}>{p.status}</span> <small className="muted">{when(p.updatedAt)}</small></li>)}</ul></>}
      </>}
      <h2>Ranks</h2>
      <p className="muted">Every point you earn counts toward your rank, and spending never lowers it. You have earned {me.lifetime.toLocaleString('en')} in all.</p>
      <div className="scroll"><table className="ranks"><thead><tr><th>Rank</th><th>Points earned</th><th>Discount</th><th>Unlocks</th></tr></thead><tbody>
        {RANKS.map(r => <tr key={r.id} className={r.id === me.rank.id ? 'chosen' : undefined}><td><span className={`rank-${r.id}`}><span className="rank-name">{r.name}</span></span></td><td>{r.at.toLocaleString('en')}</td><td>{r.discount}%</td>
          <td>{SHOP.filter(i => i.unlock?.rank === r.id).map(i => i.name).join(', ') || '—'}</td></tr>)}
      </tbody></table></div>
      <p className="muted">Also earned: {SHOP.filter(i => i.unlock?.badge && !i.unlock.rank).map(i => `${i.name} (${i.unlock!.badge === 'patch-author' ? 'Patch author' : 'Upstream contributor'} badge)`).join(', ')}; and Grandmaster’s hall comes with the Upstream contributor badge too.</p>
      <details className="free-vs-perks"><summary>What is free, and what is a perk</summary>
        <p>Free for everyone, always: playing (computer, engines, online, rated games and stakes), the standard game review with its move classes and graph
          (up to 2 engine threads and 64 MB hash), the evaluation bar where it is allowed, analysis, the engine pages and contributing.</p>
        <p>Perks: Deep review (up to 8 threads, 512 MB, deeper limits and 5 lines), the mistake trainer, the coach, the accuracy report, the opening explorer,
          rating history, the board designer, the Grandmaster bot and premoves, plus looks and badges. Every perk can be had with points.
          {paid ? ' Most can also be bought with money; premoves cannot, as they change how a rated game is played, and titles and looks earned by rank or rating are never sold. Money buys the item, never points.' : ''} Points have no money value and buy nothing outside this site.</p>
      </details>
    </>
  );
}

export function Rewards({ tab = '' }: { tab?: string }) {
  const { key } = useCosmetics();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const load = useCallback(() => {
    setError('');
    if (!rewardKey()) { setMe(null); return; }
    rewards<Me>('me').then(m => { setMe(m); keepMe(m); setEquipped(m.equipped); }, e => setError((e as Error).message));
  }, []);
  useEffect(load, [load, key]);
  useEffect(() => { api<Catalog>('/rewards/catalog').then(setCatalog, () => {}); }, []);
  const [pay, setPay] = useState<PayConfig | null>(null);
  useEffect(() => { api<PayConfig>('/pay/config').then(setPay, () => {}); }, []);
  // Back from Stripe. The page does not decide whether a payment went through: the item shows once Stripe has told the server.
  const paidNow = () => new URLSearchParams(location.hash.split('?')[1] ?? '').get('paid');
  const [paid, setPaid] = useState(paidNow);
  useEffect(() => { const f = () => setPaid(paidNow()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  useEffect(() => {
    if (paid !== '1') return;
    const t = [3000, 8000, 20000].map(ms => setTimeout(load, ms));
    return () => t.forEach(clearTimeout);
  }, [paid, load]);
  const got = (m: Me) => { setMe(m); keepMe(m); setEquipped(m.equipped); };
  const guest = !key, who = guest ? GUEST : me;
  return (
    <>
      <header className="page"><h1>{TABS.find(t => t[0] === tab)?.[1] ?? 'Shop'}</h1></header>
      {paid === '1' && <p className="notice" role="status">Thank you. Your item appears here as soon as the payment provider confirms the payment, usually within a minute; this page checks again by itself.</p>}
      {paid === '0' && <p className="notice" role="status">Payment cancelled. Nothing was charged.</p>}
      {error && <p className="notice bad" role="alert">{error}</p>}
      {guest ? tab !== 'key' && <div className="notice guest"><p><b>Look around and try anything on.</b> To earn points and keep items, make a reward key: a random code kept in this browser, with no account or email.</p>
        <button className="primary" onClick={() => { createKey(); load(); }}>Create a reward key</button></div>
        : me && <Wallet me={me} />}
      <nav className="subnav" aria-label="Rewards">{TABS.map(([id, label]) => <a key={id} href={`#/rewards${id && `/${id}`}`} aria-current={tab === id ? 'page' : undefined}>{label}</a>)}</nav>
      {tab === 'key' ? <KeyCard onChange={load} />
        : !who ? <p className="muted" role="status">Loading your points…</p>
        : tab === 'earn' ? <Earn me={who} guest={guest} earning={catalog?.earning} paid={!!pay?.enabled} />
        : tab === 'perks' ? (guest ? <p className="empty">Your rating, history and the perks you own appear here once you have a reward key.</p> : <RatingCard me={who} onDone={got} />)
        : tab === 'items' ? <>
          <Shop key="items" me={who} guest={guest} onDone={got} pay={pay} mine />
          {!guest && <p><button onClick={() => rewards<Me>('equip', { ...DEFAULT_EQUIPPED, title: undefined, colors: null }).then(got, e => setError((e as Error).message))}>Back to the classic look</button></p>}</>
        : <Shop key="shop" me={who} guest={guest} onDone={got} pay={pay} />}
    </>
  );
}
