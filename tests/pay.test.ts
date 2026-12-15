// Buying perks with money, and earning points without engine work, through the real server.
// Nothing stands in for Stripe. Webhook events are signed with the endpoint secret exactly as Stripe signs them, and sent to the
// real endpoint; the payments row a checkout would create is written to the database directly. Starting a checkout talks to the
// real Stripe API: with STRIPE_TEST_SECRET_KEY (a test-mode key) it must succeed, without one it must fail cleanly.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRET, SECRETS, sql, start } from './server.mjs';
import { newRewardKey, ACTIVITY, MILESTONES, milestonesReached, PAID_DEFAULT_PRICES } from '../src/shared/rewards.ts';
import { checkoutForm, paidPrices, verifyStripeSignature } from '../src/api/pay.ts';
import { itemById } from '../src/shared/rewards.ts';

const WHSEC = 'whsec_test_0123456789abcdef';
const sign = (body: string, t = Math.floor(Date.now() / 1000), secret = WHSEC) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

describe('verifyStripeSignature and paidPrices', () => {
  it('accepts only a fresh signature made with the secret over this body', async () => {
    const body = '{"a":1}', now = 1_800_000_000;
    expect(await verifyStripeSignature(sign(body, now), body, WHSEC, now)).toBe(true);
    expect(await verifyStripeSignature(`v1=deadbeef,${sign(body, now)}`, body, WHSEC, now)).toBe(true); // one of several v1 is enough
    expect(await verifyStripeSignature(sign(body, now), '{"a":2}', WHSEC, now)).toBe(false);
    expect(await verifyStripeSignature(sign(body, now, 'whsec_other'), body, WHSEC, now)).toBe(false);
    expect(await verifyStripeSignature(sign(body, now - 301), body, WHSEC, now)).toBe(false);
    expect(await verifyStripeSignature(null, body, WHSEC, now)).toBe(false);
    expect(await verifyStripeSignature('garbage', body, WHSEC, now)).toBe(false);
  });
  it('sells only bought items, never premoves, at sane prices', () => {
    expect(paidPrices({} as any)).toEqual(PAID_DEFAULT_PRICES);
    expect(paidPrices({ PAID_PRICES: JSON.stringify({ 'feature-premove': 300, 'feature-deep-review': 999, 'feature-coach': 10, nope: 500, 'badge-supporter': 1.5 }) } as any))
      .toEqual({ 'feature-deep-review': 999 });
    expect(paidPrices({ PAID_PRICES: 'not json' } as any)).toEqual({});
    expect(PAID_DEFAULT_PRICES).not.toHaveProperty('feature-premove');
  });
  it('builds the Checkout form for one item at our price', () => {
    const f = checkoutForm('acct1', itemById('feature-deep-review')!, 499, 'usd', 'https://site.example', 1_800_001_800);
    expect(f.get('mode')).toBe('payment');
    expect(f.get('client_reference_id')).toBe('acct1');
    expect(f.get('line_items[0][quantity]')).toBe('1');
    expect(f.get('line_items[0][price_data][unit_amount]')).toBe('499');
    expect(f.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(f.get('success_url')).toBe('https://site.example/#/rewards?paid=1');
    expect(f.get('cancel_url')).toBe('https://site.example/#/rewards?paid=0');
    expect(f.get('metadata[item]')).toBe('feature-deep-review');
    expect(f.get('expires_at')).toBe('1800001800');
  });
  it('lists milestones reached', () => {
    expect(milestonesReached(0, 0)).toEqual([]);
    expect(milestonesReached(10, 150).map(m => m.id).sort()).toEqual(['games-1', 'games-10', 'results-100']);
    expect(MILESTONES.every(m => m.points > 0)).toBe(true);
  });
});

const REAL_KEY = process.env.STRIPE_TEST_SECRET_KEY?.startsWith('sk_test_') ? process.env.STRIPE_TEST_SECRET_KEY : undefined;
let dir: string, srv: any, off: any;
beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8930, { ...SECRETS, ENVIRONMENT: 'development', PLAY_CREATE_PER_MINUTE: '100',
    STRIPE_SECRET_KEY: REAL_KEY ?? 'sk_test_not_a_real_key', STRIPE_WEBHOOK_SECRET: WHSEC });
}, 120_000);
afterAll(async () => { await srv?.stop(); await off?.stop(); remove(dir); });

