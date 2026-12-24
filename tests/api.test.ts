import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RELEASE_PACKAGES } from '../src/shared/release.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRET, sql, start } from './server.mjs';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
let dir: string, srv: any, cookie = '';

async function call(path: string, o: { method?: string; body?: unknown; raw?: string; headers?: Record<string, string>; auth?: boolean; origin?: string | null } = {}) {
  const method = o.method ?? (o.body !== undefined || o.raw !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = {};
  if (o.body !== undefined || o.raw !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && o.origin !== null) headers.origin = o.origin ?? srv.url;
  if (o.auth !== false && cookie) headers.cookie = cookie;
  const res = await fetch(`${srv.url}/api${path}`, { method, headers: { ...headers, ...o.headers }, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)) });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}
const key = () => ({ 'idempotency-key': crypto.randomUUID() });
const engine = { name: 'Stockfish', category: 'nnue', license: 'GPL-3.0' };
let engineId = '', buildId = '', experimentId = '';

beforeAll(async () => { dir = newState(); migrate(dir); srv = await start(dir, 8790); }, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

describe('API against the built worker and a local D1', () => {
  it('reports health', async () => {
    const r = await call('/health');
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ status: 'ok', schemaVersion: 17, source: null, contact: null });
    expect(r.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
  });
  it('starts empty, with no invented figures', async () => expect((await call('/overview')).body).toMatchObject({ engines: 0, experiments: 0, recentExperiments: [] }));
  it('refuses unauthenticated writes', async () => expect((await call('/engines', { body: engine, headers: key() })).status).toBe(401));
  it('refuses a wrong secret', async () => expect((await call('/admin/session', { body: { secret: 'nope' } })).status).toBe(401));
  it('refuses sign-in without an Origin', async () => expect((await call('/admin/session', { body: { secret: SECRET }, origin: null })).status).toBe(403));
  it('signs in with a locked-down cookie', async () => {
    const r = await call('/admin/session', { body: { secret: SECRET } });
    expect(r.status).toBe(200);
    const set = r.headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly/); expect(set).toMatch(/SameSite=Strict/);
    cookie = set.split(';')[0]!;
    expect((await call('/admin/session')).body.admin).toBe(true);
  });
  it('rejects a forged or expired cookie', async () => {
    for (const c of ['ucrn_admin=9999999999.AAAA', cookie.replace(/=(\d+)\./, '=9999999999.'), 'ucrn_admin=1.AAAA'])
      expect((await call('/admin/session', { auth: false, headers: { cookie: c } })).body.admin).toBe(false);
  });
  it('refuses cross-origin writes even with a session', async () => expect((await call('/engines', { body: engine, headers: key(), origin: 'https://evil.example' })).status).toBe(403));
  it('validates bodies', async () => {
    expect((await call('/engines', { body: { ...engine, extra: 1 }, headers: key() })).status).toBe(422);
    expect((await call('/engines', { raw: '{nope', headers: key() })).status).toBe(400);
    expect((await call('/engines', { raw: JSON.stringify({ description: 'x'.repeat(20_000) }), headers: key() })).status).toBe(413);
    expect((await call('/engines', { body: engine })).status).toBe(400);
  });
  it('creates an engine exactly once per idempotency key', async () => {
    const headers = key();
    const [a, b] = await Promise.all([call('/engines', { body: engine, headers }), call('/engines', { body: engine, headers })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id); engineId = a.body.id;
    expect((await call('/engines', { body: { ...engine, name: 'Other' }, headers })).status).toBe(409);
    expect((await call('/engines', { body: { ...engine, name: 'STOCKFISH' }, headers: key() })).status).toBe(409);
    expect((await call('/engines')).body.items).toHaveLength(1);
  });
  it('adds a build with its file hashes, and rolls back a conflicting one', async () => {
    const body = { version: '19', build: { label: 'lite single', environment: 'browser_wasm', platforms: 'modern browsers', provenance: 'npm stockfish 19.0.1', status: 'registered',
      files: [{ path: 'stockfish-19-lite-single.wasm', role: 'binary', sizeBytes: 1845971, sha256: 'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de' }] } };
    const r = await call(`/engines/${engineId}/versions`, { body, headers: key() });
    expect(r.status).toBe(201); buildId = r.body.buildId;
    expect((await call(`/engines/${engineId}/versions`, { body, headers: key() })).status).toBe(409);
    const got = (await call(`/engines/${engineId}`)).body;
    expect(got.versions).toHaveLength(1);
    expect(got.versions[0].build.files[0].sha256).toMatch(/^ee4f/);
  });
  it('creates a configured experiment with a reproducibility hash', async () => {
    const body = { kind: 'analysis', name: 'Opening check', engines: [{ buildId, limit: { type: 'nodes', value: 500000 } }], positions: [START] };
    const a = await call('/experiments', { body, headers: key() });
    expect(a.status).toBe(201); expect(a.body.status).toBe('configured'); experimentId = a.body.id;
    const b = await call('/experiments', { body: { ...body, name: 'Same setup, new title' }, headers: key() });
    const hash = async (id: string) => (await call(`/experiments/${id}`)).body.configHash;
    expect(await hash(a.body.id)).toBe(await hash(b.body.id));
  });
  it('keeps an incomplete experiment as a draft and rejects bad input', async () => {
    expect((await call('/experiments', { body: { kind: 'match', name: 'later' }, headers: key() })).body.status).toBe('draft');
    expect((await call('/experiments', { body: { kind: 'analysis', name: 'x', positions: ['bad'] }, headers: key() })).body.error.message).toContain('Position 1:');
    expect((await call('/experiments', { body: { kind: 'analysis', name: 'x', engines: [{ buildId: 'bld_000', limit: { type: 'nodes', value: 1 } }] }, headers: key() })).status).toBe(422);
  });
  it('paginates without gaps or repeats', async () => {
    const seen: string[] = []; let cursor = '';
    do { const r = await call(`/experiments?limit=1${cursor}`); seen.push(...r.body.items.map((x: any) => x.id)); cursor = r.body.nextCursor ? `&cursor=${r.body.nextCursor}` : ''; } while (cursor);
    expect(new Set(seen).size).toBe(3); expect(seen).toHaveLength(3);
    expect((await call('/experiments?limit=0')).status).toBe(400);
  });
  it('revokes a build and then refuses it in new experiments', async () => {
    expect((await call(`/builds/${buildId}/revoke`, { method: 'POST' })).status).toBe(200);
    expect((await call('/builds')).body.items).toHaveLength(0);
    expect((await call('/experiments', { body: { kind: 'analysis', name: 'y', engines: [{ buildId, limit: { type: 'nodes', value: 1 } }] }, headers: key() })).status).toBe(422);
  });
  it('approves only registered builds whose files are in this release', async () => {
    const report = { idName: 'Stockfish 19 Lite WASM', uciOptions: ['Hash', 'MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: true, limits: ['nodes'], repeatable: 'exact' } };
    const files = RELEASE_PACKAGES[0]!.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 }));
    const add = async (label: string, f: unknown[], status = 'registered') => (await call(`/engines/${engineId}/versions`, { headers: key(), body: { version: '19', build: { label, environment: 'browser_wasm', platforms: 'web', provenance: 'npm', status, files: f } } })).body.buildId as string;
    const good = await add('shipped', files), wrong = await add('tampered', files.map(f => ({ ...f, sha256: 'b'.repeat(64) }))), planned = await add('planned', [], 'planned');
    const approve = (id: string, body: unknown = report, auth = true) => call(`/builds/${id}/approve`, { body, auth });
    expect((await approve(good, report, false)).status).toBe(401);
    expect((await approve(good, { ...report, capabilities: { ...report.capabilities, repeatable: 'always' } })).status).toBe(422);
    expect((await approve(wrong)).body.error.code).toBe('not_in_release');
    expect((await approve(planned)).status).toBe(409);
    expect((await approve(buildId)).status).toBe(409); // revoked earlier
    expect((await approve(good)).body.status).toBe('approved');
    const listed = (await call('/builds')).body.items;
    expect(listed.find((b: any) => b.id === good)).toMatchObject({ status: 'approved', runtime: { base: '/engines/stockfish-19-lite-single/' }, capabilities: { wdl: true } });
    expect(listed.find((b: any) => b.id === wrong).runtime).toBeNull();
  });
  it('serves engine files and licence with isolation headers', async () => {
    for (const f of RELEASE_PACKAGES[0]!.files) {
      const res = await fetch(`${srv.url}/engines/stockfish-19-lite-single/${f.path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect((await res.arrayBuffer()).byteLength).toBe(f.sizeBytes);
    }
    expect((await fetch(`${srv.url}/engines/stockfish-19-lite-single/SOURCE.txt`)).status).toBe(200);
  });
  it('returns consistent errors', async () => {
    expect((await call('/nothing')).body.error.code).toBe('not_found');
    expect((await call('/engines/eng_dead')).status).toBe(404);
    expect((await call('/engines', { method: 'DELETE' })).status).toBe(405);
  });
  it('keeps data across a restart and records an audit trail', async () => {
    await srv.stop();
    srv = await start(dir, 8791);
    expect((await call('/engines')).body.items[0].id).toBe(engineId);
    expect((await call(`/experiments/${experimentId}`)).status).toBe(200);
    const actions = sql(dir, 'SELECT action FROM audit_events')[0].results.map((x: any) => x.action);
    for (const a of ['admin.login', 'admin.login_failed', 'engine.create', 'build.create', 'experiment.create', 'build.revoke']) expect(actions).toContain(a);
  }, 60_000);
  it('limits repeated failed sign-ins', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await call('/admin/session', { body: { secret: 'wrong' } })).status);
    expect(codes.at(-1)).toBe(429);
  });
  it('reports storage failure clearly', async () => {
    const empty = newState();
    const bare = await start(empty, 8792, { SOURCE_URL: 'https://example.org/source', CONTACT: 'javascript:alert(1)' });
    try {
      const h = await fetch(`${bare.url}/api/health`);
      // The owner's link is passed on; something that is neither an https address nor an email address is not.
      expect(h.status).toBe(503); expect(await h.json()).toMatchObject({ status: 'degraded', source: 'https://example.org/source', contact: null });
      const list = await fetch(`${bare.url}/api/engines`);
      expect(list.status).toBe(503); expect(((await list.json()) as any).error.code).toBe('storage_unavailable');
      const login = await fetch(`${bare.url}/api/admin/session`, { method: 'POST', headers: { origin: bare.url, 'content-type': 'application/json' }, body: '{"secret":"x"}' });
      expect(login.status).toBe(503); expect(((await login.json()) as any).error.code).toBe('admin_not_configured');
    } finally { await bare.stop(); remove(empty); }
  }, 60_000);
});
