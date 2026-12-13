// Reward accounts, points and the shop. An account is an anonymous random key held by the browser (or given to the desktop
// worker); the server stores only the key's hash. Points buy looks for this site and nothing else.
//
// Points for results are counted from accepted results when asked, at most GAME_POINTS_PER_DAY a day, so nothing on the busy
// submit path changes. Other points, and purchases, are rows in reward_ledger, one per account, kind and reference.
import { buyInput, equipInput } from '../shared/schemas.ts';
import { ACTIVITY, DEFAULT_EQUIPPED, EARNED_BADGES, MILESTONES, milestonesReached, GAME_POINTS, GAME_POINTS_PER_DAY, isFinish, isUnlocked, normalizeEquipped, itemById, wornOnly, nextRank, PATCH_PASSED_POINTS, priceAt, RANKS, rankOf, SHOP, UPSTREAM_ACCEPTED_POINTS, type Equipped } from '../shared/rewards.ts';
import { PROVISIONAL_GAMES } from '../shared/rating.ts';
import { ApiError, json, newId, rateLimit, readBody, sha256, type Env } from './http.ts';

type Row = Record<string, any>;
const KEY = /^Bearer (ucrn_rk_[A-Za-z0-9_-]{43})$/;

/** The account for a reward key, made on first use. */
export async function accountFor(env: Env, key: string): Promise<string> {
  const hash = await sha256(key);
  await env.DB.prepare('INSERT OR IGNORE INTO reward_accounts(id,key_hash,created_at) VALUES(?,?,?)').bind(newId('acct'), hash, Date.now()).run();
  return (await env.DB.prepare('SELECT id FROM reward_accounts WHERE key_hash=?').bind(hash).first<{ id: string }>())!.id;
}

export async function authAccount(req: Request, env: Env): Promise<string> {
  const m = KEY.exec(req.headers.get('authorization') ?? '');
  if (!m) throw new ApiError(401, 'unauthorized', 'Send your reward key as a bearer token.');
  rateLimit(`rewards:${req.headers.get('cf-connecting-ip') ?? 'local'}`, 60);
  return accountFor(env, m[1]!);
}

/** Points from accepted results: per UTC day, at most the daily cap. `p` is the number of the SQL parameter holding the account. */
const resultPointsOf = (p: number) => `(SELECT COALESCE(SUM(MIN(n, ${GAME_POINTS_PER_DAY})), 0) * ${GAME_POINTS} FROM (SELECT COUNT(*) n FROM results r
  JOIN job_leases l ON l.id=r.lease_id JOIN workers w ON w.id=l.worker_id WHERE w.reward_account_id=?${p} AND r.status='accepted' GROUP BY r.submitted_at / 86400000))`;
/** The spendable balance of the account in SQL parameter `p`: result points plus every ledger entry (purchases and stakes are negative). */
export const balanceSql = (p: number) => `(${resultPointsOf(p)} + (SELECT COALESCE(SUM(points), 0) FROM reward_ledger WHERE account_id=?${p}))`;
const gamePoints = resultPointsOf(1);
const ledgerPoints = `(SELECT COALESCE(SUM(points), 0) FROM reward_ledger WHERE account_id=?1)`;
/** Kinds that count toward a rank: work for the project. Game winnings move between players and do not. */
const CONTRIBUTION_KINDS = `('patch_passed','upstream_accepted')`;
/** Points for playing and milestones: earned too, so they count toward a rank, but they are not engine work (no badges). */
const ACTIVITY_KINDS = `('activity_game','milestone')`;
/** Points for playing taken back when an account is closed for fair play (refs act:<game> and ms:<milestone>). */
const PLAY_CLAWBACK = `(kind='fair_play_clawback' AND (ref LIKE 'act:%' OR ref LIKE 'ms:%'))`;
/** Accepted analysis results from the account's workers, every one (the daily cap applies to points, not to milestones). */
const resultCount = `(SELECT COUNT(*) FROM results r JOIN job_leases l ON l.id=r.lease_id JOIN workers w ON w.id=l.worker_id WHERE w.reward_account_id=?1 AND r.status='accepted')`;

