// The research library through the real server and a local D1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, files, START } from './client.ts';
import { checkLocation } from '../src/shared/schemas.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8900, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

const HASH = 'a'.repeat(64);
let n = 0;
const resource = async (o: Record<string, unknown> = {}) => (await a.call('/resources', { kind: 'network', name: `Net ${++n}`, description: 'a test network', creator: 'Someone', tags: ['maia', 'human-like'], ...o })).body.id as string;
const ver = (id: string, o: Record<string, unknown> = {}) => a.call(`/resources/${id}/versions`, { version: '1.0', license: 'GPL-3.0', source: 'github.com/example/net', format: 'pb', redistributable: true, location: 'https://example.org/net.pb', sha256: HASH, sizeBytes: 1234, ...o });
const raw = (path: string, init: RequestInit = {}) => fetch(`${srv.url}/api${path}`, { redirect: 'manual', ...init });
const detail = async (id: string) => (await (await raw(`/resources/${id}`)).json()) as any;

describe('what a link may be', () => {
  it('accepts https websites and nothing else', () => {
    expect(checkLocation('https://github.com/a/b/releases/download/v1/net.pb')).toBe('https://github.com/a/b/releases/download/v1/net.pb');
    for (const bad of ['http://example.org/x', 'javascript:alert(1)', 'ftp://example.org/x', 'https://user:pw@example.org/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.2/x', 'https://[::1]/x', 'https://printer.local/x', 'not a url', 'data:text/html,hi'])
      expect(() => checkLocation(bad), bad).toThrow();
  });
});

describe('recording a resource', () => {
  it('creates a resource and a version and shows them to anyone', async () => {
    const id = await resource();
    const v = await ver(id);
    expect(v.status).toBe(201);
    const d = await detail(id);
    expect(d).toMatchObject({ kind: 'network', tags: ['maia', 'human-like'] });
    expect(d.versions[0]).toMatchObject({ version: '1.0', redistributable: true, withdrawn: false, location: 'https://example.org/net.pb', sha256: HASH, knownFile: false });
    expect(d.versions[0].download).toBe(`/api/resources/${id}/versions/${v.body.id}/download`);
  });
  it('refuses a second resource of the same kind and name, and a second version of the same name', async () => {
    const id = await resource({ name: 'Twice' });
    expect((await a.call('/resources', { kind: 'network', name: 'Twice', creator: 'x' })).status).toBe(409);
    expect((await a.call('/resources', { kind: 'tool', name: 'Twice', creator: 'x' })).status).toBe(201);
    expect((await ver(id)).status).toBe(201);
    expect((await ver(id)).status).toBe(409);
  });
  it('makes the owner say whether it may be redistributed, and keeps a link only when it may', async () => {
    const id = await resource();
    const none = await ver(id, { redistributable: undefined });
    expect(none.status).toBe(422); expect(none.body.error.message).toMatch(/redistributable/);
    const locked = await ver(id, { redistributable: false });
    expect(locked.status).toBe(422); expect(locked.body.error.message).toMatch(/location/);
    expect((await ver(id, { redistributable: false, location: null, source: 'Licensed by the Example Lab; apply to them' })).status).toBe(201);
  });
  it('checks every field', async () => {
    const id = await resource();
    for (const bad of [{ location: 'http://example.org/x' }, { sha256: 'xyz' }, { sizeBytes: -1 }, { license: '' }, { datasetId: 'nope' }, { extra: 1 }])
      expect((await ver(id, bad)).status, JSON.stringify(bad)).toBe(422);
    expect((await a.call('/resources', { kind: 'film', name: 'x', creator: 'y' })).status).toBe(422);
    expect((await a.call('/resources', { kind: 'tool', name: 'x', creator: 'y', tags: ['Bad Tag!'] })).status).toBe(422);
    expect((await a.call('/resources/res_00000000/versions', { version: '1', license: 'l', source: 's', format: 'f', redistributable: true })).status).toBe(404);
  });
  it('refuses writes without an administrator session', async () => {
    const id = await resource();
    const anon = (path: string, body: unknown) => raw(path, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.url, 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify(body) });
    expect((await anon('/resources', { kind: 'tool', name: 'q', creator: 'x' })).status).toBe(401);
    expect((await anon(`/resources/${id}/versions`, { version: '1' })).status).toBe(401);
    expect((await anon(`/resources/${id}/versions/rv_0/withdraw`, {})).status).toBe(401);
  });
});

