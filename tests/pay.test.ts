// Buying perks with money, and earning points without engine work, through the real server.
// Stripe is replaced by a local server that answers checkout requests the way Stripe does and records them; webhook events are
// signed here with the same scheme Stripe uses. Nothing here talks to the real Stripe.
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';
import { newRewardKey, ACTIVITY, MILESTONES, milestonesReached, PAID_DEFAULT_PRICES } from '../src/shared/rewards.ts';
import { paidPrices, verifyStripeSignature } from '../src/api/pay.ts';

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
  it('lists milestones reached', () => {
    expect(milestonesReached(0, 0)).toEqual([]);
    expect(milestonesReached(10, 150).map(m => m.id).sort()).toEqual(['games-1', 'games-10', 'results-100']);
    expect(MILESTONES.every(m => m.points > 0)).toBe(true);
  });
});

let dir: string, srv: any, off: any, stripe: Server;
const checkouts: { auth: string | undefined; form: URLSearchParams }[] = [];
let nextSession = 0, stripeFails = false;
beforeAll(async () => {
  stripe = createServer((req, res) => {
    let data = '';
    req.on('data', c => { data += c; });
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/v1/checkout/sessions') { res.writeHead(404).end('{}'); return; }
      checkouts.push({ auth: req.headers.authorization, form: new URLSearchParams(data) });
      if (stripeFails) { res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'down' } })); return; }
      const id = `cs_test_${++nextSession}`;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, url: `https://checkout.example/${id}` }));
    });
  });
  await new Promise<void>(r => stripe.listen(8931, '127.0.0.1', r));
  dir = newState(); migrate(dir);
  srv = await start(dir, 8930, { ...SECRETS, ENVIRONMENT: 'development', PLAY_CREATE_PER_MINUTE: '100',
    STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_API: 'http://127.0.0.1:8931' });
}, 120_000);
afterAll(() => { srv?.stop(); off?.stop(); stripe?.close(); remove(dir); });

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
    } finally { off?.stop(); off = undefined; remove(d2); }
  }, 120_000);

  it('sells an item, grants it only on a signed paid event, and takes it back on a full refund', async () => {
    const cfg = (await api('/pay/config')).body;
    expect(cfg).toMatchObject({ enabled: true, currency: 'usd' });
    expect(cfg.prices['feature-deep-review']).toBe(499);
    expect(cfg.prices).not.toHaveProperty('feature-premove');

    const a = await account();
    expect((await api('/pay/checkout', { itemId: 'feature-premove' }, a.key)).status).toBe(404);
    expect((await api('/pay/checkout', { itemId: 'feature-deep-review' })).status).toBe(401);

    const start1 = await api('/pay/checkout', { itemId: 'feature-deep-review' }, a.key);
    expect(start1.status, JSON.stringify(start1.body)).toBe(201);
    expect(start1.body.url).toMatch(/^https:\/\/checkout\.example\/cs_test_\d+$/);
    const sent = checkouts[checkouts.length - 1]!;
    expect(sent.auth).toBe('Bearer sk_test_fake');
    expect(sent.form.get('mode')).toBe('payment');
    expect(sent.form.get('client_reference_id')).toBe(a.id);
    expect(sent.form.get('line_items[0][price_data][unit_amount]')).toBe('499');
    expect(sent.form.get('success_url')).toBe(`${srv.url}/#/rewards?paid=1`);
    const session = start1.body.url.split('/').pop() as string;

    // Starting a checkout gives nothing; neither does an unsigned, a wrongly signed, an unpaid or a mismatched event.
    expect(await owned(a.key)).not.toContain('feature-deep-review');
    expect((await hook(completed(session, a.id, 499), 't=1,v1=00')).status).toBe(400);
    expect((await hook(completed(session, a.id, 499), sign(JSON.stringify(completed(session, a.id, 499)), undefined, 'whsec_wrong'))).status).toBe(400);
    expect((await hook(completed(session, a.id, 499, { payment_status: 'unpaid' }))).status).toBe(200);
    expect((await hook(completed(session, a.id, 1))).body.ignored).toBe('mismatch');
    expect((await hook(completed(session, 'someone-else', 499))).body.ignored).toBe('mismatch');
    expect((await hook(completed('cs_unknown', a.id, 499))).body.ignored).toBe('unknown session');
    expect(await owned(a.key)).not.toContain('feature-deep-review');

    // The real event grants the item, once, however many times Stripe sends it.
    expect((await hook(completed(session, a.id, 499))).body.granted).toBe('feature-deep-review');
    expect((await hook(completed(session, a.id, 499))).status).toBe(200);
    expect(await owned(a.key)).toContain('feature-deep-review');
    expect((await api('/pay/checkout', { itemId: 'feature-deep-review' }, a.key)).status).toBe(409); // already owned
    const mine = (await api('/pay/mine', {}, a.key)).body.items;
    expect(mine).toEqual([expect.objectContaining({ itemId: 'feature-deep-review', amount: 499, currency: 'usd', status: 'paid' })]);
    // Money buys the item, not points: the balance is unchanged.
    expect((await api('/rewards/me', {}, a.key)).body.balance).toBe(0);

    // A partial refund changes nothing; a full refund takes the item back.
    expect((await hook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${session}`, refunded: false } } })).body.revoked).toBeUndefined();
    expect(await owned(a.key)).toContain('feature-deep-review');
    expect((await hook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${session}`, refunded: true } } })).body.revoked).toBe('feature-deep-review');
    expect(await owned(a.key)).not.toContain('feature-deep-review');
    expect((await api('/pay/mine', {}, a.key)).body.items[0].status).toBe('refunded');
  });

  it('keeps an item bought with points when a money payment for it is refunded, and reports a provider failure', async () => {
    const b = await account();
    const s = (await api('/pay/checkout', { itemId: 'feature-history' }, b.key)).body.url.split('/').pop() as string;
    expect((await hook(completed(s, b.id, PAID_DEFAULT_PRICES['feature-history']!))).body.granted).toBe('feature-history');
    sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${b.id}','purchase',-1,'feature-history',0)`);
    await hook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${s}`, refunded: true } } });
    expect(await owned(b.key)).toContain('feature-history');

    stripeFails = true;
    try { expect((await api('/pay/checkout', { itemId: 'feature-coach' }, b.key)).status).toBe(502); } finally { stripeFails = false; }
    expect((await api('/pay/mine', {}, b.key)).body.items.every((x: any) => x.itemId !== 'feature-coach')).toBe(true);
  });
});

const RUY = 'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6a5 b3c2 c7c5 d2d4 d8c7'.split(' ');
async function ratedGame(white: { key: string }, black: { key: string }, ipW: string, ipB: string, plies = RUY.length, beforeEnd?: () => void) {
  const g = (await api('/play/games', { variant: 'standard', color: 'white', rated: true, rewardKey: white.key }, undefined, { 'cf-connecting-ip': ipW })).body;
  const j = (await api(`/play/games/${g.id}/join`, { rewardKey: black.key }, undefined, { 'cf-connecting-ip': ipB })).body;
  expect(j.seat, JSON.stringify(j)).toBe('black');
  for (let i = 0; i < plies; i++) {
    const r = await api(`/play/games/${g.id}/move`, { uci: RUY[i], ply: i }, i % 2 === 0 ? g.token : j.token, { 'cf-connecting-ip': i % 2 === 0 ? ipW : ipB });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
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

  it('publishes the ways to earn', async () => {
    const c = (await api('/rewards/catalog')).body;
    expect(c.milestones.map((x: any) => x.id)).toEqual(MILESTONES.map(x => x.id));
    expect(c.earning).toMatchObject({ perRatedGame: ACTIVITY.perGame, ratedGamesPerDay: ACTIVITY.perDay, minPlies: ACTIVITY.minPlies });
  });
});