/** Writes any milestone the account has reached and not yet been given. Once each: the ledger is unique per account, kind and ref. */
export async function grantMilestones(env: Env, id: string) {
  const r = (await env.DB.prepare(`SELECT ${resultCount} results,
      (SELECT COUNT(*) FROM reward_ledger WHERE account_id=?1 AND kind='activity_game') games,
      (SELECT fair_play FROM reward_accounts WHERE id=?1) fair_play,
      (SELECT json_group_array(ref) FROM reward_ledger WHERE account_id=?1 AND kind='milestone') have`).bind(id).first<Row>())!;
  if (r.fair_play !== 'ok') return;
  const have = new Set(JSON.parse(r.have) as string[]);
  const due = milestonesReached(r.games, r.results).filter(m => !have.has(m.id));
  if (!due.length) return;
  const now = Date.now();
  await env.DB.batch(due.map(m => env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) VALUES(?,'milestone',?,?,?)`).bind(id, m.points, m.id, now)));
}

/** The statement that awards points once. Does nothing for a proposal with no account. */
export const award = (env: Env, accountId: string | null, kind: 'patch_passed' | 'upstream_accepted', ref: string, now = Date.now()) =>
  env.DB.prepare('INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?1,?2,?3,?4,?5 WHERE ?1 IS NOT NULL')
    .bind(accountId, kind, kind === 'patch_passed' ? PATCH_PASSED_POINTS : UPSTREAM_ACCEPTED_POINTS, ref, now);

/** Earned and bought badges of several accounts at once, for public lists. Accounts stay hidden: callers map by their own rows. */
export async function badges(env: Env, accountIds: string[]): Promise<Map<string, string[]>> {
  const ids = [...new Set(accountIds)].slice(0, 100);
  const out = new Map<string, string[]>(ids.map(id => [id, []]));
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(',');
  const rows = (await env.DB.prepare(`SELECT account_id a, CASE kind WHEN 'patch_passed' THEN 'patch-author' WHEN 'upstream_accepted' THEN 'upstream' END b
      FROM reward_ledger WHERE account_id IN (${marks}) AND kind IN ${CONTRIBUTION_KINDS}
    UNION SELECT account_id, CASE item_id WHEN 'badge-royal' THEN 'royal' ELSE 'supporter' END FROM reward_items
      WHERE item_id IN ('badge-supporter','badge-royal') AND account_id IN (${marks})`).bind(...ids, ...ids).all<{ a: string; b: string }>()).results;
  for (const r of rows) if (!out.get(r.a)!.includes(r.b)) out.get(r.a)!.push(r.b);
  return out;
}

export async function state(env: Env, id: string) {
  const [pts, items, acct, props] = await env.DB.batch<Row>([
    env.DB.prepare(`SELECT ${gamePoints} games, ${ledgerPoints} ledger,
      (SELECT COALESCE(SUM(points),0) FROM reward_ledger WHERE account_id=?1 AND kind IN ${CONTRIBUTION_KINDS}) earned,
      (SELECT COALESCE(SUM(points),0) FROM reward_ledger WHERE account_id=?1 AND (kind IN ${ACTIVITY_KINDS} OR ${PLAY_CLAWBACK})) activity,
      (SELECT COUNT(*) FROM reward_ledger WHERE account_id=?1 AND kind='activity_game') qualifying,
      (SELECT COUNT(*) FROM reward_ledger WHERE account_id=?1 AND kind='activity_game' AND at >= ?2) today,
      (SELECT json_group_array(ref) FROM reward_ledger WHERE account_id=?1 AND kind='milestone') milestones,
      ${resultCount} results,
      (SELECT COALESCE(SUM(points),0) FROM reward_ledger WHERE account_id=?1 AND kind IN ('game_stake','game_payout','game_refund','fair_play_clawback','fair_play_refund') AND NOT ${PLAY_CLAWBACK}) games_net`).bind(id, Date.now() - (Date.now() % 86_400_000)),
    env.DB.prepare('SELECT item_id FROM reward_items WHERE account_id=?').bind(id),
    env.DB.prepare('SELECT equipped, rating, rated_games, peak_rating, fair_play FROM reward_accounts WHERE id=?').bind(id),
    env.DB.prepare('SELECT id, title, status, updated_at FROM proposals WHERE account_id=? ORDER BY created_at DESC LIMIT 50').bind(id),
  ]);
  const p = pts!.results[0]!;
  const earned = (await badges(env, [id])).get(id)!.filter(b => b !== 'supporter' && b !== 'royal');
  // Every point ever earned; spending does not lower it. It sets the rank, the discount and the earned items.
  const lifetime = p.games + p.earned + p.activity, rank = rankOf(lifetime), next = nextRank(lifetime);
  const a = acct!.results[0]!;
  // Titles earned by rating are not held by an account closed for fair play.
  const peak = a.fair_play === 'closed' ? 0 : a.peak_rating;
  const owned = [...SHOP.filter(i => i.price === 0 && !i.unlock).map(i => i.id), ...SHOP.filter(i => i.unlock && isUnlocked(i.unlock, lifetime, earned, peak)).map(i => i.id),
    ...items!.results.map(r => r.item_id as string)];
  return {
    balance: p.games + p.ledger,
    lifetime, rank: { id: rank.id, name: rank.name, discount: rank.discount }, next: next && { id: next.id, name: next.name, at: next.at },
    earnedFromResults: p.games, earnedFromChanges: p.earned, earnedFromPlaying: p.activity, fromRatedGames: p.games_net,
    activity: { qualifyingGames: p.qualifying, today: p.today, perDay: ACTIVITY.perDay, results: p.results, milestones: JSON.parse(p.milestones) as string[] },
    owned, equipped: wornOnly(normalizeEquipped(JSON.parse(a.equipped)), owned),
    rating: { value: Math.round(a.rating), games: a.rated_games, peak: Math.round(a.peak_rating), provisional: a.rated_games < PROVISIONAL_GAMES },
    fairPlay: a.fair_play as 'ok' | 'closed',
    badges: [...(p.games > 0 ? ['contributor'] : []), ...earned, ...(owned.includes('badge-supporter') ? ['supporter'] : []), ...(owned.includes('badge-royal') ? ['royal'] : [])],
    proposals: props!.results.map(r => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updated_at })),
  };
}

/** Public: the shop and how points are earned. */
export function catalog() {
  return json({ items: SHOP, badges: EARNED_BADGES, ranks: RANKS, milestones: MILESTONES,
    earning: { perResult: GAME_POINTS, perDayCap: GAME_POINTS_PER_DAY, patchPassed: PATCH_PASSED_POINTS, upstreamAccepted: UPSTREAM_ACCEPTED_POINTS, perRatedGame: ACTIVITY.perGame, ratedGamesPerDay: ACTIVITY.perDay, minPlies: ACTIVITY.minPlies, minSecondsEach: ACTIVITY.minSecondsEach } });
}

/** The key holder's balance, items, equipped looks, badges and proposals. Makes the account on first use. */
export async function me(req: Request, env: Env) {
  const id = await authAccount(req, env);
  await grantMilestones(env, id);
  return json(await state(env, id));
}

export async function buy(req: Request, env: Env) {
  const id = await authAccount(req, env);
  const { itemId } = await readBody(req, buyInput);
  const item = itemById(itemId);
  if (!item) throw new ApiError(404, 'not_found', 'There is no such item.');
  if (item.unlock) throw new ApiError(409, 'earned_only', `${item.name} cannot be bought; it is earned.`);
  if (item.price === 0) return json(await state(env, id));
  const before = await state(env, id);
  if (before.owned.includes(item.id)) return json(before);
  // The rank only rises, so a discount read now can never be larger than the one that applies when the debit is written.
  const price = priceAt(item, before.lifetime);
  const now = Date.now();
  // The debit is written only if the balance covers it at that moment, and only once per item; ownership follows the debit.
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?1,'purchase',?2,?3,?4
      WHERE ${gamePoints} + ${ledgerPoints} >= ?5`).bind(id, -price, item.id, now, price),
    env.DB.prepare(`INSERT OR IGNORE INTO reward_items(account_id,item_id,at) SELECT ?1,?2,?3
      WHERE EXISTS (SELECT 1 FROM reward_ledger WHERE account_id=?1 AND kind='purchase' AND ref=?2)`).bind(id, item.id, now),
  ]);
  const after = await state(env, id);
  if (!after.owned.includes(item.id)) throw new ApiError(409, 'not_enough_points', `${item.name} costs ${price} points and you have ${after.balance}.`);
  return json(after);
}

