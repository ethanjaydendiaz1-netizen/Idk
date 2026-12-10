// Games between people (Play page, "Online"). Anonymous: creating or joining a game returns a seat token that the browser keeps;
// only its hash is stored. Every move is checked with the shared rules (src/shared/variants.ts) and applied with a conditional
// update on the ply, so two requests cannot both move. In fog of war each player is sent only what their side can see, and
// spectators see nothing of the board until the game ends.
//
// Rated games (stake > 0): both players give a reward key. When the second player joins, both stakes are taken in the same
// transaction that starts the game, and only if both can cover them. When the game ends the winner is paid both stakes; a draw or
// an aborted game returns them. Settling is idempotent (one ledger entry per account, kind and game), so it can run on every read.
import { playCreateInput, playDrawInput, playJoinInput, playMoveInput } from '../shared/schemas.ts';
import { fogView, gameEnd, legalMoves, play, sideToMove, startFen, type VariantId } from '../shared/variants.ts';
import { checkOrigin } from './auth.ts';
import { ApiError, json, newId, rateLimit, readBody, sha256, type Env } from './http.ts';
import { accountFor, balanceSql } from './rewards.ts';

type Row = Record<string, any>;
const MAX_OPEN = 200;
const OPEN_TTL_MS = 2 * 3600_000, IDLE_TTL_MS = 24 * 3600_000;
const ip = (req: Request) => req.headers.get('cf-connecting-ip') ?? 'local';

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
 * Pays out or returns the stakes of a rated game that has ended. Safe to call any number of times: each ledger entry is unique per
 * account, kind and game, and nothing is paid for a stake that was never taken.
 */
async function settle(env: Env, g: Row): Promise<void> {
  if (!g.stake || g.settled || (g.status !== 'finished' && g.status !== 'aborted')) return;
  const staked = (p: number) => `EXISTS (SELECT 1 FROM reward_ledger WHERE account_id=?${p} AND kind='game_stake' AND ref=?3)`;
  const now = Date.now(), w = g.white_account, b = g.black_account;
  const both = `${staked(1)} AND ${staked(2)}`;
  const stmts = g.status === 'finished' && g.result !== '1/2-1/2'
    ? [env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ${g.result === '1-0' ? '?1' : '?2'},'game_payout',?4,?3,?5 WHERE ${both}`).bind(w, b, g.id, 2 * g.stake, now)]
    : [1, 2].map(p => env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?${p},'game_refund',?4,?3,?5 WHERE ${staked(p)}`).bind(w, b, g.id, g.stake, now));
  await env.DB.batch([...stmts, env.DB.prepare('UPDATE play_games SET settled=1 WHERE id=?').bind(g.id)]);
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

function view(g: Row, seat: 'white' | 'black' | null) {
  const fens: string[] = JSON.parse(g.fens), moves: string[] = JSON.parse(g.moves);
  const fen = fens[fens.length - 1]!, c = clocks(g);
  const over = g.status === 'finished' || g.status === 'aborted';
  const fog = g.variant === 'fog' && !over;
  // In fog, a player sees their own moves and the board their side sees; the other side's moves are hidden until the end.
  const shown = fog ? (seat ? fogView(fen, seat) : null) : { fen, visible: null as string[] | null };
  const moveList = fog ? moves.map((m, i) => ((i % 2 === 0 ? 'white' : 'black') === seat ? m : null)) : moves;
  return {
    id: g.id, variant: g.variant as VariantId, status: g.status, result: g.result, reason: g.reason, you: seat, stake: g.stake ?? 0,
    white: { name: g.white_name, joined: !!g.white_hash, ms: g.initial_ms ? Math.max(0, c.white) : null },
    black: { name: g.black_name, joined: !!g.black_hash, ms: g.initial_ms ? Math.max(0, c.black) : null },
    clock: g.initial_ms ? { initialMs: g.initial_ms, incrementMs: g.increment_ms } : null,
    turn: c.turn, ply: moves.length, fen: shown?.fen ?? null, visible: shown?.visible ?? null, startFen: fog ? null : g.start_fen, moves: moveList,
    lastMove: fog ? null : moves[moves.length - 1] ?? null, drawOffer: g.draw_offer,
    legal: seat && g.status === 'active' && c.turn === seat ? legalMoves(g.variant, fen) : [],
    createdAt: g.created_at, updatedAt: g.updated_at,
  };
}

