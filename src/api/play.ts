// Games between people (Play page, "Online"). Anonymous: creating or joining a game returns a seat token that the browser keeps;
// only its hash is stored. Every move is checked with the shared rules (src/shared/variants.ts) and applied with a conditional
// update on the ply, so two requests cannot both move. In fog of war each player is sent only what their side can see, and
// spectators see nothing of the board until the game ends.
//
// Rated games: both players give a reward key, and both ratings in the game's pool change when it ends (Glicko-2,
// src/shared/rating.ts). A rated game
// may also carry a stake. The pot is twice the stake, and each player puts in their expected share of it from the ratings, so the
// favourite risks more and wins less. When the second player joins, both shares are taken in the same transaction that starts the
// game, and only if both can cover them. When the game ends the winner takes the pot, a draw splits it, and an aborted game
// returns each share. Settling happens once however often it is asked for: one transaction takes the game and writes the ratings
// and points, so it can run on every read.
//
// Fair matchmaking: the lobby shows each host's rating; a host may refuse opponents beyond a rating gap; and "quick match" joins
// the open game with the same settings whose host is closest in rating, or opens one that waits for a close opponent.
//
// Fair play (src/api/fairplay.ts): every move records how long it took by the server's clock and what the player's page reported
// about it; rated seats record a keyed hash of their network. An account closed for fair play cannot sit in a rated game.
import { recompute as fpRecompute } from './fairplay.ts';
import { playCreateInput, playDrawInput, playJoinInput, playMoveInput, playQuickInput, playReportInput } from '../shared/schemas.ts';
import { aged, expectedScore, isProvisional, MAX_MATCH_WINDOW, payout, POOL_NAMES, poolOf, POOLS, ratingIn, stakesFor, type Pool } from '../shared/rating.ts';
import { ACTIVITY, itemById, playedForReal } from '../shared/rewards.ts';
import { fogView, gameEnd, legalMoves, play, sideToMove, startFen, type VariantId } from '../shared/variants.ts';
import { checkOrigin } from './auth.ts';
import { ApiError, json, newId, rateLimit, readBody, sha256, type Env } from './http.ts';
import { changesFor, mirrorSql, poolsOf, type RatingChange } from './ratings.ts';
import { accountFor, authAccount, balanceSql, state } from './rewards.ts';

type Row = Record<string, any>;
const MAX_OPEN = 200;
const OPEN_TTL_MS = 2 * 3600_000, IDLE_TTL_MS = 24 * 3600_000;
const ip = (req: Request) => req.headers.get('cf-connecting-ip') ?? 'local';
/** A keyed hash of the network a request came from (an IPv6 address by its /64), to notice one person on both sides of a rated game. */
async function netOf(req: Request, env: Env) {
  const a = ip(req);
  const net = a.includes(':') ? a.split(':').slice(0, 4).join(':') : a;
  return (await sha256(`${env.SESSION_KEY ?? env.ADMIN_SECRET ?? 'ucrn'}|net|${net}`)).slice(0, 16);
}

function seatToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return 'ucrn_pg_' + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
async function seatOf(req: Request, g: Row): Promise<'white' | 'black' | null> {
  const token = req.headers.get('authorization')?.match(/^Bearer (ucrn_pg_[A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) return null;
  const h = await sha256(token);
  return g.white_hash === h ? 'white' : g.black_hash === h ? 'black' : null;
}
async function load(env: Env, id: string) {
  const g = await env.DB.prepare('SELECT * FROM play_games WHERE id=?').bind(id).first<Row>();
  if (!g) throw new ApiError(404, 'not_found', 'There is no such game.');
  return g;
}

/**
 * Settles a rated game that has ended: the pot to the winner (split for a draw, shares returned for an abort), both ratings for a
 * finished game, and the points for playing. One transaction: its first statement takes the game, if nobody has and both ratings
 * are still the ones the changes were worked out from, and every other statement writes only if it did. If a player's rating moved
 * meanwhile (another of their games ended), the changes are worked out again.
 */
async function settle(env: Env, g: Row): Promise<Row> {
  if (!g.rated || g.settled || (g.status !== 'finished' && g.status !== 'aborted')) return g;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (await settleOnce(env, g)) return load(env, g.id);
    g = await load(env, g.id);
    if (g.settled) return g;
  }
  return g; // still unsettled: the next read or the minute job tries again
}

async function settleOnce(env: Env, g: Row): Promise<boolean> {
  const w = g.white_account as string | null, b = g.black_account as string | null;
  const now = Date.now(), run = newId('st');
  const changes: RatingChange[] = g.status === 'finished' && w && b && g.white_rating != null && g.black_rating != null
    ? await changesFor(env, { variant: g.variant, white: w, black: b, result: g.result }, now) : [];
  const delta = (i: number) => (changes[i] ? changes[i]!.after.rating - changes[i]!.before.rating : null);
  const same = changes.map((_, i) => `AND COALESCE((SELECT games FROM player_ratings WHERE account_id=?${5 + 3 * i} AND pool=?${6 + 3 * i}),0)=?${7 + 3 * i}`).join(' ');
  const stmts = [env.DB.prepare(`UPDATE play_games SET settled=1, settled_by=?2, white_delta=?3, black_delta=?4 WHERE id=?1 AND settled=0 ${same}`)
    .bind(g.id, run, delta(0), delta(1), ...changes.flatMap(c => [c.account, c.pool, c.before.games]))];
  /** A statement that writes only if this run took the game. In all of them ?3 is the game. */
  const then = (sql: string, ...values: unknown[]) => stmts.push(env.DB.prepare(sql.replace('$TAKEN', `(SELECT settled_by FROM play_games WHERE id=?3)=?${values.length + 1}`)).bind(...values, run));
  const staked = (p: number) => `EXISTS (SELECT 1 FROM reward_ledger WHERE account_id=?${p} AND kind='game_stake' AND ref=?3)`;
  const pot = (g.white_stake ?? 0) + (g.black_stake ?? 0);
  if (pot > 0 && w && b) {
    if (g.status === 'finished') {
      const back = payout(pot, g.result);
      for (const [p, pts] of [[1, back.white], [2, back.black]] as const) if (pts > 0)
        then(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?${p},'game_payout',?4,?3,?5 WHERE ${staked(1)} AND ${staked(2)} AND $TAKEN`, w, b, g.id, pts, now);
    } else for (const [p, pts] of [[1, g.white_stake], [2, g.black_stake]] as const)
      then(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?${p},'game_refund',?4,?3,?5 WHERE ${staked(p)} AND $TAKEN`, w, b, g.id, pts, now);
  }
  for (const c of changes) {
    then(`INSERT OR IGNORE INTO rating_history(account_id,pool,game_id,before,after,opponent,score,at,deviation) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE $TAKEN`,
      c.account, c.pool, g.id, c.before.rating, c.after.rating, c.opponent, c.score, now, c.after.deviation);
    const peak = isProvisional(c.after) ? null : c.after.rating;
    then(`INSERT INTO player_ratings(account_id,pool,rating,deviation,volatility,peak,games,last_at) SELECT ?1,?2,?4,?5,?6,?7,1,?8 WHERE $TAKEN
      ON CONFLICT(account_id,pool) DO UPDATE SET rating=?4, deviation=?5, volatility=?6, peak=CASE WHEN ?7 IS NULL THEN peak ELSE MAX(COALESCE(peak,0),?7) END, games=games+1, last_at=?8`,
      c.account, c.pool, g.id, c.after.rating, c.after.deviation, c.after.volatility, peak, now);
    then(`UPDATE reward_accounts SET ${mirrorSql}, rated_games=rated_games+1, peak_rating=MAX(peak_rating, COALESCE(?2,0)) WHERE id=?1 AND $TAKEN`, c.account, peak, g.id);
  }
  // Points for playing (see ACTIVITY): a finished game long enough to be a real game (plies, and thinking time on each side by
  // the server's clock), players on different networks, each
  // player at most ACTIVITY.perDay such games a UTC day and once a day per opponent, and not for a closed fair-play account.
  const plies = (JSON.parse(g.moves ?? '[]') as unknown[]).length;
  if (g.status === 'finished' && w && b && w !== b && plies >= ACTIVITY.minPlies && !(g.white_net && g.white_net === g.black_net)
    && playedForReal(JSON.parse(g.times ?? '[]'))) {
    const day = now - (now % 86_400_000);
    for (const [p, q] of [[1, 2], [2, 1]] as const)
      then(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?${p},'activity_game',?4,?3,?5
        WHERE $TAKEN AND (SELECT fair_play FROM reward_accounts WHERE id=?${p})='ok'
        AND (SELECT COUNT(*) FROM reward_ledger WHERE account_id=?${p} AND kind='activity_game' AND at >= ?6) < ?7
        AND NOT EXISTS (SELECT 1 FROM reward_ledger l JOIN play_games x ON x.id=l.ref WHERE l.account_id=?${p} AND l.kind='activity_game' AND l.at >= ?6
          AND (x.white_account=?${q} OR x.black_account=?${q}))`, w, b, g.id, ACTIVITY.perGame, now, day, ACTIVITY.perDay);
  }
  return (await env.DB.batch(stmts))[0]!.meta.changes === 1;
}

/** Remaining time of each side now, counting the running clock of the side to move. */
function clocks(g: Row, now = Date.now()) {
  const fens: string[] = JSON.parse(g.fens);
  const turn = sideToMove(fens[fens.length - 1]!);
  const running = g.status === 'active' && g.initial_ms > 0 && g.turn_started_at ? now - g.turn_started_at : 0;
  return { turn, white: g.white_ms - (turn === 'white' ? running : 0), black: g.black_ms - (turn === 'black' ? running : 0) };
}

/** Ends a game whose side to move has run out of time; returns the row as it now is. */
async function flagIfLate(env: Env, g: Row): Promise<Row> {
  if (g.status !== 'active' || g.initial_ms === 0) return g;
  const c = clocks(g);
  const late = c[c.turn] <= 0;
  if (!late) return g;
  const result = c.turn === 'white' ? '0-1' : '1-0';
  await env.DB.prepare("UPDATE play_games SET status='finished', result=?, reason='time out', white_ms=MAX(0,?), black_ms=MAX(0,?), updated_at=? WHERE id=? AND status='active' AND updated_at=?")
    .bind(result, c.white, c.black, Date.now(), g.id, g.updated_at).run();
  return load(env, g.id);
}

/** A seat as anyone may see it: name, title, rating at the start, its share of the pot and, once settled, the rating change. */
function side(g: Row, s: 'white' | 'black') {
  return {
    name: g[`${s}_name`], joined: !!g[`${s}_hash`], title: g[`${s}_title`] ?? null, look: g[`${s}_look`] ?? null,
    rating: g[`${s}_rating`] ?? null, provisional: g[`${s}_deviation`] == null ? null : isProvisional({ deviation: g[`${s}_deviation`] }), stake: g[`${s}_stake`] ?? 0, delta: g[`${s}_delta`] == null ? null : Math.round(g[`${s}_delta`] * 10) / 10,
  };
}

function view(g: Row, seat: 'white' | 'black' | null) {
  const fens: string[] = JSON.parse(g.fens), moves: string[] = JSON.parse(g.moves);
  const fen = fens[fens.length - 1]!, c = clocks(g);
  const over = g.status === 'finished' || g.status === 'aborted';
  const fog = g.variant === 'fog' && !over;
  // In fog, a player sees their own moves and the board their side sees; the other side's moves are hidden until the end.
  const shown = fog ? (seat ? fogView(fen, seat) : null) : { fen, visible: null as string[] | null };
  const moveList = fog ? moves.map((m, i) => ((i % 2 === 0 ? 'white' : 'black') === seat ? m : null)) : moves;
  return {
    id: g.id, variant: g.variant as VariantId, status: g.status, result: g.result, reason: g.reason, you: seat, stake: g.stake ?? 0, rated: !!g.rated,
    white: { ...side(g, 'white'), ms: g.initial_ms ? Math.max(0, c.white) : null },
    black: { ...side(g, 'black'), ms: g.initial_ms ? Math.max(0, c.black) : null },
    clock: g.initial_ms ? { initialMs: g.initial_ms, incrementMs: g.increment_ms } : null,
    turn: c.turn, ply: moves.length, fen: shown?.fen ?? null, visible: shown?.visible ?? null, startFen: fog ? null : g.start_fen, moves: moveList,
    lastMove: fog ? null : moves[moves.length - 1] ?? null, drawOffer: g.draw_offer,
    legal: seat && g.status === 'active' && c.turn === seat ? legalMoves(g.variant, fen) : [],
    createdAt: g.created_at, updatedAt: g.updated_at,
  };
}

/** A reward key's account, its rating in the game's pool, its worn title and piece finish for each colour (only items the account owns). */
async function player(env: Env, key: string, variant: VariantId) {
  const id = await accountFor(env, key);
  const st = await state(env, id);
  const owns = (x: string | null | undefined) => (x && st.owned.includes(x) ? x : null);
  const t = owns(st.equipped.title) ? itemById(st.equipped.title!)?.name ?? null : null;
  const look = (c: 'white' | 'black') => owns((c === 'white' ? st.equipped.finishWhite : st.equipped.finishBlack) ?? st.equipped.finish);
  const r = aged(ratingIn(await poolsOf(env, id), poolOf(variant)), Date.now());
  return { id, rating: Math.round(r.rating), deviation: r.deviation, title: t, balance: st.balance, fairPlay: st.fairPlay, look };
}
const closed = () => new ApiError(403, 'fair_play_closed', 'This reward key was closed for fair play and cannot play rated games.');

type CreateInput = ReturnType<typeof playCreateInput.parse>;
async function create(env: Env, input: CreateInput, net: string | null) {
  const open = await env.DB.prepare("SELECT COUNT(*) n FROM play_games WHERE status='open'").first<{ n: number }>();
  if ((open?.n ?? 0) >= MAX_OPEN) throw new ApiError(503, 'lobby_full', 'Too many games are waiting for an opponent. Join one, or try again later.');
  const seat = input.color === 'random' ? (crypto.getRandomValues(new Uint8Array(1))[0]! & 1 ? 'white' : 'black') : input.color;
  const token = seatToken(), id = newId('pg'), now = Date.now(), ms = Math.round(input.minutes * 60_000);
  const fen = startFen(input.variant, input.position960);
  const rated = input.rated || input.stake > 0;
  const me = input.rewardKey ? await player(env, input.rewardKey, input.variant) : null;
  if (rated && me!.fairPlay === 'closed') throw closed();
  // The favourite's share can be nearly the whole pot, so the host must be able to cover all of it.
  if (rated && input.stake > 0 && me!.balance < 2 * input.stake)
    throw new ApiError(409, 'not_enough_points', `A ${input.stake}-point game needs up to ${2 * input.stake} points available (your share depends on the ratings); you have ${me!.balance}.`);
  const mine = (v: unknown) => (s: 'white' | 'black') => (s === seat ? v : null);
  const at = { name: mine(input.name ?? null), hash: mine(await sha256(token)), account: mine(rated ? me!.id : null), rating: mine(rated ? me!.rating : null), deviation: mine(rated ? me!.deviation : null), title: mine(me?.title ?? null),
    net: mine(rated ? net : null), look: mine(me?.look(seat) ?? null) };
  await env.DB.prepare(`INSERT INTO play_games(id,variant,start_fen,fens,moves,white_hash,black_hash,white_name,black_name,status,initial_ms,increment_ms,white_ms,black_ms,listed,created_at,updated_at,
      stake,white_account,black_account,rated,white_rating,black_rating,max_gap,white_title,black_title,white_net,black_net,white_look,black_look,white_deviation,black_deviation)
    VALUES(?,?,?,?,'[]',?,?,?,?,'open',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, input.variant, fen, JSON.stringify([fen]),
    at.hash('white'), at.hash('black'), at.name('white'), at.name('black'), ms, input.incrementSeconds * 1000, ms, ms, input.listed ? 1 : 0, now, now,
    input.stake, at.account('white'), at.account('black'), rated ? 1 : 0, at.rating('white'), at.rating('black'), rated ? input.maxRatingGap ?? null : null,
    at.title('white'), at.title('black'), at.net('white'), at.net('black'), at.look('white'), at.look('black'), at.deviation('white'), at.deviation('black')).run();
  if (rated && input.name) await env.DB.prepare('UPDATE reward_accounts SET public_name=? WHERE id=?').bind(input.name, me!.id).run();
  return { id, seat, token };
}

export async function createGame(req: Request, env: Env) {
  checkOrigin(req);
  rateLimit(`play-create:${ip(req)}`, env.ENVIRONMENT === 'development' && env.PLAY_CREATE_PER_MINUTE ? Number(env.PLAY_CREATE_PER_MINUTE) : 10);
  return json(await create(env, await readBody(req, playCreateInput), await netOf(req, env)), 201);
}

export async function lobby(env: Env) {
  const rows = (await env.DB.prepare(`SELECT id, variant, white_name, black_name, white_hash IS NOT NULL white_taken, initial_ms, increment_ms, created_at, stake,
      rated, COALESCE(white_rating, black_rating) host_rating, COALESCE(white_deviation, black_deviation) host_deviation, COALESCE(white_title, black_title) host_title, max_gap
    FROM play_games WHERE status='open' AND listed=1 AND created_at > ? ORDER BY created_at DESC LIMIT 50`).bind(Date.now() - OPEN_TTL_MS).all<Row>()).results;
  const active = await env.DB.prepare("SELECT COUNT(*) n FROM play_games WHERE status='active'").first<{ n: number }>();
  return json({ items: rows.map(r => ({ id: r.id, variant: r.variant, host: (r.white_taken ? r.white_name : r.black_name) ?? null, hostColor: r.white_taken ? 'white' : 'black',
    minutes: r.initial_ms / 60_000, incrementSeconds: r.increment_ms / 1000, stake: r.stake, rated: !!r.rated, hostRating: r.host_rating ?? null, hostDeviation: r.host_deviation == null ? null : Math.round(r.host_deviation), hostTitle: r.host_title ?? null,
    maxRatingGap: r.max_gap ?? null, createdAt: r.created_at })), active: active?.n ?? 0 });
}

async function join(env: Env, g: Row, name: string | undefined, rewardKey: string | undefined, net: string) {
  if (g.status !== 'open') throw new ApiError(409, 'not_open', 'Someone has already joined this game.');
  const seat = g.white_hash ? 'black' : 'white', host = seat === 'white' ? 'black' : 'white';
  const token = seatToken(), now = Date.now(), hash = await sha256(token), id = g.id as string;
  if (!g.rated) {
    const p = rewardKey ? await player(env, rewardKey, g.variant) : null;
    const r = await env.DB.prepare(`UPDATE play_games SET ${seat}_hash=?, ${seat}_name=?, ${seat}_title=?, ${seat}_look=?, status='active', turn_started_at=?, updated_at=? WHERE id=? AND status='open'`)
      .bind(hash, name ?? null, p?.title ?? null, p?.look(seat) ?? null, now, now, id).run();
    if (r.meta.changes !== 1) throw new ApiError(409, 'not_open', 'Someone has already joined this game.');
    return { id, seat, token };
  }
  if (!rewardKey) throw new ApiError(422, 'validation_failed', `This game is rated${g.stake ? ` with a ${g.stake}-point stake` : ''}. Join with your reward key.`);
  const me = await player(env, rewardKey, g.variant), them = g[`${host}_account`] as string;
  if (me.fairPlay === 'closed') throw closed();
  if (me.id === them) throw new ApiError(409, 'same_account', 'Both seats of a rated game cannot use the same reward key.');
  // The host's rating now, not when they opened the game: it may have changed in another game since.
  const hostNow = aged(ratingIn(await poolsOf(env, them), poolOf(g.variant)), now), hostRating = Math.round(hostNow.rating);
  if (g.max_gap != null && Math.abs(hostRating - me.rating) > g.max_gap)
    throw new ApiError(409, 'rating_gap', `This game is for players within ${g.max_gap} of ${hostRating}; you are rated ${me.rating}.`);
  const host_ = { rating: hostRating, deviation: hostNow.deviation }, [white, black] = seat === 'white' ? [me, host_] : [host_, me];
  const shares = stakesFor(g.stake, expectedScore(white, black));
  const myShare = shares[seat], theirShare = shares[host];
  // One transaction: take the seat only if both players can cover their shares, then take both shares for the game that seat started.
  const started = `EXISTS (SELECT 1 FROM play_games WHERE id=?3 AND status='active' AND ${seat}_hash=?5)`;
  const [r] = await env.DB.batch([
    env.DB.prepare(`UPDATE play_games SET ${seat}_hash=?5, ${seat}_name=?6, ${seat}_account=?1, ${seat}_title=?8, status='active', turn_started_at=?7, updated_at=?7,
        white_rating=?9, black_rating=?10, white_stake=?11, black_stake=?12, ${seat}_net=?14, ${seat}_look=?15, white_deviation=?16, black_deviation=?17
      WHERE id=?4 AND status='open' AND ${balanceSql(1)} >= ?3 AND ${balanceSql(2)} >= ?13
        AND (SELECT fair_play FROM reward_accounts WHERE id=?2)='ok'`)
      .bind(me.id, them, myShare, id, hash, name ?? null, now, me.title, white.rating, black.rating, shares.white, shares.black, theirShare, net, me.look(seat), white.deviation, black.deviation),
    ...(g.stake ? [
      env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?1,'game_stake',-?2,?3,?4 WHERE ${started}`).bind(me.id, myShare, id, now, hash),
      env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?1,'game_stake',-?2,?3,?4 WHERE ${started}`).bind(them, theirShare, id, now, hash),
    ] : []),
  ]);
  if (r!.meta.changes !== 1) {
    const again = await load(env, id);
    if (again.status !== 'open') throw new ApiError(409, 'not_open', 'Someone has already joined this game.');
    throw new ApiError(409, 'not_enough_points', `At these ratings you put in ${myShare} points and your opponent ${theirShare}; one of you does not have them.`);
  }
  if (name) await env.DB.prepare('UPDATE reward_accounts SET public_name=? WHERE id=?').bind(name, me.id).run();
  return { id, seat, token };
}

export async function joinGame(req: Request, env: Env, id: string) {
  checkOrigin(req);
  rateLimit(`play-join:${ip(req)}`, 20);
  const { name, rewardKey } = await readBody(req, playJoinInput);
  return json(await join(env, await load(env, id), name, rewardKey, await netOf(req, env)));
}

/**
 * Quick match: join the open rated game with the same variant, clock and stake whose host is closest in rating (within
 * MAX_MATCH_WINDOW and the host's own limit), or open one that accepts opponents within 200 of you.
 */
export async function quickMatch(req: Request, env: Env) {
  checkOrigin(req);
  rateLimit(`play-create:${ip(req)}`, env.ENVIRONMENT === 'development' && env.PLAY_CREATE_PER_MINUTE ? Number(env.PLAY_CREATE_PER_MINUTE) : 10);
  const q = await readBody(req, playQuickInput);
  const me = await player(env, q.rewardKey, q.variant);
  if (me.fairPlay === 'closed') throw closed();
  const net = await netOf(req, env);
  // The host's rating in this pool now, or the one they opened the game with if it would be their first game in it.
  const hostNow = 'COALESCE(p.rating, g.white_rating, g.black_rating)';
  const candidates = (await env.DB.prepare(`SELECT g.* FROM play_games g
      JOIN reward_accounts a ON a.id = COALESCE(g.white_account, g.black_account)
      LEFT JOIN player_ratings p ON p.account_id = a.id AND p.pool = ?
    WHERE a.fair_play='ok' AND g.status='open' AND g.rated=1 AND g.listed=1 AND g.variant=? AND g.initial_ms=? AND g.increment_ms=? AND g.stake=? AND g.created_at > ? AND a.id <> ?
      AND ABS(${hostNow} - ?) <= MIN(?, COALESCE(g.max_gap, ?))
    ORDER BY ABS(${hostNow} - ?), g.created_at LIMIT 5`)
    .bind(poolOf(q.variant), q.variant, Math.round(q.minutes * 60_000), q.incrementSeconds * 1000, q.stake, Date.now() - OPEN_TTL_MS, me.id, me.rating, MAX_MATCH_WINDOW, MAX_MATCH_WINDOW, me.rating).all<Row>()).results;
  for (const g of candidates) {
    try { return json({ ...(await join(env, g, q.name, q.rewardKey, net)), matched: true }); }
    catch (e) { if (!(e instanceof ApiError) || e.status !== 409) throw e; } // taken meanwhile, or points: try the next
  }
  const made = await create(env, { variant: q.variant, color: 'random', minutes: q.minutes, incrementSeconds: q.incrementSeconds, name: q.name, listed: true,
    stake: q.stake, rewardKey: q.rewardKey, rated: true, maxRatingGap: 200 } as CreateInput, net);
  return json({ ...made, matched: false }, 201);
}

/** The rating list of one pool (?pool=, ordinary chess if left out): established ratings first, by the names last played under. */
export async function ratings(req: Request, env: Env, url: URL) {
  rateLimit(`play-read:${ip(req)}`, 240);
  const asked = url.searchParams.get('pool') ?? 'chess', now = Date.now();
  if (!(POOLS as readonly string[]).includes(asked)) throw new ApiError(422, 'validation_failed', `There is no rating pool called ${asked}.`);
  const pool = asked as Pool;
  const found = (await env.DB.prepare(`SELECT a.id, p.rating, p.deviation, p.volatility, p.last_at, p.games, p.peak, a.peak_rating, a.public_name, a.equipped,
      (SELECT json_group_array(item_id) FROM reward_items WHERE account_id=a.id AND item_id LIKE 'title-%') bought
    FROM player_ratings p JOIN reward_accounts a ON a.id=p.account_id WHERE p.pool=? AND a.fair_play='ok' ORDER BY p.deviation <= 110 DESC, p.rating DESC LIMIT 100`).bind(pool).all<Row>()).results;
  const rows = found.map(r => ({ ...r, deviation: aged({ rating: r.rating, deviation: r.deviation, volatility: r.volatility, at: r.last_at }, now).deviation } as Row))
    .sort((a, b) => Number(isProvisional(a as { deviation: number })) - Number(isProvisional(b as { deviation: number })) || b.rating - a.rating).slice(0, 50);
  const counts = (await env.DB.prepare("SELECT p.pool, COUNT(*) n FROM player_ratings p JOIN reward_accounts a ON a.id=p.account_id WHERE a.fair_play='ok' GROUP BY p.pool ORDER BY n DESC").all<{ pool: Pool; n: number }>()).results;
  // A title is shown only while it is still the player's: bought and not refunded, or still earned.
  const shown = async (r: Row) => {
    const t = (JSON.parse(r.equipped ?? '{}') as { title?: string }).title, item = t ? itemById(t) : undefined;
    if (!item) return null;
    const mine = !item.unlock ? (JSON.parse(r.bought) as string[]).includes(item.id)
      : item.unlock.peakRating !== undefined ? r.peak_rating >= item.unlock.peakRating
      : (await state(env, r.id)).owned.includes(item.id);
    return mine ? item.name : null;
  };
  const titles = await Promise.all(rows.map(shown));
  return json({ pool, pools: counts.map(c => ({ id: c.pool, name: POOL_NAMES[c.pool], players: c.n })),
    items: rows.map((r, i) => ({ place: i + 1, name: r.public_name ?? null, title: titles[i], rating: Math.round(r.rating), peak: r.peak == null ? null : Math.round(r.peak),
      deviation: Math.round(r.deviation), games: r.games, provisional: isProvisional(r as { deviation: number }) })) });
}

/** Your rating history and rated games: needs the Rating history feature. */
export async function history(req: Request, env: Env) {
  const id = await authAccount(req, env);
  const st = await state(env, id);
  if (!st.owned.includes('feature-history')) throw new ApiError(409, 'feature_locked', 'Your rating history needs the Rating history feature from the shop.');
  const rows = (await env.DB.prepare(`SELECT h.game_id, h.before, h.after, h.opponent, h.score, h.at, h.pool, h.deviation, g.variant, g.white_account = ?1 white,
      CASE WHEN g.white_account = ?1 THEN g.black_name ELSE g.white_name END opponent_name,
      (SELECT COALESCE(SUM(points),0) FROM reward_ledger WHERE account_id=?1 AND ref=g.id AND kind IN ('game_stake','game_payout','game_refund')) points
    FROM rating_history h JOIN play_games g ON g.id = h.game_id WHERE h.account_id = ?1 ORDER BY h.at DESC LIMIT 200`).bind(id).all<Row>()).results;
  return json({ rating: st.rating, items: rows.map(r => ({ gameId: r.game_id, variant: r.variant, pool: r.pool, deviation: r.deviation == null ? null : Math.round(r.deviation), color: r.white ? 'white' : 'black', opponent: r.opponent_name ?? null,
    opponentRating: Math.round(r.opponent), score: r.score, before: Math.round(r.before), after: Math.round(r.after), points: r.points, at: r.at })) });
}

export async function getGame(req: Request, env: Env, id: string) {
  rateLimit(`play-read:${ip(req)}`, 240);
  const g = await settle(env, await flagIfLate(env, await load(env, id)));
  return json(view(g, await seatOf(req, g)));
}

export async function move(req: Request, env: Env, id: string) {
  checkOrigin(req);
  const { uci, ply, client } = await readBody(req, playMoveInput);
  let g = await flagIfLate(env, await load(env, id));
  const seat = await seatOf(req, g);
  if (!seat) throw new ApiError(403, 'not_a_player', 'Only the players of this game can move.');
  rateLimit(`play-move:${id}:${seat}`, 120);
  await settle(env, g);
  if (g.status !== 'active') throw new ApiError(409, 'not_active', g.status === 'open' ? 'Wait for an opponent to join.' : 'This game is over.');
  const fens: string[] = JSON.parse(g.fens), moves: string[] = JSON.parse(g.moves);
  if (ply !== moves.length) throw new ApiError(409, 'stale', 'The game has moved on; reload it.');
  const fen = fens[fens.length - 1]!;
  if (sideToMove(fen) !== seat) throw new ApiError(409, 'not_your_turn', 'It is not your turn.');
  const next = play(g.variant, fen, uci);
  if (!next) throw new ApiError(422, 'illegal_move', `${uci} is not a legal move here.`);
  const now = Date.now(), c = clocks(g, now);
  const left = g.initial_ms ? c[seat] + g.increment_ms : 0;
  fens.push(next); moves.push(uci);
  // Fair play: the think time by the server's clock (from the end of the previous move, or the start of the game), and the page's report.
  const times: (number | null)[] = JSON.parse(g.times ?? '[]'), signals: unknown[] = JSON.parse(g.signals ?? '[]');
  while (times.length < ply) times.push(null);
  while (signals.length < ply) signals.push(null);
  times.push(g.turn_started_at ? Math.max(0, now - g.turn_started_at) : null); signals.push(client ?? null);
  const end = gameEnd(g.variant, fens);
  const r = await env.DB.prepare(`UPDATE play_games SET fens=?, moves=?, ${seat}_ms=?, turn_started_at=?, draw_offer=NULL, status=?, result=?, reason=?, updated_at=?, times=?, signals=?
    WHERE id=? AND status='active' AND json_array_length(moves)=?`)
    .bind(JSON.stringify(fens), JSON.stringify(moves), g.initial_ms ? left : g[`${seat}_ms`], now, end ? 'finished' : 'active', end?.result ?? null, end?.reason ?? null, now,
      JSON.stringify(times.slice(0, ply + 1)), JSON.stringify(signals.slice(0, ply + 1)), id, ply).run();
  if (r.meta.changes !== 1) throw new ApiError(409, 'stale', 'The game has moved on; reload it.');
  g = await settle(env, await load(env, id));
  return json(view(g, seat));
}

async function seated(req: Request, env: Env, id: string) {
  checkOrigin(req);
  const g = await flagIfLate(env, await load(env, id));
  const seat = await seatOf(req, g);
  if (!seat) throw new ApiError(403, 'not_a_player', 'Only the players of this game can do that.');
  return { g, seat };
}

export async function resign(req: Request, env: Env, id: string) {
  const { g, seat } = await seated(req, env, id);
  if (g.status === 'open') {
    await env.DB.prepare("UPDATE play_games SET status='aborted', reason='cancelled', updated_at=? WHERE id=? AND status='open'").bind(Date.now(), id).run();
  } else {
    if (g.status !== 'active') throw new ApiError(409, 'not_active', 'This game is over.');
    const early = JSON.parse(g.moves).length < 2;
    await env.DB.prepare("UPDATE play_games SET status=?, result=?, reason=?, updated_at=? WHERE id=? AND status='active'")
      .bind(early ? 'aborted' : 'finished', early ? null : seat === 'white' ? '0-1' : '1-0', early ? 'aborted before both sides moved' : `${seat} resigned`, Date.now(), id).run();
  }
  const after = await settle(env, await load(env, id));
  return json(view(after, seat));
}

export async function draw(req: Request, env: Env, id: string) {
  const { action } = await readBody(req, playDrawInput);
  const { g, seat } = await seated(req, env, id);
  if (g.status !== 'active') throw new ApiError(409, 'not_active', 'This game is not being played.');
  const other = seat === 'white' ? 'black' : 'white';
  if (action === 'offer') await env.DB.prepare('UPDATE play_games SET draw_offer=?, updated_at=? WHERE id=?').bind(seat, Date.now(), id).run();
  else if (g.draw_offer !== other) throw new ApiError(409, 'no_offer', 'There is no draw offer to answer.');
  else if (action === 'accept') await env.DB.prepare("UPDATE play_games SET status='finished', result='1/2-1/2', reason='draw agreed', draw_offer=NULL, updated_at=? WHERE id=? AND status='active'").bind(Date.now(), id).run();
  else await env.DB.prepare('UPDATE play_games SET draw_offer=NULL, updated_at=? WHERE id=?').bind(Date.now(), id).run();
  const after = await settle(env, await load(env, id));
  return json(view(after, seat));
}

/** Minute job: open games nobody joined are withdrawn after 2 hours; games nobody touched for a day end. */
export async function sweep(env: Env) {
  const now = Date.now();
  // Rated games first: a player who stops moving loses on time (not "abandoned", which would return the stakes), then every
  // ended rated game is settled.
  const rated = (await env.DB.prepare("SELECT * FROM play_games WHERE rated = 1 AND settled=0 AND status IN ('active','finished','aborted') ORDER BY updated_at LIMIT 100").all<Row>()).results;
  for (const g of rated) await settle(env, await flagIfLate(env, g));
  await env.DB.batch([
    env.DB.prepare("UPDATE play_games SET status='aborted', reason='nobody joined', updated_at=? WHERE status='open' AND created_at < ?").bind(now, now - OPEN_TTL_MS),
    env.DB.prepare("UPDATE play_games SET status='aborted', reason='abandoned', updated_at=? WHERE status='active' AND updated_at < ?").bind(now, now - IDLE_TTL_MS),
  ]);
}

/**
 * The Opening explorer feature: the openings of your rated games, as White and as Black, by the first moves played: how often
 * and how you scored. Lines are the first 2, 4 and 6 plies, so a repertoire can be read from the top down.
 */
export async function openings(req: Request, env: Env) {
  const id = await authAccount(req, env);
  const st = await state(env, id);
  if (!st.owned.includes('feature-openings')) throw new ApiError(409, 'feature_locked', 'The opening explorer needs the Opening explorer feature from the shop.');
  const rows = (await env.DB.prepare(`SELECT moves, result, white_account = ?1 white FROM play_games
    WHERE rated=1 AND status='finished' AND variant='standard' AND (white_account=?1 OR black_account=?1) ORDER BY updated_at DESC LIMIT 1000`).bind(id).all<Row>()).results;
  const out = { white: new Map<string, { games: number; score: number }>(), black: new Map<string, { games: number; score: number }>() };
  for (const r of rows) {
    const moves: string[] = JSON.parse(r.moves), side = r.white ? 'white' : 'black';
    const score = r.result === '1/2-1/2' ? 0.5 : (r.result === '1-0') === !!r.white ? 1 : 0;
    for (const n of [2, 4, 6]) {
      if (moves.length < n) break;
      const k = moves.slice(0, n).join(' ');
      const e = out[side].get(k) ?? { games: 0, score: 0 };
      e.games++; e.score += score; out[side].set(k, e);
    }
  }
  const list = (m: Map<string, { games: number; score: number }>) => [...m].map(([line, e]) => ({ line, plies: line.split(' ').length, games: e.games, score: Math.round(e.score / e.games * 1000) / 10 }))
    .sort((a, b) => a.line.localeCompare(b.line));
  return json({ games: rows.length, white: list(out.white), black: list(out.black) });
}

/**
 * A player reports the opponent of a game that has ended. Stored once per seat; the reported account's case is opened for
 * a person to look at (a report is a request for review, not evidence), and the game is analysed first in the next run.
 */
export async function report(req: Request, env: Env, id: string) {
  const { g, seat } = await seated(req, env, id);
  const { reason } = await readBody(req, playReportInput);
  if (g.status !== 'finished' && g.status !== 'aborted') throw new ApiError(409, 'not_over', 'A game can be reported once it has ended.');
  const opp = seat === 'white' ? g.black_account : g.white_account;
  if (!opp) throw new ApiError(409, 'no_account', 'The other player played without a reward key, so there is no account to review.');
  const mine = seat === 'white' ? g.white_account : g.black_account;
  const done = await env.DB.prepare('INSERT OR IGNORE INTO fairplay_flags(game_id,seat,reporter_account,reported_account,reason,at) VALUES(?,?,?,?,?,?)')
    .bind(id, seat, mine ?? null, opp, reason, Date.now()).run();
  if (!done.meta.changes) throw new ApiError(409, 'already_reported', 'You have already reported this game.');
  await fpRecompute(env, opp);
  return json({ reported: true }, 201);
}