export async function equip(req: Request, env: Env) {
  const id = await authAccount(req, env);
  const want = await readBody(req, equipInput);
  const now = await state(env, id);
  const check = (itemId: string, kind: string) => {
    const item = itemById(itemId);
    if (!item || item.kind !== kind) throw new ApiError(422, 'validation_failed', `${itemId} is not a ${kind} item.`);
    if (!now.owned.includes(itemId)) throw new ApiError(409, 'not_owned', `You do not own ${item.name} yet.`);
  };
  // Before finishes were their own kind, clients sent one inside mods: still accepted, as long as it is one.
  const legacy = [...new Set(want.mods.filter(isFinish))];
  if (legacy.length > 1 || (legacy.length && want.finish)) throw new ApiError(422, 'validation_failed', 'Wear one piece finish at a time.');
  const finish = want.finish ?? legacy[0] ?? null;
  const mods = [...new Set(want.mods.filter(m => !isFinish(m)))];
  check(want.board, 'board'); check(want.pieces, 'pieces');
  if (finish) check(finish, 'finish');
  for (const m of mods) check(m, 'mod');
  // Title and colours: left out keeps what is worn, null takes it off.
  const title = want.title === undefined ? now.equipped.title ?? null : want.title;
  if (title) check(title, 'title');
  const colors = want.colors === undefined ? now.equipped.colors ?? null : want.colors;
  if (colors && !now.owned.includes('feature-designer')) throw new ApiError(409, 'not_owned', 'Your own board colours need the Board designer.');
  // A finish for one colour only: left out keeps it, null follows the finish for both.
  const side = (v: string | null | undefined, cur: string | null | undefined) => { const x = v === undefined ? cur ?? null : v; if (x) check(x, 'finish'); return x; };
  const finishWhite = side(want.finishWhite, now.equipped.finishWhite), finishBlack = side(want.finishBlack, now.equipped.finishBlack);
  const equipped: Equipped = { board: want.board, pieces: want.pieces, finish, finishWhite, finishBlack, mods, title, colors };
  await env.DB.prepare('UPDATE reward_accounts SET equipped=? WHERE id=?').bind(JSON.stringify(equipped), id).run();
  return json({ ...now, equipped });
}
