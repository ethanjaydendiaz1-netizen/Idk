import type { D1Database, Fetcher } from '@cloudflare/workers-types';
import type { z } from 'zod';

export interface Env {
  DB: D1Database;
  /** Cloudflare Pages only: the uploaded files. */
  ASSETS?: Fetcher;
  ADMIN_SECRET?: string;
  SESSION_KEY?: string;
  RELEASE?: string;
  /** Payments (optional; off unless both are set). Stripe's secret API key and the signing secret of the webhook endpoint. */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Optional: JSON {itemId: price in cents} replacing the default money prices, and the currency (default usd). */
  PAID_PRICES?: string;
  PAID_CURRENCY?: string;
  /** Test and development overrides; ignored in production. */
  LEASE_SECONDS?: string;
  REGISTER_PER_MINUTE?: string;
  PROPOSALS_PER_MINUTE?: string;
  PLAY_CREATE_PER_MINUTE?: string;
  /** How patches are tested (JSON, see patchPolicy in schemas.ts). Optional: every field has a default. */
  PATCH_POLICY?: string;
  /** Optional GitHub token, only to raise the rate limit when checking pull requests. Read-only access to public data is enough. */
  GITHUB_TOKEN?: string;
  /** Development only: where the GitHub API is, and how often linked pull requests are checked. */
  GITHUB_API?: string;
  UPSTREAM_CHECK_MS?: string;
  ENVIRONMENT?: string;
  /** Where visitors can get this site's source code (an https address), as its licence asks. */
  SOURCE_URL?: string;
  /** How visitors reach the owner: an https address or an email address. */
  CONTACT?: string;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public headers: Record<string, string> = {}) { super(message); }
}

export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

export async function readBody<S extends z.ZodType>(req: Request, schema: S, maxBytes = 16 * 1024): Promise<z.output<S>> {
  if (!req.headers.get('content-type')?.startsWith('application/json')) throw new ApiError(400, 'invalid_request', 'Send a JSON body with content-type application/json.');
  // Count bytes while streaming: content-length can be absent or wrong.
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new ApiError(413, 'payload_too_large', `The request body is larger than ${maxBytes / 1024} KB.`); }
    chunks.push(value);
  }
  let data: unknown;
  try { data = JSON.parse(await new Blob(chunks as BlobPart[]).text()); }
  catch { throw new ApiError(400, 'invalid_request', 'The body is not valid JSON.'); }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const msg = parsed.error.issues.slice(0, 5).map(i => `${(i.path[0] === 'positions' || i.path[0] === 'fens') && typeof i.path[1] === 'number' ? `Position ${i.path[1] + 1}` : i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    throw new ApiError(422, 'validation_failed', msg);
  }
  return parsed.data;
}

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;

export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Best effort only: Worker isolates do not share memory, so these are not firm global limits.
const hits = new Map<string, { n: number; reset: number }>();
export function rateLimit(key: string, perMinute: number): void {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.reset <= now) {
    if (hits.size > 5000) hits.clear();
    hits.set(key, { n: 1, reset: now + 60_000 });
  } else if (++h.n > perMinute) throw new ApiError(429, 'rate_limited', 'Too many requests. Try again in a minute.', { 'retry-after': '60' });
}