describe('who may download', () => {
  it('sends anyone on to a redistributable file', async () => {
    const id = await resource();
    const v = (await ver(id)).body.id;
    const r = await raw(`/resources/${id}/versions/${v}/download`);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('https://example.org/net.pb');
  });
  it('never downloads, and never shows a link for, a resource that may not be redistributed', async () => {
    const id = await resource();
    const v = (await ver(id, { redistributable: false, location: null, source: 'Ask the lab at lab.example.edu' })).body.id;
    const r = await raw(`/resources/${id}/versions/${v}/download`);
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).error.code).toBe('not_redistributable');
    const d = await detail(id);
    expect(d.versions[0]).toMatchObject({ redistributable: false, location: null, download: null, source: 'Ask the lab at lab.example.edu' });
  });
  it('cannot be tricked into keeping a link for something that may not be handed out, even by the database', async () => {
    const id = await resource();
    expect(() => sql(dir, `INSERT INTO resource_versions(id,resource_id,version,license,source,format,redistributable,location,created_at) VALUES('rv_dead01','${id}','x','l','s','f',0,'https://example.org/secret',1)`)).toThrow();
  });
  it('has nothing to send when only a description was recorded', async () => {
    const id = await resource({ kind: 'paper' });
    const v = (await ver(id, { location: null, sha256: null })).body.id;
    expect((await raw(`/resources/${id}/versions/${v}/download`)).status).toBe(404);
    expect((await detail(id)).versions[0].download).toBeNull();
  });
  it('a withdrawn version shows no link and cannot be downloaded, and stays on record', async () => {
    const id = await resource();
    const v = (await ver(id)).body.id;
    const w = await a.call(`/resources/${id}/versions/${v}/withdraw`, {});
    expect(w.status).toBe(200);
    expect(w.body.versions[0]).toMatchObject({ withdrawn: true, location: null, download: null });
    expect((await raw(`/resources/${id}/versions/${v}/download`)).status).toBe(410);
    const again = await a.call(`/resources/${id}/versions/${v}/withdraw`, {});
    expect(again.body.versions[0].withdrawnAt).toBe(w.body.versions[0].withdrawnAt);
    expect((await a.call(`/resources/${id}/versions/rv_00000000/withdraw`, {})).status).toBe(404);
  });
  it('records cannot be edited or deleted, apart from withdrawing a version once', async () => {
    const id = await resource();
    const v = (await ver(id)).body.id;
    expect(() => sql(dir, `UPDATE research_resources SET name='x' WHERE id='${id}'`)).toThrow();
    expect(() => sql(dir, `DELETE FROM research_resources WHERE id='${id}'`)).toThrow();
    expect(() => sql(dir, `UPDATE resource_versions SET license='MIT' WHERE id='${v}'`)).toThrow();
    expect(() => sql(dir, `UPDATE resource_versions SET redistributable=0, withdrawn_at=5 WHERE id='${v}'`)).toThrow();
    expect(() => sql(dir, `DELETE FROM resource_versions WHERE id='${v}'`)).toThrow();
    expect(sql(dir, `SELECT license, withdrawn_at FROM resource_versions WHERE id='${v}'`)[0].results).toEqual([{ license: 'GPL-3.0', withdrawn_at: null }]);
  }, 60_000);
});

describe('datasets in the library', () => {
  it('a version that points at a UCRN dataset takes that dataset’s answer, and a private dataset cannot be downloaded through it', async () => {
    const mk = async (redistributable: boolean) => {
      const d = (await a.call('/datasets', { name: `ds ${++n}`, source: 's', license: 'CC0-1.0', redistributable })).body.id as string;
      await a.call(`/datasets/${d}/positions`, { fens: [START] }); await a.call(`/datasets/${d}/freeze`, {});
      return d;
    };
    const open = await mk(true), closed = await mk(false);
    const id = await resource({ kind: 'dataset' });
    expect((await ver(id, { version: 'bad', datasetId: open, redistributable: true, location: null })).status).toBe(422);
    const vo = (await ver(id, { version: 'open', datasetId: open, redistributable: undefined, location: null })).body;
    const vc = (await ver(id, { version: 'closed', datasetId: closed, redistributable: undefined, location: null })).body;
    expect(vo.redistributable).toBe(true); expect(vc.redistributable).toBe(false);
    expect((await raw(`/resources/${id}/versions/${vo.id}/download`)).headers.get('location')).toBe(`/api/datasets/${open}/export`);
    expect((await raw(`/resources/${id}/versions/${vc.id}/download`)).status).toBe(403);
    expect((await ver(id, { version: 'ghost', datasetId: 'ds_00000000', redistributable: undefined, location: null })).status).toBe(422);
  }, 60_000);
});

describe('finding things', () => {
  it('filters by kind, tag and words, and says when a file is one UCRN has registered', async () => {
    const b = await a.approvedBuild('library');
    const known = files[0]!.sha256;
    const id = await resource({ kind: 'engine', name: 'Findable Fish', description: 'a quiet Stockfish build', creator: 'Ada', tags: ['nnue', 'wasm'] });
    await ver(id, { sha256: known, format: 'wasm' });
    expect((await detail(id)).versions[0].knownFile).toBe(true);
    expect(b).toBeTruthy();
    const list = async (q: string) => ((await (await raw(`/resources?${q}`)).json()) as any).items.map((i: any) => i.name);
    expect(await list('kind=engine&q=quiet')).toEqual(['Findable Fish']);
    expect(await list('tag=wasm')).toContain('Findable Fish');
    expect(await list('tag=nnue&kind=network')).toEqual([]);
    expect(await list('q=ADA')).toEqual(['Findable Fish']);
    expect(await list('q=zzzznothing')).toEqual([]);
    expect((await raw('/resources?kind=film')).status).toBe(422);
    const item = ((await (await raw('/resources?q=Findable')).json()) as any).items[0];
    expect(item).toMatchObject({ versions: 1, openVersions: 1 });
  });
});
