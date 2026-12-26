// The folder for Cloudflare's drag-and-drop uploader, run as a Pages project from the files that would be uploaded.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { checkFolder, splitSql } from '../scripts/upload-folder.mjs';
import { migrate, newState, remove, sql, startUpload } from './server.mjs';

const OUT = 'dist/ucrn-upload', dirs: string[] = [], servers: { stop: () => Promise<unknown> }[] = [];
const state = () => { const d = newState(); dirs.push(d); return d; };
const up = async (...a: Parameters<typeof startUpload>) => { const s = await startUpload(...a); servers.push(s); return s; };
afterAll(async () => { for (const s of servers) await s.stop(); for (const d of dirs) remove(d); });
const files = (dir: string) => readdirSync(dir, { recursive: true }).map(String).filter(f => statSync(`${dir}/${f}`).isFile()).sort();
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const schema = (dir: string) => (sql(dir, "SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name")[0].results as { name: string; sql: string }[])
  .map(x => [x.name, x.sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ')]);
const applied = (dir: string) => (sql(dir, 'SELECT name FROM d1_migrations ORDER BY id')[0].results as { name: string }[]).map(x => x.name);
const MIGRATIONS = readdirSync('migrations').filter(f => f.endsWith('.sql')).sort();

describe('the folder', () => {
  it('has at most 20 files, none over 25 MiB, and nothing the uploader refuses', () => {
    expect(checkFolder(OUT)).toBeLessThanOrEqual(20);
    expect(files(OUT).filter(f => /wrangler|package|node_modules|\.vars|\.sql$|\.ts$/.test(f))).toEqual([]);
  });
  it('has a server that is complete in one file', async () => {
    const r = await build({ entryPoints: [`${OUT}/_worker.js`], bundle: true, write: false, metafile: true, format: 'esm', packages: 'external', logLevel: 'silent' });
    expect(Object.values(r.metafile.inputs).flatMap(i => i.imports)).toEqual([]);
  });
});

describe('splitting migrations into statements', () => {
  it('keeps triggers, text and comments whole', () => {
    expect(splitSql("CREATE TABLE a(x); -- one; two\nINSERT INTO a VALUES('p;q''r;');\nCREATE TRIGGER t BEFORE DELETE ON a BEGIN SELECT RAISE(ABORT, 'no; never'); SELECT 1; END;\nUPDATE a SET x=1;"))
      .toEqual(['CREATE TABLE a(x)', "INSERT INTO a VALUES('p;q''r;')", "CREATE TRIGGER t BEFORE DELETE ON a BEGIN SELECT RAISE(ABORT, 'no; never'); SELECT 1; END", 'UPDATE a SET x=1']);
    expect(() => splitSql('CREATE TABLE a(x)')).toThrow('middle of a statement');
  });
});

describe('run as a Pages project', () => {
  it('serves every file of the site unchanged, and makes the same tables as the migrations', async () => {
    const dir = state(), s = await up(dir, 8940);
    const first = await Promise.all(Array.from({ length: 8 }, () => fetch(`${s.url}/api/overview`).then(r => r.status)));
    expect(first).toEqual(Array(8).fill(200));
    expect(await (await fetch(`${s.url}/api/health`)).json()).toMatchObject({ status: 'ok', schemaVersion: MIGRATIONS.length });

    const wrong: string[] = [];
    for (const f of files('public').filter(f => f !== '_headers')) {
      const r = await fetch(`${s.url}/${f}`), body = new Uint8Array(await r.arrayBuffer());
      if (r.status !== 200 || hash(body) !== hash(readFileSync(`public/${f}`)) || r.headers.get('cross-origin-embedder-policy') !== 'require-corp' || !r.headers.get('etag')) wrong.push(f);
    }
    expect(wrong).toEqual([]);
    const svg = await fetch(`${s.url}/pieces/cburnett/wK.svg`), tag = svg.headers.get('etag')!;
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    for (const seen of [tag, `W/${tag}`]) expect((await fetch(`${s.url}/pieces/cburnett/wK.svg`, { headers: { 'if-none-match': seen } })).status).toBe(304);
    expect((await fetch(`${s.url}/student.js`)).headers.get('content-type')).toContain('javascript');
    expect((await fetch(`${s.url}/pieces/cburnett/none.svg`)).status).toBe(404);
    expect((await fetch(`${s.url}/toString`)).status).toBe(404);

    const usual = state();
    migrate(usual);
    expect(schema(dir)).toEqual(schema(usual));
    expect(applied(dir)).toEqual(MIGRATIONS);
    expect(applied(usual)).toEqual(MIGRATIONS);
    migrate(dir); // Wrangler finds nothing left to do
    expect(applied(dir)).toEqual(MIGRATIONS);
  }, 120_000);

  it('brings an older database up to date and keeps what is in it', async () => {
    const dir = state(), old = 12;
    writeFileSync(`${dir}/old.sql`, MIGRATIONS.slice(0, old).map(f => readFileSync(`migrations/${f}`, 'utf8')).join('\n'));
    execFileSync('node_modules/.bin/wrangler', ['d1', 'execute', 'ucrn', '--local', '--persist-to', dir, '--file', `${dir}/old.sql`], { env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' }, stdio: 'pipe' });
    sql(dir, "INSERT INTO engines(id,name,license,category,created_at) VALUES('eng_0123456789abcdef0123','Kept','MIT','unknown',1)");
    const s = await up(dir, 8941);
    expect((await (await fetch(`${s.url}/api/engines`)).json() as { items: { name: string }[] }).items.map(e => e.name)).toEqual(['Kept']);
    expect(await (await fetch(`${s.url}/api/health`)).json()).toMatchObject({ status: 'ok', schemaVersion: MIGRATIONS.length });
    expect(applied(dir)).toEqual(MIGRATIONS);
  }, 120_000);

  it('does the minute’s work without a timer', async () => {
    const dir = state();
    migrate(dir);
    sql(dir, `INSERT INTO play_games(id,variant,start_fen,fens,status,initial_ms,increment_ms,white_ms,black_ms,created_at,updated_at) VALUES('game_0123456789abcdef0123','standard','x','["x"]','open',0,0,0,0,1,1)`);
    const s = await up(dir, 8942);
    expect((await fetch(`${s.url}/api/health`)).status).toBe(200);
    let g: { status?: string } = {};
    for (let i = 0; i < 20 && g.status !== 'aborted'; i++) { await new Promise(r => setTimeout(r, 300)); g = sql(dir, 'SELECT status, reason FROM play_games')[0].results[0]; }
    expect(g).toEqual({ status: 'aborted', reason: 'nobody joined' });
  }, 60_000);

  it('tells the owner what to do while no database is connected', async () => {
    const s = await up(state(), 8943, {}, false), page = await fetch(`${s.url}/`), text = await page.text();
    expect(page.status).toBe(503);
    expect(text).toContain('connect its database'); expect(text).toContain('ADMIN_SECRET');
    const api = await fetch(`${s.url}/api/engines`);
    expect(api.status).toBe(503); expect((await api.json() as { error: { code: string } }).error.code).toBe('database_missing');
    expect((await fetch(`${s.url}/app.css`)).status).toBe(200);
  }, 60_000);
});
