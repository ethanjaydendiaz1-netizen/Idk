// The rewards page in Chromium: the ways to earn without engine work, what is free and what is a perk, and paying for an item.
// Nothing stands in for Stripe. Pay asks the real Stripe API: with STRIPE_TEST_SECRET_KEY (test mode) the browser must be sent to
// Stripe's checkout page; without one the page must show the provider's failure. The paid event is then signed with the webhook
// secret as Stripe signs it and sent to the real endpoint, and the item must appear on the page.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { migrate, newState, remove, sql, start, SECRETS } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const WHSEC = 'whsec_e2e_0123456789abcdef';
const REAL_KEY = process.env.STRIPE_TEST_SECRET_KEY?.startsWith('sk_test_') ? process.env.STRIPE_TEST_SECRET_KEY : undefined;
const dirOff = newState(), dir = newState();
migrate(dirOff); migrate(dir);
const off = await start(dirOff, 8994, { ...SECRETS, ENVIRONMENT: 'development' });
const srv = await start(dir, 8992, { ...SECRETS, ENVIRONMENT: 'development', STRIPE_SECRET_KEY: REAL_KEY ?? 'sk_test_not_a_real_key', STRIPE_WEBHOOK_SECRET: WHSEC });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', e => problems.push(String(e)));
  page.on('console', m => m.type() === 'error' && !/status of (4\d\d|502)/.test(m.text()) && problems.push(m.text()));

  // Payments off (the default): the page explains how to earn and what is free, and offers no money.
  const features = () => page.getByRole('group', { name: 'Kinds of item' }).getByRole('button', { name: /^Features/ }).click();
  await page.goto(`${off.url}/#/rewards`);
  // Without a key the shop can still be looked at, but nothing can be bought.
  await features();
  await page.getByRole('article', { name: 'Deep review' }).getByRole('link', { name: '25,000 points' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Buy for/ }).count(), 0);
  await page.getByRole('button', { name: 'Create a reward key' }).click();
  await page.getByRole('region', { name: 'Your points' }).waitFor();
  await page.goto(`${off.url}/#/rewards/earn`);
  await page.getByRole('heading', { name: 'Ways to earn points' }).waitFor();
  await page.getByText(/20 points for each finished rated online game of at least 20 plies/).waitFor();
  await page.getByText(/One-off points for reaching first rated game \(100\)/).waitFor();
  await page.getByText('What is free, and what is a perk').click();
  await page.getByText(/Free for everyone, always/).waitFor();
  await page.getByText(/Milestones \(0 of 7\)/).waitFor();
  await page.goto(`${off.url}/#/rewards`);
  await page.getByRole('article', { name: 'Deep review' }).getByRole('button', { name: /^Buy for 25,000/ }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Pay / }).count(), 0, 'no money buttons when payments are off');
  step('payments off: ways to earn, free vs perks, milestones; no money buttons');

  // Payments on.
  await page.goto(`${srv.url}/#/rewards`);
  await page.getByRole('button', { name: 'Create a reward key' }).click();
  await features();
  const deep = page.getByRole('article', { name: 'Deep review' });
  await deep.getByRole('button', { name: 'Pay $4.99' }).waitFor();
  assert.equal(await page.getByRole('article', { name: 'Premoves' }).getByRole('button', { name: /^Pay / }).count(), 0, 'premoves are never sold for money');
  await page.goto(`${srv.url}/#/rewards/earn`);
  await page.getByText('What is free, and what is a perk').click();
  await page.getByText(/premoves cannot/).waitFor();
  await page.goto(`${srv.url}/#/rewards`);
  await deep.waitFor();
  await page.screenshot({ path: 'tests/shots/rewards-pay.png', fullPage: false });

  let session;
  if (REAL_KEY) {
    await deep.getByRole('button', { name: 'Pay $4.99' }).click();
    await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });
    session = sql(dir, "SELECT session_id FROM payments ORDER BY created_at DESC LIMIT 1")[0].results[0].session_id;
    step('payments on: Pay buttons with prices, premoves excluded; Pay goes to Stripe checkout (test mode)');
  } else {
    await deep.getByRole('button', { name: 'Pay $4.99' }).click();
    await deep.getByRole('alert').getByText(/payment provider did not start a checkout/).waitFor({ timeout: 30_000 });
    console.log('  skip  Stripe checkout itself (set STRIPE_TEST_SECRET_KEY to a test-mode key to run it)');
    const acct = sql(dir, 'SELECT id FROM reward_accounts ORDER BY created_at DESC, rowid DESC LIMIT 1')[0].results[0].id;
    session = `cs_test_db_${Date.now()}`;
    sql(dir, `INSERT INTO payments(session_id,account_id,item_id,amount,currency,status,created_at) VALUES('${session}','${acct}','feature-deep-review',499,'usd','open',${Date.now()})`);
    step('payments on: Pay buttons with prices, premoves excluded; a provider failure is shown, not hidden');
  }

  // Back from checkout before the webhook: a notice, no item.
  await page.goto(`${srv.url}/#/rewards?paid=1`);
  await page.getByText(/Your item appears here as soon as the payment provider confirms/).waitFor();
  await page.getByRole('article', { name: 'Deep review' }).getByRole('button', { name: 'Pay $4.99' }).waitFor();
  const acct = sql(dir, `SELECT account_id FROM payments WHERE session_id='${session}'`)[0].results[0].account_id;
  const event = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: session, client_reference_id: acct, amount_total: 499, currency: 'usd', payment_status: 'paid', payment_intent: 'pi_e2e' } } });
  const t = Math.floor(Date.now() / 1000);
  const r = await fetch(`${srv.url}/api/pay/webhook`, { method: 'POST', body: event, headers: { 'stripe-signature': `t=${t},v1=${createHmac('sha256', WHSEC).update(`${t}.${event}`).digest('hex')}` } });
  assert.equal(r.status, 200);
  // The page checks again by itself.
  await page.getByRole('article', { name: 'Deep review' }).getByText(/Yours: tick/).waitFor({ timeout: 30_000 });
  step('the item appears after the signed webhook, without reloading');

  await page.goto(`${srv.url}/#/rewards?paid=0`);
  await page.getByText('Payment cancelled. Nothing was charged.').waitFor();
  step('cancel notice');
  assert.deepEqual(problems, []);
  console.log('e2e-pay passed');
} finally {
  await browser.close(); srv.stop(); off.stop(); remove(dir); remove(dirOff);
}
