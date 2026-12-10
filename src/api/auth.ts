import { ApiError, sha256, type Env } from './http.ts';

const SESSION_SECONDS = 8 * 3600;
const MIN_SECRET = 24;
const COOKIE = 'ucrn_admin';

export const adminConfigured = (env: Env) => (env.ADMIN_SECRET?.length ?? 0) >= MIN_SECRET && (env.SESSION_KEY?.length ?? 0) >= MIN_SECRET;

async function hmac(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** Constant-time for equal-length inputs; callers compare fixed-length digests. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Best effort only: Worker isolates do not share memory. The real defence is a long random ADMIN_SECRET.
const failures = new Map<string, { n: number; reset: number }>();

export async function login(req: Request, env: Env, secret: string): Promise<string> {
  if (!adminConfigured(env)) throw new ApiError(503, 'admin_not_configured', `Set ADMIN_SECRET and SESSION_KEY (at least ${MIN_SECRET} characters each) to enable administration.`);
  const ip = req.headers.get('cf-connecting-ip') ?? 'local';
  const now = Date.now();
  const f = failures.get(ip);
  if (f && f.reset > now && f.n >= 5) throw new ApiError(429, 'rate_limited', 'Too many failed attempts. Try again in a minute.', { 'retry-after': '60' });
  if (!same(await sha256(secret), await sha256(env.ADMIN_SECRET!))) {
    if (failures.size > 1000) failures.clear();
    failures.set(ip, f && f.reset > now ? { n: f.n + 1, reset: f.reset } : { n: 1, reset: now + 60_000 });
    await env.DB.prepare('INSERT INTO audit_events(at,actor,action) VALUES(?,?,?)').bind(now, 'anonymous', 'admin.login_failed').run();
    throw new ApiError(401, 'unauthorized', 'That administrator secret is not correct.');
  }
  failures.delete(ip);
  await env.DB.prepare('INSERT INTO audit_events(at,actor,action) VALUES(?,?,?)').bind(now, 'admin', 'admin.login').run();
  const exp = Math.floor(now / 1000) + SESSION_SECONDS;
  // The admin secret is part of the signed data, so rotating either secret ends every session.
  return sessionCookie(req, `${exp}.${await hmac(env.SESSION_KEY!, `${exp}:${env.ADMIN_SECRET}`)}`, SESSION_SECONDS);
}

export function sessionCookie(req: Request, value: string, maxAge: number): string {
  const url = new URL(req.url);
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  return `${COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${localHttp ? '' : '; Secure'}`;
}

export async function isAdmin(req: Request, env: Env): Promise<boolean> {
  if (!adminConfigured(env)) return false;
  const m = req.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([A-Za-z0-9_-]+)`));
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 < Date.now()) return false;
  return same(m[2]!, await hmac(env.SESSION_KEY!, `${exp}:${env.ADMIN_SECRET}`));
}

/** Writes must come from our own pages: matching Origin plus a valid session. */
export function checkOrigin(req: Request): void {
  if (req.headers.get('origin') !== new URL(req.url).origin) throw new ApiError(403, 'forbidden', 'Cross-origin or missing Origin header.');
}
/**
 * Reviewers approve fork owners and decide proposals, and nothing else. They hold a bearer token the administrator made for them
 * (only its hash is stored); a bearer token is never sent by a browser on its own, so these requests need no Origin check.
 * The administrator, signed in with the cookie, may do the same. Returns who acted, for the audit log.
 */
export async function requireReviewer(req: Request, env: Env): Promise<string> {
  const m = /^Bearer (ucrn_rv_[A-Za-z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '');
  if (m) {
    const r = await env.DB.prepare('SELECT id FROM reviewers WHERE token_hash=? AND revoked_at IS NULL').bind(await sha256(m[1]!)).first<{ id: string }>();
    if (!r) throw new ApiError(401, 'unauthorized', 'That reviewer token is not valid or was revoked.');
    return `reviewer:${r.id}`;
  }
  await requireAdmin(req, env);
  return 'admin';
}

export async function requireAdmin(req: Request, env: Env): Promise<void> {
  checkOrigin(req);
  if (!(await isAdmin(req, env))) throw new ApiError(401, 'unauthorized', 'Sign in as administrator to do this.');
}
