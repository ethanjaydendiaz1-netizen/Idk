// Fair play through the real server and the real analysis command: move times and page reports are recorded, the owner's run
// analyses the finished rated game with the student engine and uploads reports, a case opens, and closing the account returns
// its winnings and the rating its opponent lost, once.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRET, SECRETS, sql, start } from './server.mjs';
import { newRewardKey } from '../src/shared/rewards.ts';

let dir: string, srv: any;
beforeAll(async () => { dir = newState(); migrate(dir); srv = await start(dir, 8965, { ...SECRETS, ENVIRONMENT: 'development', PLAY_CREATE_PER_MINUTE: '100' }); }, 90_000);
afterAll(() => { srv?.stop(); remove(dir); });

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

    // The owner's analysis run: the real command, with the student engine.
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['dist/ucrn-train.mjs', 'fairplay', '--server', srv.url, '--deep', 'nodes:3000', '--shallow', 'nodes:300'],
      { env: { ...process.env, UCRN_ADMIN_SECRET: SECRET }, timeout: 120_000 });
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
    expect(d.reports[0].engine).toContain('mini');
    expect(d.context.sameNet).toBe(1);
    const white = (await call(`/admin/fairplay/accounts/${ada.acct}`, undefined, undefined, cookie)).body;
    expect(white.reports[0].flags).toMatchObject({ noClient: 15, automation: 0 });

    // Before: Cat won Ada's 25 and 20 rating points.
    expect((await me(ada.key))).toMatchObject({ balance: 75, rating: { value: 1480 } });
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
});
