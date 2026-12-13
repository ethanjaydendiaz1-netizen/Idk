// The rewards page in Chromium: the ways to earn without engine work, what is free and what is a perk, and paying for an item.
// Payments run against a local stand-in for Stripe's checkout API; the webhook is signed here as Stripe signs it. The browser is
// stopped at the checkout address (it never leaves the machine), and the item appears only after the signed event.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { migrate, newState, remove, sql, start, SECRETS } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const WHSEC = 'whsec_e2e_0123456789abcdef';
let n = 0;
const stripe = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const id = `cs_e2e_${++n}`;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, url: `https://checkout.example/${id}` }));
  });
});
await new Promise(r => stripe.listen(8996, '127.0.0.1', r));
const dirOff = newState(), dir = newState();
migrate(dirOff); migrate(dir);
const off = await start(dirOff, 8994, { ...SECRETS, ENVIRONMENT: 'development' });
const srv = await start(dir, 8992, { ...SECRETS, ENVIRONMENT: 'development', STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_API: 'http://127.0.0.1:8996' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', e => problems.push(String(e)));
  page.on('console', m => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && problems.push(m.text()));

  // Payments off (the default): the page explains how to earn and what is free, and offers no money.
  await page.goto(`${off.url}/#/rewards`);
  await page.getByRole('button', { name: 'Create a reward key' }).click();
  await page.getByRole('heading', { name: 'Ways to earn points' }).waitFor();
  await page.getByText(/20 points for each finished rated online game of at least 20 plies/).waitFor();
  await page.getByText(/One-off points for reaching first rated game \(100\)/).waitFor();
  await page.getByText('What is free, and what is a perk').click();
  await page.getByText(/Free for everyone, always/).waitFor();
  await page.getByRole('article', { name: 'Deep review' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Pay / }).count(), 0, 'no money buttons when payments are off');
  await page.getByText(/Milestones \(0 of 7\)/).waitFor();
  step('payments off: ways to earn, free vs perks, milestones; no money buttons');

  // Payments on.
  await page.goto(`${srv.url}/#/rewards`);
  await page.getByRole('button', { name: 'Create a reward key' }).click();
  const deep = page.getByRole('article', { name: 'Deep review' });
  await deep.getByRole('button', { name: 'Pay $4.99' }).waitFor();
  assert.equal(await page.getByRole('article', { name: 'Premoves' }).getByRole('button', { name: /^Pay / }).count(), 0, 'premoves are never sold for money');
  await page.getByText('What is free, and what is a perk').click();
  await page.getByText(/premoves cannot/).waitFor();
  await page.screenshot({ path: 'tests/shots/rewards-pay.png', fullPage: false });

  await page.route('https://checkout.example/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Fake checkout</title><p>Fake checkout</p>' }));
  await deep.getByRole('button', { name: 'Pay $4.99' }).click();
  await page.waitForURL(/checkout\.example\/cs_e2e_\d+/);
  const session = page.url().split('/').pop();
  step('payments on: Pay buttons with prices, premoves excluded; Pay goes to the checkout address');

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
  await browser.close(); srv.stop(); off.stop(); stripe.close(); remove(dir); remove(dirOff);
}
