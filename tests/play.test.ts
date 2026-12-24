// Online games through the real server: seats, turns, rules checked on the server, fog of war hidden per player, clocks, draws.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';
import { afterGame } from '../src/shared/rating.ts';
import { newRewardKey } from '../src/shared/rewards.ts';

let dir: string, srv: any;
beforeAll(async () => { dir = newState(); migrate(dir); srv = await start(dir, 8960, { ...SECRETS, ENVIRONMENT: 'development', PLAY_CREATE_PER_MINUTE: '100' }); }, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

async function call(path: string, body?: object, token?: string) {
  const res = await fetch(`${srv.url}/api${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { origin: srv.url, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  return { status: res.status, body: (await res.json()) as any };
}
async function pair(variant: string, extra: object = {}) {
  const a = (await call('/play/games', { variant, color: 'white', name: 'Ada', ...extra })).body;
  const b = (await call(`/play/games/${a.id}/join`, { name: 'Bo' })).body;
  return { id: a.id as string, w: a.token as string, b: b.token as string };
}
const mv = (g: { id: string }, token: string, uci: string, ply: number) => call(`/play/games/${g.id}/move`, { uci, ply }, token);

describe('online play', () => {
  it('lists open games, seats two players, and plays a game to checkmate with every move checked', async () => {
    const made = await call('/play/games', { variant: 'standard', color: 'white', name: 'Ada', minutes: 0 });
    expect(made.status).toBe(201);
    expect(made.body.token).toMatch(/^ucrn_pg_/);
    expect((await call('/play/games')).body.items).toEqual([expect.objectContaining({ id: made.body.id, variant: 'standard', host: 'Ada', hostColor: 'white' })]);
    expect((await mv(made.body, made.body.token, 'e2e4', 0)).body.error.code).toBe('not_active');
    const joined = await call(`/play/games/${made.body.id}/join`, { name: 'Bo' });
    expect(joined.body.seat).toBe('black');
    expect((await call(`/play/games/${made.body.id}/join`, {})).status).toBe(409);
    expect((await call('/play/games')).body.items).toEqual([]);
    const g = { id: made.body.id }, w = made.body.token, b = joined.body.token;
    expect((await mv(g, b, 'e7e5', 0)).body.error.code).toBe('not_your_turn');
    expect((await mv(g, w, 'e2e5', 0)).body.error.code).toBe('illegal_move');
    expect((await call(`/play/games/${g.id}/move`, { uci: 'f2f3', ply: 0 })).status).toBe(403); // no seat token
    expect((await mv(g, w, 'f2f3', 0)).body.turn).toBe('black');
    expect((await mv(g, w, 'f2f4', 0)).body.error.code).toBe('stale');
    await mv(g, b, 'e7e5', 1); await mv(g, w, 'g2g4', 2);
    const end = await mv(g, b, 'd8h4', 3);
    expect(end.body).toMatchObject({ status: 'finished', result: '0-1', reason: 'checkmate', moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'] });
    expect((await mv(g, w, 'a2a3', 4)).body.error.code).toBe('not_active');
    const seen = (await call(`/play/games/${g.id}`)).body;
    expect(seen).toMatchObject({ you: null, result: '0-1', white: { name: 'Ada' }, black: { name: 'Bo' } });
  });

  it('shows each fog-of-war player only their side, hides the other side’s moves, and spectators see no board', async () => {
    const g = await pair('fog', { minutes: 0 });
    await mv(g, g.w, 'e2e4', 0); await mv(g, g.b, 'd7d5', 1); await mv(g, g.w, 'g1f3', 2); await mv(g, g.b, 'h7h6', 3);
    const white = (await call(`/play/games/${g.id}`, undefined, g.w)).body;
    expect(white.fen.split(' ')[0]).toBe('8/8/8/3p4/4P3/5N2/PPPP1PPP/RNBQKB1R'); // only the pawn White's e-pawn could take is seen
    expect(white.moves).toEqual(['e2e4', null, 'g1f3', null]);
    expect(white.lastMove).toBeNull();
    expect(white.visible).toContain('d5');
    const black = (await call(`/play/games/${g.id}`, undefined, g.b)).body;
    expect(black.moves).toEqual([null, 'd7d5', null, 'h7h6']);
    expect(black.fen.split(' ')[0]).not.toContain('N');
    const crowd = (await call(`/play/games/${g.id}`)).body;
    expect(crowd).toMatchObject({ fen: null, startFen: null, moves: [null, null, null, null] });
    // There is no check in fog: the king can be taken.
    await mv(g, g.w, 'f1b5', 4); await mv(g, g.b, 'a7a6', 5);
    const end = await mv(g, g.w, 'b5e8', 6);
    expect(end.body).toMatchObject({ status: 'finished', result: '1-0', reason: 'king captured' });
    expect((await call(`/play/games/${g.id}`)).body.moves).toEqual(['e2e4', 'd7d5', 'g1f3', 'h7h6', 'f1b5', 'a7a6', 'b5e8']);
  });

  it('runs clocks with increment and ends the game when one runs out', async () => {
    const g = await pair('atomic', { minutes: 0.02, incrementSeconds: 0 }); // 1.2 seconds each
    const after = (await mv(g, g.w, 'e2e4', 0)).body;
    expect(after.white.ms).toBeGreaterThan(500);
    await new Promise(r => setTimeout(r, 1500));
    const late = (await call(`/play/games/${g.id}`)).body;
    expect(late).toMatchObject({ status: 'finished', result: '1-0', reason: 'time out' });
    expect(late.black.ms).toBe(0);
  });

  it('agrees draws, resigns, and aborts a game before both sides have moved', async () => {
    const g = await pair('crazyhouse', { minutes: 0 });
    expect((await call(`/play/games/${g.id}/draw`, { action: 'accept' }, g.b)).body.error.code).toBe('no_offer');
    expect((await call(`/play/games/${g.id}/draw`, { action: 'offer' }, g.w)).body.drawOffer).toBe('white');
    expect((await call(`/play/games/${g.id}/draw`, { action: 'accept' }, g.b)).body).toMatchObject({ status: 'finished', result: '1/2-1/2', reason: 'draw agreed' });
    const h = await pair('kingofthehill', { minutes: 0 });
    expect((await call(`/play/games/${h.id}/resign`, {}, h.w)).body).toMatchObject({ status: 'aborted', result: null });
    const k = await pair('threecheck', { minutes: 0 });
    await mv(k, k.w, 'e2e4', 0); await mv(k, k.b, 'e7e5', 1);
    expect((await call(`/play/games/${k.id}/resign`, {}, k.b)).body).toMatchObject({ status: 'finished', result: '1-0', reason: 'black resigned' });
    expect((await call('/play/games', { variant: 'chess960', position960: 960 })).status).toBe(422);
    const c = await call('/play/games', { variant: 'chess960', position960: 0, color: 'black' });
    expect((await call(`/play/games/${c.body.id}`, undefined, c.body.token)).body.fen.split(' ')[0]).toBe('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR');
  });

  it('rated games: both stakes are taken at the start, the winner takes both, a draw returns them, and points never count toward rank', async () => {
    const rich = async (points: number) => {
      const key = newRewardKey();
      await call('/rewards/me', {}, key);
      const acct = sql(dir, 'SELECT id FROM reward_accounts ORDER BY created_at DESC, rowid DESC LIMIT 1')[0].results[0].id;
      if (points) sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${acct}','patch_passed',${points},'grant-${acct}',0)`);
      return key;
    };
    const me = async (key: string) => (await call('/rewards/me', {}, key)).body;
    const ada = await rich(100), bo = await rich(30), poor = await rich(5);

    expect((await call('/play/games', { variant: 'standard', stake: 25, minutes: 0, rewardKey: ada })).status).toBe(422); // no clock
    expect((await call('/play/games', { variant: 'standard', stake: 25 })).status).toBe(422); // no key
    expect((await call('/play/games', { variant: 'standard', stake: 500, rewardKey: ada })).status).toBe(422); // not an allowed stake
    const made = (await call('/play/games', { variant: 'standard', color: 'white', stake: 25, rewardKey: ada })).body;
    expect((await call('/play/games')).body.items.find((i: any) => i.id === made.id).stake).toBe(25);
    expect((await call(`/play/games/${made.id}/join`, {})).status).toBe(422);
    expect((await call(`/play/games/${made.id}/join`, { rewardKey: ada })).body.error.code).toBe('same_account');
    expect((await call(`/play/games/${made.id}/join`, { rewardKey: poor })).body.error.code).toBe('not_enough_points');
    const joined = (await call(`/play/games/${made.id}/join`, { rewardKey: bo })).body;
    expect(joined.seat).toBe('black');
    expect((await me(ada)).balance).toBe(75); expect((await me(bo)).balance).toBe(5); // both stakes held while the game runs

    const g = { id: made.id };
    await mv(g, made.token, 'f2f3', 0); await mv(g, joined.token, 'e7e5', 1); await mv(g, made.token, 'g2g4', 2);
    expect((await mv(g, joined.token, 'd8h4', 3)).body).toMatchObject({ result: '0-1', stake: 25 });
    const winner = await me(bo), loser = await me(ada);
    expect(winner).toMatchObject({ balance: 55, fromRatedGames: 25, lifetime: 30 }); // +25 net; the rank does not move
    expect(loser).toMatchObject({ balance: 75, fromRatedGames: -25, lifetime: 100 });
    // Equal ratings, so equal shares; and two new players, so one game moves both ratings a long way. A best rating waits until
    // the rating has settled.
    expect(winner.rating).toMatchObject({ value: 1662, games: 1, peak: 1500, provisional: true, pool: 'chess', pools: [{ pool: 'chess', games: 1, peak: null, provisional: true }] });
    expect(loser.rating).toMatchObject({ value: 1338, games: 1, peak: 1500 });
    await call(`/play/games/${g.id}`); // settling again changes nothing
    expect((await me(bo)).balance).toBe(55);

    const d = (await call('/play/games', { variant: 'standard', color: 'white', stake: 10, rewardKey: ada })).body;
    const dj = (await call(`/play/games/${d.id}/join`, { rewardKey: bo })).body;
    await mv(d, d.token, 'e2e4', 0); await mv(d, dj.token, 'e7e5', 1);
    await call(`/play/games/${d.id}/draw`, { action: 'offer' }, d.token);
    const acc = await call(`/play/games/${d.id}/draw`, { action: 'accept' }, dj.token);
    expect(acc.body.result, JSON.stringify(acc.body)).toBe('1/2-1/2');
    // Now Ada (1338) is the underdog: she put in 5 of the 20-point pot and Bo 15. A draw splits the pot, so she gains 5.
    expect(acc.body.white).toMatchObject({ rating: 1338, stake: 5, provisional: true }); expect(acc.body.black).toMatchObject({ rating: 1662, stake: 15 });
    expect(acc.body.white.delta).toBeGreaterThan(20); expect(acc.body.black.delta).toBeCloseTo(-acc.body.white.delta, 1);
    expect((await me(ada)).balance).toBe(80); expect((await me(bo)).balance).toBe(50);

    const ab = (await call('/play/games', { variant: 'standard', color: 'white', stake: 10, rewardKey: ada })).body;
    await call(`/play/games/${ab.id}/join`, { rewardKey: bo });
    expect((await call(`/play/games/${ab.id}/resign`, {}, ab.token)).body.status).toBe('aborted'); // before both sides moved
    expect((await me(ada)).balance).toBe(80); expect((await me(bo)).balance).toBe(50);
    expect((await me(ada)).rating.games).toBe(2); // an aborted game does not count
  }, 60_000);

  it('settles a finished game once under simultaneous reads, and keeps a rating for each variant', async () => {
    const [cy, di] = [newRewardKey(), newRewardKey()];
    const me = async (key: string) => (await call('/rewards/me', {}, key)).body;
    await me(cy); await me(di);
    const finish = async (variant: string) => {
      const g = (await call('/play/games', { variant, color: 'white', rated: true, rewardKey: cy })).body;
      const j = (await call(`/play/games/${g.id}/join`, { rewardKey: di })).body;
      const legal = (await call(`/play/games/${g.id}`, undefined, g.token)).body.legal as string[];
      await mv(g, g.token, legal[0]!, 0);
      const reply = (await call(`/play/games/${g.id}`, undefined, j.token)).body.legal as string[];
      await mv(g, j.token, reply[0]!, 1);
      // End it in the database, so that the first readers all find it unsettled at once.
      sql(dir, `UPDATE play_games SET status='finished', result='1-0', reason='test', updated_at=${Date.now()} WHERE id='${g.id}'`);
      const seen = await Promise.all(Array.from({ length: 6 }, () => call(`/play/games/${g.id}`)));
      expect(seen.map(r => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
      return g.id as string;
    };
    const first = await finish('standard'), second = await finish('atomic');
    for (const id of [first, second]) expect(sql(dir, `SELECT COUNT(*) n FROM rating_history WHERE game_id='${id}'`)[0].results[0].n).toBe(2);
    const c = (await me(cy)).rating, d = (await me(di)).rating;
    expect(c.games).toBe(2); expect(c.pools.map((p: any) => [p.pool, p.games])).toEqual(expect.arrayContaining([['chess', 1], ['atomic', 1]]));
    // Both were still provisional in chess, so atomic began at 1500 too: the same two changes.
    expect(c.pools[0].rating).toBeCloseTo(c.pools[1].rating, 0); expect(d.pools[0].rating).toBeCloseTo(3000 - c.pools[0].rating, 0);
    const list = (await call('/play/ratings?pool=atomic')).body;
    expect(list).toMatchObject({ pool: 'atomic', items: [{ provisional: true, games: 1, peak: null }, { provisional: true, games: 1 }] });
    expect(list.items[0].rating).toBeGreaterThan(list.items[1].rating);
    expect(list.pools.find((p: any) => p.id === 'atomic')).toMatchObject({ name: 'Atomic', players: 2 });
    expect((await call('/play/ratings?pool=checkers')).status).toBe(422);
  }, 60_000);

  it('rated games are fair by rating: the favourite risks more and wins less, opponents can be limited by rating, and quick match pairs the closest', async () => {
    const player = async (points: number, rating: number) => {
      const key = newRewardKey();
      await call('/rewards/me', {}, key);
      const acct = sql(dir, 'SELECT id FROM reward_accounts ORDER BY created_at DESC, rowid DESC LIMIT 1')[0].results[0].id;
      sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${acct}','patch_passed',${points},'grant-${acct}',0); UPDATE reward_accounts SET rating=${rating}, peak_rating=${rating}, rated_games=30 WHERE id='${acct}';
        INSERT INTO player_ratings VALUES('${acct}','chess',${rating},60,0.06,${rating},30,${Date.now()})`);
      return { key, acct };
    };
    const me = async (key: string) => (await call('/rewards/me', {}, key)).body;
    const strong = await player(1000, 1900), weak = await player(1000, 1500), near = await player(1000, 1880);

    // 400 apart, both settled: the favourite expects 0.90 of the pot. Stake 50, pot 100: 90 against 10.
    const g = (await call('/play/games', { variant: 'standard', color: 'white', stake: 50, rewardKey: strong.key, name: 'Stro' })).body;
    expect((await call('/play/games')).body.items.find((i: any) => i.id === g.id)).toMatchObject({ rated: true, hostRating: 1900, hostDeviation: 60 });
    const j = (await call(`/play/games/${g.id}/join`, { rewardKey: weak.key, name: 'Wea' })).body;
    expect((await me(strong.key)).balance).toBe(910); expect((await me(weak.key)).balance).toBe(990);
    // The underdog wins: takes the whole pot, +90; the favourite loses 90. The ratings move by what the game showed.
    await mv(g, g.token, 'f2f3', 0); await mv(g, j.token, 'e7e5', 1); await mv(g, g.token, 'g2g4', 2);
    const end = (await mv(g, j.token, 'd8h4', 3)).body;
    expect(end.white).toMatchObject({ stake: 90, rating: 1900, provisional: false }); expect(end.black).toMatchObject({ stake: 10, rating: 1500 });
    const change = afterGame({ rating: 1500, deviation: 60, volatility: 0.06, at: null }, { rating: 1900, deviation: 60, volatility: 0.06, at: null }, 1, 0).rating - 1500;
    expect(change).toBeGreaterThan(15); expect(end.white.delta).toBeCloseTo(-change, 1); expect(end.black.delta).toBeCloseTo(change, 1);
    expect((await me(strong.key)).balance).toBe(910); expect((await me(weak.key)).balance).toBe(1090);
    expect((await me(weak.key)).rating.value).toBe(Math.round(1500 + change));

    // A host can refuse opponents outside a rating gap.
    const picky = (await call('/play/games', { variant: 'standard', rated: true, maxRatingGap: 100, rewardKey: strong.key })).body;
    expect((await call(`/play/games/${picky.id}/join`, { rewardKey: weak.key })).body.error.code).toBe('rating_gap');
    expect((await call('/play/games', { variant: 'standard', rated: true, minutes: 0, rewardKey: strong.key })).status).toBe(422);

    // Quick match: the weak player finds nobody within range of a 1500-ish rating (the picky host is 1881) and opens a game;
    // the near player is matched to the picky host, the closest within both limits.
    const q1 = (await call('/play/quick', { variant: 'standard', minutes: 5, incrementSeconds: 3, rewardKey: weak.key })).body;
    expect(q1.matched).toBe(false);
    const q2 = (await call('/play/quick', { variant: 'standard', minutes: 5, incrementSeconds: 3, rewardKey: near.key })).body;
    expect(q2).toMatchObject({ matched: true, id: picky.id });

    // The rating list, by the names last played under.
    const list = (await call('/play/ratings')).body.items;
    expect(list.find((x: any) => x.name === 'Stro')).toMatchObject({ rating: Math.round(1900 - change), games: 31, provisional: false });

    // Rating history is a feature: refused until bought.
    expect((await call('/play/history', {}, weak.key)).body.error.code).toBe('feature_locked');
    expect((await call('/rewards/buy', { itemId: 'feature-history' }, weak.key)).status).toBe(409); // 1090 points; it costs more
    sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${weak.acct}','patch_passed',5000,'more-${weak.acct}',0)`);
    expect((await call('/rewards/buy', { itemId: 'feature-history' }, weak.key)).status).toBe(200);
    const h = (await call('/play/history', {}, weak.key)).body;
    expect(h.items[0]).toMatchObject({ gameId: g.id, color: 'black', opponent: 'Stro', opponentRating: 1900, score: 1, before: 1500, after: Math.round(1500 + change), points: 90, pool: 'chess' });

    // A worn title shows on the seat in later games; a title you do not own cannot be worn.
    const eq = (title: string) => call('/rewards/equip', { board: 'board-classic', pieces: 'pieces-classic', mods: [], title }, weak.key);
    expect((await eq('title-patron')).body.error.code).toBe('not_owned');
    expect((await call('/rewards/buy', { itemId: 'title-patron' }, weak.key)).status).toBe(200);
    expect((await eq('title-patron')).body.equipped.title).toBe('title-patron');
    expect((await call('/rewards/buy', { itemId: 'title-site-master' }, weak.key)).body.error.code).toBe('earned_only');
    const t = (await call('/play/games', { variant: 'standard', color: 'black', rewardKey: weak.key })).body;
    expect((await call(`/play/games/${t.id}`)).body.black.title).toBe('Patron');
    // Board designer: own colours only with the feature; a title survives an equip that leaves it out.
    const colors = { light: '#ffeedd', dark: '#335577' };
    const paint = () => call('/rewards/equip', { board: 'board-classic', pieces: 'pieces-classic', mods: [], colors }, weak.key);
    expect((await paint()).body.error.code).toBe('not_owned');
    sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${weak.acct}','patch_passed',5000,'paint-${weak.acct}',0)`);
    expect((await call('/rewards/buy', { itemId: 'feature-designer' }, weak.key)).status).toBe(200);
    expect((await paint()).body.equipped).toMatchObject({ colors, title: 'title-patron' });
    expect((await call('/rewards/equip', { board: 'board-classic', pieces: 'pieces-classic', mods: [], colors: { light: 'red', dark: '#000000' } }, weak.key)).status).toBe(422);
  }, 90_000);
});