export async function createGame(req: Request, env: Env) {
  checkOrigin(req);
  rateLimit(`play-create:${ip(req)}`, env.ENVIRONMENT === 'development' && env.PLAY_CREATE_PER_MINUTE ? Number(env.PLAY_CREATE_PER_MINUTE) : 10);
  const input = await readBody(req, playCreateInput);
  const open = await env.DB.prepare("SELECT COUNT(*) n FROM play_games WHERE status='open'").first<{ n: number }>();
  if ((open?.n ?? 0) >= MAX_OPEN) throw new ApiError(503, 'lobby_full', 'Too many games are waiting for an opponent. Join one, or try again later.');
  const seat = input.color === 'random' ? (crypto.getRandomValues(new Uint8Array(1))[0]! & 1 ? 'white' : 'black') : input.color;
  const token = seatToken(), id = newId('pg'), now = Date.now(), ms = Math.round(input.minutes * 60_000);
  const fen = startFen(input.variant, input.position960);
  let account: string | null = null;
  if (input.stake > 0) {
    account = await accountFor(env, input.rewardKey!);
    const b = await env.DB.prepare(`SELECT ${balanceSql(1)} b`).bind(account).first<{ b: number }>();
    if ((b?.b ?? 0) < input.stake) throw new ApiError(409, 'not_enough_points', `A ${input.stake}-point game needs ${input.stake} points; you have ${b?.b ?? 0}.`);
  }
  await env.DB.prepare(`INSERT INTO play_games(id,variant,start_fen,fens,moves,white_hash,black_hash,white_name,black_name,status,initial_ms,increment_ms,white_ms,black_ms,listed,created_at,updated_at,stake,white_account,black_account)
    VALUES(?,?,?,?,'[]',?,?,?,?,'open',?,?,?,?,?,?,?,?,?,?)`).bind(id, input.variant, fen, JSON.stringify([fen]),
    seat === 'white' ? await sha256(token) : null, seat === 'black' ? await sha256(token) : null,
    seat === 'white' ? input.name ?? null : null, seat === 'black' ? input.name ?? null : null,
    ms, input.incrementSeconds * 1000, ms, ms, input.listed ? 1 : 0, now, now, input.stake, seat === 'white' ? account : null, seat === 'black' ? account : null).run();
  return json({ id, seat, token }, 201);
}

export async function lobby(env: Env) {
  const rows = (await env.DB.prepare(`SELECT id, variant, white_name, black_name, white_hash IS NOT NULL white_taken, initial_ms, increment_ms, created_at, stake
    FROM play_games WHERE status='open' AND listed=1 AND created_at > ? ORDER BY created_at DESC LIMIT 50`).bind(Date.now() - OPEN_TTL_MS).all<Row>()).results;
  const active = await env.DB.prepare("SELECT COUNT(*) n FROM play_games WHERE status='active'").first<{ n: number }>();
  return json({ items: rows.map(r => ({ id: r.id, variant: r.variant, host: (r.white_taken ? r.white_name : r.black_name) ?? null, hostColor: r.white_taken ? 'white' : 'black',
    minutes: r.initial_ms / 60_000, incrementSeconds: r.increment_ms / 1000, stake: r.stake, createdAt: r.created_at })), active: active?.n ?? 0 });
}

