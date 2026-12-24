// Fair play through the real server and the real analysis command: move times and page reports are recorded, the owner's run
// analyses the finished rated game with the shipped Stockfish and uploads reports, a case opens, and closing the account returns
// its winnings and the rating its opponent lost, once.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRET, SECRETS, sql, start } from './server.mjs';
import { newRewardKey } from '../src/shared/rewards.ts';

let dir: string, srv: any;
beforeAll(async () => { dir = newState(); migrate(dir); srv = await start(dir, 8965, { ...SECRETS, ENVIRONMENT: 'development', PLAY_CREATE_PER_MINUTE: '100' }); }, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

async function call(path: string, body?: object, token?: string, cookie?: string) {
  const res = await fetch(`${srv.url}/api${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { origin: srv.url, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cookie ? { cookie } : {}) } });
  return { status: res.status, body: (await res.json()) as any };
}
const RUY = 'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6a5 b3c2 c7c5 d2d4 d8c7 b1d2 c5d4 c3d4 a5c6 d2b3 a6a5 c1e3 a5a4'.split(' ');

describe('fair play', () => {
  it('records times and page reports, analyses the game, opens a case, and closing it repays the opponent once', async () => {
    const keyWith = async (points: number) => {
      const key = newRewardKey();
      await call('/rewards/me', {}, key);
      const acct = sql(dir, 'SELECT id FROM reward_accounts ORDER BY created_at DESC, rowid DESC LIMIT 1')[0].results[0].id;
      sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${acct}','patch_passed',${points},'grant-${acct}',0)`);
      return { key, acct: acct as string };
    };
    const me = async (key: string) => (await call('/rewards/me', {}, key)).body;
    const ada = await keyWith(100), cat = await keyWith(30000);

    const g = (await call('/play/games', { variant: 'standard', color: 'white', stake: 25, rewardKey: ada.key, name: 'Ada' })).body;
    const j = (await call(`/play/games/${g.id}/join`, { rewardKey: cat.key, name: 'Cat' })).body;
    expect(j.seat).toBe('black');
    // White's page sends nothing (an old page, or a script); Black's page reports automation and script-made input on every move.
    for (let i = 0; i < RUY.length; i++) {
      const white = i % 2 === 0;
      const r = await call(`/play/games/${g.id}/move`, { uci: RUY[i], ply: i, ...(white ? {} : { client: { automation: true, untrusted: true, blurMs: 0 } }) }, white ? g.token : j.token);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    expect((await call(`/play/games/${g.id}/move`, { uci: 'a2a3', ply: 30, client: { nonsense: 1 } }, g.token)).status).toBe(422); // reports are checked
    expect((await call(`/play/games/${g.id}/resign`, {}, g.token)).body.result).toBe('0-1');
    const row = sql(dir, `SELECT times, signals, white_net, black_net FROM play_games WHERE id='${g.id}'`)[0].results[0];
    const times = JSON.parse(row.times), signals = JSON.parse(row.signals);
    expect(times).toHaveLength(30); expect(times.every((t: unknown) => typeof t === 'number' && t >= 0)).toBe(true);
    expect(signals[0]).toBeNull(); expect(signals[1]).toEqual({ automation: true, untrusted: true, blurMs: 0 });
    expect(row.white_net).toMatch(/^[0-9a-f]{16}$/); expect(row.white_net).toBe(row.black_net); // both from this machine

    // Only the administrator sees the queue.
    expect((await call('/admin/fairplay')).status).toBe(401);
    const login = await fetch(`${srv.url}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.url }, body: JSON.stringify({ secret: SECRET }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect((await call('/admin/fairplay/pending', undefined, undefined, cookie)).body.items.map((x: any) => x.id)).toEqual([g.id]);

    // The owner's analysis run: the real command. With another engine it says that the result will not be scored.
    const run = (...more: string[]) => promisify(execFile)(process.execPath, ['dist/ucrn-train.mjs', 'fairplay', '--server', srv.url, ...more], { env: { ...process.env, UCRN_ADMIN_SECRET: SECRET }, timeout: 120_000 });
    const trial = await run('--engine', 'mini', '--deep', 'nodes:300', '--shallow', 'nodes:30', '--dry-run');
    expect(trial.stderr).toContain('not scored');
    const { stdout, stderr } = await run();
    expect(stderr).not.toContain('not scored');
    expect(JSON.parse(stdout.trim().split('\n').pop()!)).toMatchObject({ analysedGames: 1 });
    expect(stderr).toContain('case open');
    expect((await call('/admin/fairplay/pending', undefined, undefined, cookie)).body.items).toEqual([]);

    const q = (await call('/admin/fairplay', undefined, undefined, cookie)).body;
    const kase = q.items.find((x: any) => x.account === cat.acct);
    expect(kase).toMatchObject({ status: 'open', name: 'Cat', reports: 1 });
    expect(kase.reasons.join(' ')).toContain('automation');
    expect(q.items.find((x: any) => x.account === ada.acct)?.status ?? 'watch').toBe('watch');

    const d = (await call(`/admin/fairplay/accounts/${cat.acct}`, undefined, undefined, cookie)).body;
    expect(d.reports).toHaveLength(1);
    expect(d.reports[0]).toMatchObject({ gameId: g.id, color: 'black', moves: 15, flags: { automation: 15, untrusted: 15, noClient: 0 } });
    expect(d.reports[0].analysed).toBeGreaterThan(0);
    expect(d.reports[0]).toMatchObject({ scored: true }); expect(d.reports[0].engine).toMatch(/^shipped:stockfish-19-lite-single .* deep nodes:10000 shallow nodes:1000$/);
    // The assessment: moves that count, what was expected of a new player, and too little play for the statistics to say anything.
    const a = d.assessment;
    expect(a).toMatchObject({ games: 1, scored: 1, moves: d.reports[0].analysed, hits: d.reports[0].matches, review: true });
    expect(a.expectedHits).toBeGreaterThan(0); expect(a.expectedHits).toBeLessThan(a.moves); expect(a.byGame).toEqual([expect.objectContaining({ id: g.id, moves: a.moves })]);
    expect(a.moves).toBeLessThan(60); expect(a.deviation).toBeGreaterThan(200); expect(a.deviation).toBeLessThan(350);
    const read = (await call(`/admin/fairplay/games/${g.id}`, undefined, undefined, cookie)).body.moves.filter((m: any) => m.best);
    expect(read.length).toBeGreaterThan(0); for (const m of read) { expect(m.chance).toBeGreaterThan(0); expect(m.chance).toBeLessThan(1); }
    // Reports from before each move's difficulty was kept are still accepted, and shown without a score.
    const stored = Object.fromEntries(sql(dir, `SELECT * FROM fairplay_reports WHERE game_id='${g.id}'`)[0].results.map((x: any) => [x.account_id === cat.acct ? 'black' : 'white', x]));
    const side = (x: any, items: number) => ({ moves: x.moves, analysed: x.analysed, matches: x.matches, hard: x.hard, hardMatches: x.hard_matches, cplSum: x.cpl_sum, accuracy: x.accuracy, timeCv: x.time_cv, timeCorr: x.time_corr,
      blurred: x.blurred, blurredMatches: x.blurred_matches, flags: JSON.parse(x.flags), perMove: JSON.parse(x.per_move).map((m: unknown[]) => m.slice(0, items)) });
    const report = (items: number) => call('/admin/fairplay/reports', { engine: stored.black.engine, items: [{ gameId: g.id, white: side(stored.white, items), black: side(stored.black, items) }] }, undefined, cookie);
    expect((await report(6)).body).toMatchObject({ stored: 2 });
    expect((await call(`/admin/fairplay/accounts/${cat.acct}`, undefined, undefined, cookie)).body).toMatchObject({ reports: [{ scored: false }], assessment: { games: 1, scored: 0, moves: 0 } });
    expect((await report(9)).body).toMatchObject({ stored: 2 });
    expect(d.context.sameNet).toBe(1);
    const white = (await call(`/admin/fairplay/accounts/${ada.acct}`, undefined, undefined, cookie)).body;
    expect(white.reports[0].flags).toMatchObject({ noClient: 15, automation: 0 });

    // Before: Cat won Ada's 25 points, and the rating of a new player fell by 162.
    expect((await me(ada.key))).toMatchObject({ balance: 75, rating: { value: 1338 } });
    expect((await call(`/admin/fairplay/accounts/${cat.acct}/decision`, { decision: 'close' })).status).toBe(401); // the administrator only
    const closed = await call(`/admin/fairplay/accounts/${cat.acct}/decision`, { decision: 'close', note: 'automation on every move' }, undefined, cookie);
    expect(closed.body).toMatchObject({ status: 'closed', returned: { points: 25, ratings: 1 } });
    const again = await call(`/admin/fairplay/accounts/${cat.acct}/decision`, { decision: 'close' }, undefined, cookie);
    expect(again.status).toBe(200);
    expect((await me(ada.key))).toMatchObject({ balance: 100, rating: { value: 1500 } }); // repaid once, not twice
    const c = await me(cat.key);
    expect(c).toMatchObject({ fairPlay: 'closed', balance: 30000 });
    expect((await call('/play/games', { variant: 'standard', stake: 10, rewardKey: cat.key })).body.error.code).toBe('fair_play_closed');
    expect((await call('/play/quick', { rewardKey: cat.key })).body.error.code).toBe('fair_play_closed');
    expect((await call('/play/ratings')).body.items.map((x: any) => x.name)).not.toContain('Cat');
    expect((await call('/play/games', { variant: 'standard', rewardKey: cat.key })).status).toBe(201); // casual games are still open to it
    expect(sql(dir, `SELECT COUNT(*) n FROM audit_events WHERE action='fairplay.close' AND target='${cat.acct}'`)[0].results[0].n).toBe(2);

    // The accuracy report: bought, it shows Ada's own analysed game, without the engine-match numbers.
    expect((await call('/play/accuracy', {}, ada.key)).body.error.code).toBe('feature_locked');
    sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${ada.acct}','patch_passed',30000,'acc-${ada.acct}',0)`);
    expect((await call('/rewards/buy', { itemId: 'feature-accuracy' }, ada.key)).status).toBe(200);
    const acc = (await call('/play/accuracy', {}, ada.key)).body;
    expect(acc).toMatchObject({ waiting: 0, items: [{ gameId: g.id, color: 'white', opponent: 'Cat' }] });
    expect(acc.items[0].accuracy).toBeGreaterThanOrEqual(0);
    expect(acc.items[0]).not.toHaveProperty('matches');
  }, 240_000);

  it('players report an opponent after the game; reviewers see the game move by move', async () => {
    const keyWith = async (points: number) => {
      const key = newRewardKey();
      await call('/rewards/me', {}, key);
      const acct = sql(dir, 'SELECT id FROM reward_accounts ORDER BY created_at DESC, rowid DESC LIMIT 1')[0].results[0].id;
      sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${acct}','patch_passed',${points},'grant-${acct}',0)`);
      return { key, acct: acct as string };
    };
    const dan = await keyWith(200), eve = await keyWith(200);
    const g = (await call('/play/games', { variant: 'standard', color: 'white', stake: 10, rewardKey: dan.key, name: 'Dan' })).body;
    const j = (await call(`/play/games/${g.id}/join`, { rewardKey: eve.key, name: 'Eve' })).body;
    const line = RUY.slice(0, 12);
    for (let i = 0; i < line.length; i++) {
      const black = i % 2 === 1;
      const r = await call(`/play/games/${g.id}/move`, { uci: line[i], ply: i, client: black ? { blurMs: 4000, tamper: 2 } : { blurMs: 0 } }, black ? j.token : g.token);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    expect((await call(`/play/games/${g.id}/report`, { reason: 'Too strong' }, g.token)).status).toBe(409); // not over yet
    expect((await call(`/play/games/${g.id}/move`, { uci: 'a2a3', ply: 12, client: { tamper: 99 } }, g.token)).status).toBe(422); // bounded
    await call(`/play/games/${g.id}/resign`, {}, g.token);
    expect((await call(`/play/games/${g.id}/report`, { reason: 'x' }, g.token)).status).toBe(422);
    const rep = await call(`/play/games/${g.id}/report`, { reason: 'Perfect moves after leaving the tab' }, g.token);
    expect(rep.status, JSON.stringify(rep.body)).toBe(201);
    expect((await call(`/play/games/${g.id}/report`, { reason: 'again please' }, g.token)).body.error.code).toBe('already_reported');
    expect((await call(`/play/games/${g.id}/report`, { reason: 'no token' })).body.error.code).toBe('not_a_player');

    const login = await fetch(`${srv.url}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.url }, body: JSON.stringify({ secret: SECRET }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    // The reported game is analysed first.
    expect((await call('/admin/fairplay/pending', undefined, undefined, cookie)).body.items[0].id).toBe(g.id);
    const q = (await call('/admin/fairplay', undefined, undefined, cookie)).body;
    const kase = q.items.find((i: any) => i.account === eve.acct);
    expect(kase).toMatchObject({ flagged: 1, status: 'watch' }); // one report alone does not open a case
    expect(kase.reasons.join(' ')).toMatch(/Reported by opponents in 1 game/);
    const gd = (await call(`/admin/fairplay/games/${g.id}`, undefined, undefined, cookie)).body;
    expect(gd.moves).toHaveLength(12);
    expect(gd.moves[1]).toMatchObject({ side: 'black', uci: 'e7e5', signal: { blurMs: 4000, tamper: 2 } });
    expect(gd.moves[1].suspicious).toContain('modified page');
    expect(gd.moves[0].ms).toBeGreaterThanOrEqual(0);
    expect(gd.flags).toEqual([expect.objectContaining({ seat: 'white', reason: 'Perfect moves after leaving the tab' })]);
    expect(gd.sameNetwork).toBe(true);
    expect((await call(`/admin/fairplay/games/${g.id}`)).status).toBe(401);
  }, 120_000);
});