async function call(base: string, path: string, body?: object, token?: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { origin: base, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
  return { status: res.status, body: (await res.json()) as any };
}
const api = (path: string, body?: object, token?: string, headers?: Record<string, string>) => call(srv.url, path, body, token, headers);
async function account() {
  const key = newRewardKey();
  await api('/rewards/me', {}, key);
  const id = sql(dir, 'SELECT id FROM reward_accounts ORDER BY created_at DESC, rowid DESC LIMIT 1')[0].results[0].id as string;
  return { key, id };
}
let n = 0;
/** The row a started checkout leaves: who is buying what, for how much. */
function opened(acct: string, item: string, amount: number) {
  const id = `cs_test_db_${++n}_${Date.now()}`;
  sql(dir, `INSERT INTO payments(session_id,account_id,item_id,amount,currency,status,created_at) VALUES('${id}','${acct}','${item}',${amount},'usd','open',${Date.now()})`);
  return id;
}
const hook = (event: object, signature?: string) => {
  const body = JSON.stringify(event);
  return fetch(`${srv.url}/api/pay/webhook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'stripe-signature': signature ?? sign(body) } })
    .then(async r => ({ status: r.status, body: (await r.json()) as any }));
};
const completed = (id: string, acct: string, amount: number, extra: object = {}) =>
  ({ type: 'checkout.session.completed', data: { object: { id, client_reference_id: acct, amount_total: amount, currency: 'usd', payment_status: 'paid', payment_intent: `pi_${id}`, ...extra } } });
const owned = async (key: string) => (await api('/rewards/me', {}, key)).body.owned as string[];

describe('payments', () => {
  it('is off without the Stripe secrets', async () => {
    const d2 = newState(); migrate(d2);
    try {
      off = await start(d2, 8932, { ...SECRETS, ENVIRONMENT: 'development' });
      expect((await call(off.url, '/pay/config')).body).toMatchObject({ enabled: false, prices: {} });
      expect((await call(off.url, '/pay/checkout', { itemId: 'feature-deep-review' }, newRewardKey())).status).toBe(404);
      expect((await fetch(`${off.url}/api/pay/webhook`, { method: 'POST', body: '{}' })).status).toBe(404);
    } finally { await off?.stop(); off = undefined; remove(d2); }
  }, 120_000);

  it('refuses what is not for sale and checks who is buying', async () => {
    const cfg = (await api('/pay/config')).body;
    expect(cfg).toMatchObject({ enabled: true, currency: 'usd' });
    expect(cfg.prices['feature-deep-review']).toBe(499);
    expect(cfg.prices).not.toHaveProperty('feature-premove');
    const a = await account();
    expect((await api('/pay/checkout', { itemId: 'feature-premove' }, a.key)).status).toBe(404);
    expect((await api('/pay/checkout', { itemId: 'title-site-grandmaster' }, a.key)).status).toBe(404);
    expect((await api('/pay/checkout', { itemId: 'feature-deep-review' })).status).toBe(401);
  });

  it.runIf(!REAL_KEY)('without a working Stripe key, a checkout fails cleanly and records nothing', async () => {
    const a = await account();
    const r = await api('/pay/checkout', { itemId: 'feature-coach' }, a.key);
    expect(r.status, JSON.stringify(r.body)).toBe(502);
    expect(r.body.error.code).toBe('payment_provider');
    expect(sql(dir, `SELECT COUNT(*) c FROM payments WHERE account_id='${a.id}'`)[0].results[0].c).toBe(0);
  }, 60_000);

  it.runIf(!!REAL_KEY)('with a Stripe test key, a checkout opens on Stripe and is recorded as open', async () => {
    const a = await account();
    const r = await api('/pay/checkout', { itemId: 'feature-coach' }, a.key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(sql(dir, `SELECT status, amount FROM payments WHERE account_id='${a.id}'`)[0].results).toEqual([{ status: 'open', amount: 599 }]);
  }, 60_000);

  it('grants an item only on a signed paid event that matches, once, and takes it back on a full refund', async () => {
    const a = await account();
    const session = opened(a.id, 'feature-deep-review', 499);
    expect(await owned(a.key)).not.toContain('feature-deep-review');
    expect((await hook(completed(session, a.id, 499), 't=1,v1=00')).status).toBe(400);
    expect((await hook(completed(session, a.id, 499), sign(JSON.stringify(completed(session, a.id, 499)), undefined, 'whsec_wrong'))).status).toBe(400);
    expect((await hook(completed(session, a.id, 499), sign(JSON.stringify(completed(session, a.id, 499)), Math.floor(Date.now() / 1000) - 600))).status).toBe(400);
    const notJson = 'not json';
    expect((await fetch(`${srv.url}/api/pay/webhook`, { method: 'POST', body: notJson, headers: { 'stripe-signature': sign(notJson) } })).status).toBe(400);
    expect((await hook(completed(session, a.id, 499, { payment_status: 'unpaid' }))).status).toBe(200);
    expect((await hook(completed(session, a.id, 1))).body.ignored).toBe('mismatch');
    expect((await hook(completed(session, a.id, 499, { currency: 'eur' }))).body.ignored).toBe('mismatch');
    expect((await hook(completed(session, 'someone-else', 499))).body.ignored).toBe('mismatch');
    expect((await hook(completed('cs_unknown', a.id, 499))).body.ignored).toBe('unknown session');
    expect(await owned(a.key)).not.toContain('feature-deep-review');

    expect((await hook(completed(session, a.id, 499))).body.granted).toBe('feature-deep-review');
    expect((await hook(completed(session, a.id, 499))).status).toBe(200);
    expect(await owned(a.key)).toContain('feature-deep-review');
    expect((await api('/pay/checkout', { itemId: 'feature-deep-review' }, a.key)).status).toBe(409);
    expect((await api('/pay/mine', {}, a.key)).body.items).toEqual([expect.objectContaining({ itemId: 'feature-deep-review', amount: 499, currency: 'usd', status: 'paid' })]);
    expect((await api('/rewards/me', {}, a.key)).body.balance).toBe(0);

    expect((await hook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${session}`, refunded: false } } })).body.revoked).toBeUndefined();
    expect(await owned(a.key)).toContain('feature-deep-review');
    expect((await hook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${session}`, refunded: true } } })).body.revoked).toBe('feature-deep-review');
    expect(await owned(a.key)).not.toContain('feature-deep-review');
    expect((await api('/pay/mine', {}, a.key)).body.items[0].status).toBe('refunded');
  });

  it('sends a second Pay to the checkout already open, and refunds a payment for an item already owned', async () => {
    const c = await account();
    const id = `cs_test_open_${Date.now()}`;
    sql(dir, `INSERT INTO payments(session_id,account_id,item_id,amount,currency,status,created_at,url,expires_at)
      VALUES('${id}','${c.id}','feature-openings',299,'usd','open',${Date.now()},'https://checkout.stripe.com/c/pay/${id}',${Date.now() + 20 * 60_000})`);
    const again = await api('/pay/checkout', { itemId: 'feature-openings' }, c.key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toEqual({ url: `https://checkout.stripe.com/c/pay/${id}`, resumed: true });

    // Bought with points while the checkout was open, then the checkout is paid: the record says paid, and a refund is asked for.
    sql(dir, `INSERT INTO reward_items(account_id,item_id,at) VALUES('${c.id}','feature-openings',0)`);
    const r = await hook(completed(id, c.id, 299));
    expect(r.body.duplicate).toBe('feature-openings');
    // The payment intent here was never charged, so Stripe refuses the refund, with or without a real key; it is logged for the owner.
    expect(r.body.refund).toBe('failed');
    expect(await owned(c.key)).toContain('feature-openings');
  }, 60_000);

  it('keeps an item also bought with points when the money payment is refunded', async () => {
    const b = await account();
    const s = opened(b.id, 'feature-history', PAID_DEFAULT_PRICES['feature-history']!);
    expect((await hook(completed(s, b.id, PAID_DEFAULT_PRICES['feature-history']!))).body.granted).toBe('feature-history');
    sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${b.id}','purchase',-1,'feature-history',0)`);
    await hook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${s}`, refunded: true } } });
    expect(await owned(b.key)).toContain('feature-history');
  }, 60_000);
});

const RUY = 'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6a5 b3c2 c7c5 d2d4 d8c7'.split(' ');
async function ratedGame(white: { key: string }, black: { key: string }, ipW: string, ipB: string, plies = RUY.length, beforeEnd?: () => void, thought = true) {
  const g = (await api('/play/games', { variant: 'standard', color: 'white', rated: true, rewardKey: white.key }, undefined, { 'cf-connecting-ip': ipW })).body;
  const j = (await api(`/play/games/${g.id}/join`, { rewardKey: black.key }, undefined, { 'cf-connecting-ip': ipB })).body;
  expect(j.seat, JSON.stringify(j)).toBe('black');
  for (let i = 0; i < plies; i++) {
    const r = await api(`/play/games/${g.id}/move`, { uci: RUY[i], ply: i }, i % 2 === 0 ? g.token : j.token, { 'cf-connecting-ip': i % 2 === 0 ? ipW : ipB });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  // Thinking time as the server's clock records it, as if each move took three seconds (these games are played instantly).
  if (thought) sql(dir, `UPDATE play_games SET times='${JSON.stringify(Array(plies).fill(3000))}' WHERE id='${g.id}'`);
  beforeEnd?.();
  expect((await api(`/play/games/${g.id}/resign`, {}, g.token, { 'cf-connecting-ip': ipW })).status).toBe(200);
  return g.id as string;
}
const me = async (key: string) => (await api('/rewards/me', {}, key)).body;
const activityPoints = (id: string) => sql(dir, `SELECT COALESCE(SUM(points),0) p FROM reward_ledger WHERE account_id='${id}' AND kind='activity_game'`)[0].results[0].p as number;

describe('earning without engine work', () => {
  it('pays for real rated games: long enough, different networks, once a day per opponent, a daily cap', async () => {
    const p = await account(), q = await account();
    // Same network: no activity points (the game still counts for rating).
    await ratedGame(p, q, '198.51.100.7', '198.51.100.7');
    expect(activityPoints(p.id)).toBe(0);
    // Too short: none.
    await ratedGame(p, q, '198.51.100.7', '203.0.113.9', ACTIVITY.minPlies - 2);
    expect(activityPoints(p.id)).toBe(0);
    // Moves with no thinking time: none.
    await ratedGame(p, q, '198.51.100.7', '203.0.113.9', RUY.length, undefined, false);
    expect(activityPoints(p.id)).toBe(0);
    // A real game: both players get points, once.
    await ratedGame(p, q, '198.51.100.7', '203.0.113.9');
    expect(activityPoints(p.id)).toBe(ACTIVITY.perGame); expect(activityPoints(q.id)).toBe(ACTIVITY.perGame);
    // The same pair again today: nothing more.
    await ratedGame(q, p, '203.0.113.9', '198.51.100.7');
    expect(activityPoints(p.id)).toBe(ACTIVITY.perGame);
    const m = await me(p.key);
    expect(m.activity).toMatchObject({ qualifyingGames: 1, today: 1, perDay: ACTIVITY.perDay });
    // The first-game milestone was granted, once, and both count toward the balance and lifetime.
    expect(m.activity.milestones).toContain('games-1');
    const games1 = MILESTONES.find(x => x.id === 'games-1')!.points;
    expect(m.balance).toBe(ACTIVITY.perGame + games1);
    expect((await me(p.key)).balance).toBe(ACTIVITY.perGame + games1);

    // The daily cap: new opponents each time, at most ACTIVITY.perDay paying games.
    for (let i = 0; i < ACTIVITY.perDay; i++) await ratedGame(p, await account(), '198.51.100.7', `192.0.2.${10 + i}`);
    expect(activityPoints(p.id)).toBe(ACTIVITY.perGame * ACTIVITY.perDay);
    expect((await me(p.key)).activity.today).toBe(ACTIVITY.perDay);
  }, 180_000);

  it('gives nothing to an account closed for fair play', async () => {
    const p = await account(), q = await account();
    // Closed during the game (a closed account cannot start one).
    await ratedGame(p, q, '198.51.100.20', '203.0.113.20', RUY.length, () => sql(dir, `UPDATE reward_accounts SET fair_play='closed' WHERE id='${p.id}'`));
    expect(activityPoints(p.id)).toBe(0); expect(activityPoints(q.id)).toBe(ACTIVITY.perGame);
  }, 60_000);

  it('closing an account for fair play takes back its points for playing and its game milestones, not its contribution milestones', async () => {
    const p = await account(), q = await account();
    await ratedGame(p, q, '198.51.100.30', '203.0.113.30');
    sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${p.id}','milestone',300,'results-100',0)`);
    const before = await me(p.key);
    expect(before.activity.milestones).toEqual(expect.arrayContaining(['games-1', 'results-100']));
    const games1 = MILESTONES.find(x => x.id === 'games-1')!.points;
    expect(before.earnedFromPlaying).toBe(ACTIVITY.perGame + games1 + 300);
    const login = await fetch(`${srv.url}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.url }, body: JSON.stringify({ secret: SECRET }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    const decide = () => api(`/admin/fairplay/accounts/${p.id}/decision`, { decision: 'close' }, undefined, { cookie });
    const r = await decide();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.playPointsTaken).toBe(ACTIVITY.perGame + games1);
    await decide();
    const after = await me(p.key);
    expect(after.earnedFromPlaying).toBe(300);
    expect(after.balance).toBe(before.balance - ACTIVITY.perGame - games1);
    expect(after.lifetime).toBe(before.lifetime - ACTIVITY.perGame - games1);
    expect(after.fromRatedGames).toBe(before.fromRatedGames);
    expect((await me(q.key)).earnedFromPlaying).toBe(ACTIVITY.perGame + games1);
  }, 60_000);

  it('a refunded title comes off: in your looks and on the rating list', async () => {
    const p = await account(), q = await account();
    await ratedGame(p, q, '198.51.100.40', '203.0.113.40');
    const s = opened(p.id, 'title-patron', 500);
    expect((await hook(completed(s, p.id, 500))).body.granted).toBe('title-patron');
    const eq = await api('/rewards/equip', { board: 'board-classic', pieces: 'pieces-classic', mods: [], title: 'title-patron' }, p.key);
    expect(eq.status, JSON.stringify(eq.body)).toBe(200);
    const titled = async () => (await api('/play/ratings')).body.items.filter((x: any) => x.title === 'Patron').length;
    expect(await titled()).toBe(1);
    await hook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${s}`, refunded: true } } });
    expect((await me(p.key)).equipped.title).toBeNull();
    expect(await titled()).toBe(0);
  }, 60_000);

  it('publishes the ways to earn', async () => {
    const c = (await api('/rewards/catalog')).body;
    expect(c.milestones.map((x: any) => x.id)).toEqual(MILESTONES.map(x => x.id));
    expect(c.earning).toMatchObject({ perRatedGame: ACTIVITY.perGame, ratedGamesPerDay: ACTIVITY.perDay, minPlies: ACTIVITY.minPlies, minSecondsEach: ACTIVITY.minSecondsEach });
  });
});
