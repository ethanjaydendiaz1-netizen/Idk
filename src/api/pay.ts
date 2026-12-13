// Buying perks with money, through Stripe Checkout. Off unless the site owner sets STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.
//
// Money buys an item (a perk or a badge), never points: points can be staked on rated games, and bought points would make those
// stakes betting with money. The page never says a payment succeeded: the item is given only when Stripe's webhook, signed with
// the endpoint's secret, reports the checkout paid, and taken back when Stripe reports the payment refunded in full.
import { buyInput } from '../shared/schemas.ts';
import { itemById, NEVER_PAID, PAID_CURRENCY, PAID_DEFAULT_PRICES } from '../shared/rewards.ts';
import { ApiError, json, rateLimit, readBody, type Env } from './http.ts';
import { authAccount, state } from './rewards.ts';

const TOLERANCE_S = 300;
/** How long a checkout stays open: Stripe's shortest. Until then, Pay for the same item goes back to the same checkout. */
const CHECKOUT_TTL_S = 30 * 60;

export const paymentsOn = (env: Env) => !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);

/** Money prices: the defaults, or the owner's PAID_PRICES. Only items that exist, are bought (not earned) and may be sold. */
export function paidPrices(env: Env): Record<string, number> {
  let raw: unknown = PAID_DEFAULT_PRICES;
  if (env.PAID_PRICES) { try { raw = JSON.parse(env.PAID_PRICES); } catch { raw = {}; } }
  const out: Record<string, number> = {};
  if (raw && typeof raw === 'object') for (const [id, cents] of Object.entries(raw as Record<string, unknown>)) {
    const item = itemById(id);
    if (!item || item.unlock || item.price === 0 || NEVER_PAID.has(id)) continue;
    if (typeof cents === 'number' && Number.isInteger(cents) && cents >= 50 && cents <= 100_000) out[id] = cents;
  }
  return out;
}
const currency = (env: Env) => (/^[a-z]{3}$/.test(env.PAID_CURRENCY ?? '') ? env.PAID_CURRENCY! : PAID_CURRENCY);

/** Public: whether payments are on, and what can be bought for how much. */
export function config(env: Env) {
  return json(paymentsOn(env) ? { enabled: true, currency: currency(env), prices: paidPrices(env) } : { enabled: false, currency: currency(env), prices: {} });
}

/** The form Stripe's Checkout Sessions API takes for one item at a fixed price, paid once. */
export function checkoutForm(account: string, item: { id: string; name: string; description: string }, amount: number, cur: string, origin: string, expiresAt: number) {
  return new URLSearchParams({
    mode: 'payment', client_reference_id: account, expires_at: String(expiresAt),
    success_url: `${origin}/#/rewards?paid=1`, cancel_url: `${origin}/#/rewards?paid=0`,
    'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': cur, 'line_items[0][price_data][unit_amount]': String(amount),
    'line_items[0][price_data][product_data][name]': `${item.name} (UCRN)`,
    'line_items[0][price_data][product_data][description]': item.description.slice(0, 500),
    'metadata[item]': item.id, 'metadata[account]': account,
  });
}

type Started = { id: string; url: string } | { error: string | null; status: number };
async function startCheckout(secret: string, form: URLSearchParams): Promise<Started> {
  try {
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST', body: form, headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/x-www-form-urlencoded' },
    });
    const body = await res.json().catch(() => null) as { id?: unknown; url?: unknown; error?: { message?: string } } | null;
    if (res.ok && typeof body?.id === 'string' && typeof body.url === 'string') return { id: body.id, url: body.url };
    return { error: body?.error?.message ?? null, status: res.status };
  } catch (e) { return { error: (e as Error).message, status: 0 }; }
}

/** Starts a Stripe Checkout for one item; the browser is sent to the returned address. */
export async function checkout(req: Request, env: Env) {
  if (!paymentsOn(env)) throw new ApiError(404, 'payments_off', 'This site does not take payments.');
  const account = await authAccount(req, env);
  rateLimit(`pay-checkout:${account}`, 10);
  const { itemId } = await readBody(req, buyInput);
  const item = itemById(itemId), amount = paidPrices(env)[itemId];
  if (!item || amount === undefined) throw new ApiError(404, 'not_for_sale', 'That item cannot be bought with money.');
  if ((await state(env, account)).owned.includes(itemId)) throw new ApiError(409, 'already_owned', `You already own ${item.name}.`);
  const now = Date.now();
  const pending = await env.DB.prepare(`SELECT url FROM payments WHERE account_id=? AND item_id=? AND status='open' AND url IS NOT NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1`)
    .bind(account, itemId, now + 60_000).first<{ url: string }>();
  if (pending) return json({ url: pending.url, resumed: true });
  const cur = currency(env), expiresAt = Math.floor(now / 1000) + CHECKOUT_TTL_S;
  const started = await startCheckout(env.STRIPE_SECRET_KEY!, checkoutForm(account, item, amount, cur, new URL(req.url).origin, expiresAt));
  if ('error' in started) {
    console.error(JSON.stringify({ event: 'payments.checkout_failed', status: started.status, error: started.error }));
    throw new ApiError(502, 'payment_provider', 'The payment provider did not start a checkout. Try again later.');
  }
  const body = started;
  await env.DB.prepare(`INSERT INTO payments(session_id,account_id,item_id,amount,currency,status,created_at,url,expires_at) VALUES(?,?,?,?,?,'open',?,?,?)`)
    .bind(body.id, account, itemId, amount, cur, now, body.url, expiresAt * 1000).run();
  return json({ url: body.url }, 201);
}