export async function joinGame(req: Request, env: Env, id: string) {
  checkOrigin(req);
  rateLimit(`play-join:${ip(req)}`, 20);
  const { name, rewardKey } = await readBody(req, playJoinInput);
  const g = await load(env, id);
  if (g.status !== 'open') throw new ApiError(409, 'not_open', 'Someone has already joined this game.');
  const seat = g.white_hash ? 'black' : 'white', host = seat === 'white' ? 'black' : 'white';
  const token = seatToken(), now = Date.now(), hash = await sha256(token);
  if (!g.stake) {
    const r = await env.DB.prepare(`UPDATE play_games SET ${seat}_hash=?, ${seat}_name=?, status='active', turn_started_at=?, updated_at=? WHERE id=? AND status='open'`)
      .bind(hash, name ?? null, now, now, id).run();
    if (r.meta.changes !== 1) throw new ApiError(409, 'not_open', 'Someone has already joined this game.');
    return json({ id, seat, token });
  }
  if (!rewardKey) throw new ApiError(422, 'validation_failed', `This game is rated: each player stakes ${g.stake} points. Join with your reward key.`);
  const me = await accountFor(env, rewardKey), them = g[`${host}_account`] as string;
  if (me === them) throw new ApiError(409, 'same_account', 'Both seats of a rated game cannot use the same reward key.');
  // One transaction: take the seat only if both players can cover the stake, then take both stakes for the game that seat started.
  const started = `EXISTS (SELECT 1 FROM play_games WHERE id=?4 AND status='active' AND ${seat}_hash=?5)`;
  const [r] = await env.DB.batch([
    env.DB.prepare(`UPDATE play_games SET ${seat}_hash=?5, ${seat}_name=?6, ${seat}_account=?1, status='active', turn_started_at=?7, updated_at=?7
      WHERE id=?4 AND status='open' AND ${balanceSql(1)} >= ?3 AND ${balanceSql(2)} >= ?3`).bind(me, them, g.stake, id, hash, name ?? null, now),
    env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?1,'game_stake',-?3,?4,?7 WHERE ${started}`).bind(me, them, g.stake, id, hash, null, now),
    env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) SELECT ?2,'game_stake',-?3,?4,?7 WHERE ${started}`).bind(me, them, g.stake, id, hash, null, now),
  ]);
  if (r!.meta.changes !== 1) {
    const now2 = await load(env, id);
    if (now2.status !== 'open') throw new ApiError(409, 'not_open', 'Someone has already joined this game.');
    throw new ApiError(409, 'not_enough_points', `Both players need ${g.stake} points to start this game.`);
  }
  return json({ id, seat, token });
}

export async function getGame(req: Request, env: Env, id: string) {
  rateLimit(`play-read:${ip(req)}`, 240);
  const g = await flagIfLate(env, await load(env, id));
  await settle(env, g);
  return json(view(g, await seatOf(req, g)));
}

export async function move(req: Request, env: Env, id: string) {
  checkOrigin(req);
  const { uci, ply } = await readBody(req, playMoveInput);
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
  const end = gameEnd(g.variant, fens);
  const r = await env.DB.prepare(`UPDATE play_games SET fens=?, moves=?, ${seat}_ms=?, turn_started_at=?, draw_offer=NULL, status=?, result=?, reason=?, updated_at=?
    WHERE id=? AND status='active' AND json_array_length(moves)=?`)
    .bind(JSON.stringify(fens), JSON.stringify(moves), g.initial_ms ? left : g[`${seat}_ms`], now, end ? 'finished' : 'active', end?.result ?? null, end?.reason ?? null, now, id, ply).run();
  if (r.meta.changes !== 1) throw new ApiError(409, 'stale', 'The game has moved on; reload it.');
  g = await load(env, id);
  await settle(env, g);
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
  const after = await load(env, id);
  await settle(env, after);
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
  const after = await load(env, id);
  await settle(env, after);
  return json(view(after, seat));
}

/** Minute job: open games nobody joined are withdrawn after 2 hours; games nobody touched for a day end. */
export async function sweep(env: Env) {
  const now = Date.now();
  // Rated games first: a player who stops moving loses on time (not "abandoned", which would return the stakes), then every
  // ended rated game is settled.
  const rated = (await env.DB.prepare("SELECT * FROM play_games WHERE stake > 0 AND settled=0 AND status IN ('active','finished','aborted') ORDER BY updated_at LIMIT 100").all<Row>()).results;
  for (const g of rated) await settle(env, await flagIfLate(env, g));
  await env.DB.batch([
    env.DB.prepare("UPDATE play_games SET status='aborted', reason='nobody joined', updated_at=? WHERE status='open' AND created_at < ?").bind(now, now - OPEN_TTL_MS),
    env.DB.prepare("UPDATE play_games SET status='aborted', reason='abandoned', updated_at=? WHERE status='active' AND updated_at < ?").bind(now, now - IDLE_TTL_MS),
  ]);
}