/** Asks Stripe to refund a payment in full; Stripe then sends charge.refunded. Idempotent per checkout session. */
async function refundPayment(secret: string, paymentIntent: string, session: string): Promise<'requested' | 'failed'> {
  try {
    const res = await fetch('https://api.stripe.com/v1/refunds', {
      method: 'POST', body: new URLSearchParams({ payment_intent: paymentIntent, reason: 'duplicate' }),
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/x-www-form-urlencoded', 'idempotency-key': `refund-${session}` },
    });
    return res.ok ? 'requested' : 'failed';
  } catch { return 'failed'; }
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
/** Checks Stripe's signature header (t=…,v1=…) over `${t}.${body}` with HMAC-SHA256, within five minutes of now. */
export async function verifyStripeSignature(header: string | null, body: string, secret: string, nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(',').map(p => p.split('=') as [string, string]);
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!Number.isFinite(t) || !sigs.length || Math.abs(nowS - t) > TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)));
  // Compare every candidate in full, so the time taken does not depend on where a guess first differs.
  return sigs.some(s => { if (s.length !== want.length) return false; let d = 0; for (let i = 0; i < s.length; i++) d |= s.charCodeAt(i) ^ want.charCodeAt(i); return d === 0; });
}

type Row = Record<string, any>;
/** Stripe's webhook. Acts only on a valid signature; every action is idempotent, as Stripe may send an event more than once. */
export async function webhook(req: Request, env: Env) {
  if (!paymentsOn(env)) throw new ApiError(404, 'payments_off', 'This site does not take payments.');
  const body = await req.text();
  if (body.length > 256_000) throw new ApiError(413, 'too_large', 'Event too large.');
  if (!(await verifyStripeSignature(req.headers.get('stripe-signature'), body, env.STRIPE_WEBHOOK_SECRET!))) throw new ApiError(400, 'bad_signature', 'The signature does not match.');
  let event: { type?: string; data?: { object?: Row } };
  try { event = JSON.parse(body); } catch { throw new ApiError(400, 'invalid_request', 'The event is not valid JSON.'); }
  const o = event.data?.object ?? {};
  const now = Date.now();
  if ((event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') && o.payment_status === 'paid') {
    // Trust our own row for who bought what and for how much, and check Stripe charged exactly that.
    const p = await env.DB.prepare('SELECT * FROM payments WHERE session_id=?').bind(String(o.id)).first<Row>();
    if (!p) return json({ received: true, ignored: 'unknown session' });
    if (o.amount_total !== p.amount || String(o.currency).toLowerCase() !== p.currency || o.client_reference_id !== p.account_id) {
      console.error(JSON.stringify({ event: 'payments.mismatch', session: p.session_id }));
      return json({ received: true, ignored: 'mismatch' });
    }
    // Already owned when the payment arrived (bought with points meanwhile, or paid twice): keep the record, and give the money back.
    const owned = p.status === 'open' && !!(await env.DB.prepare('SELECT 1 FROM reward_items WHERE account_id=? AND item_id=?').bind(p.account_id, p.item_id).first());
    await env.DB.batch([
      env.DB.prepare(`UPDATE payments SET status='paid', paid_at=?2, payment_intent=?3 WHERE session_id=?1 AND status='open'`).bind(p.session_id, now, o.payment_intent ?? null),
      env.DB.prepare(`INSERT OR IGNORE INTO reward_items(account_id,item_id,at) SELECT ?1,?2,?3 WHERE EXISTS (SELECT 1 FROM payments WHERE session_id=?4 AND status='paid')`)
        .bind(p.account_id, p.item_id, now, p.session_id),
    ]);
    if (owned) {
      const refund = o.payment_intent ? await refundPayment(env.STRIPE_SECRET_KEY!, String(o.payment_intent), p.session_id) : 'no payment intent';
      console.error(JSON.stringify({ event: 'payments.duplicate', session: p.session_id, refund }));
      return json({ received: true, duplicate: p.item_id, refund });
    }
    return json({ received: true, granted: p.item_id });
  }
  if (event.type === 'charge.refunded' && o.refunded === true && o.payment_intent) {
    const p = await env.DB.prepare(`SELECT * FROM payments WHERE payment_intent=? AND status='paid'`).bind(String(o.payment_intent)).first<Row>();
    if (!p) return json({ received: true, ignored: 'unknown payment' });
    // The item goes, unless it was also bought with points.
    await env.DB.batch([
      env.DB.prepare(`UPDATE payments SET status='refunded', refunded_at=?2 WHERE session_id=?1 AND status='paid'`).bind(p.session_id, now),
      env.DB.prepare(`DELETE FROM reward_items WHERE account_id=?1 AND item_id=?2
        AND NOT EXISTS (SELECT 1 FROM reward_ledger WHERE account_id=?1 AND kind='purchase' AND ref=?2)
        AND NOT EXISTS (SELECT 1 FROM payments WHERE account_id=?1 AND item_id=?2 AND status='paid')`).bind(p.account_id, p.item_id),
    ]);
    return json({ received: true, revoked: p.item_id });
  }
  return json({ received: true });
}

/** The key holder's payments, newest first. */
export async function mine(req: Request, env: Env) {
  const account = await authAccount(req, env);
  const rows = (await env.DB.prepare('SELECT item_id, amount, currency, status, created_at, paid_at, refunded_at FROM payments WHERE account_id=? AND status<>\'open\' ORDER BY created_at DESC LIMIT 100').bind(account).all<Row>()).results;
  return json({ items: rows.map(r => ({ itemId: r.item_id, amount: r.amount, currency: r.currency, status: r.status, at: r.paid_at ?? r.created_at, refundedAt: r.refunded_at })) });
}
