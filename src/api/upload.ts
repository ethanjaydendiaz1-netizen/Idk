import type { ExecutionContext } from '@cloudflare/workers-types';
import { UPLOAD } from 'virtual:upload';
import { ApiError, SECURITY_HEADERS, type Env } from './http.ts';

// What the folder made for Cloudflare's drag-and-drop uploader (scripts/upload-folder.mjs) has to do for itself, because nobody runs
// a command for it: hand out the files inside its packs, make the database's tables, and do the minute's work without a timer.
// In the ordinary build UPLOAD is null and none of this runs.

const packs = new Map<string, ArrayBuffer>();

/** A file of the site, or null when there is none at this address. */
export async function siteFile(req: Request, env: Env, url: URL): Promise<Response | null> {
  if (!UPLOAD || !Object.hasOwn(UPLOAD.files, url.pathname)) return null;
  const f = UPLOAD.files[url.pathname]!;
  // Cloudflare serves these by itself (_routes.json); this is for the case that it asks the server first.
  if (!f) { const r = await env.ASSETS!.fetch(req.url, { method: req.method, headers: req.headers }); return new Response(r.body as BodyInit | null, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...SECURITY_HEADERS } }); }
  const [name, from, size, type, tag] = f, fixed = /^\/(pieces|figures|textures|brand|puzzles)\//.test(url.pathname);
  const headers = { ...SECURITY_HEADERS, 'content-type': type, etag: `"${tag}"`, 'cache-control': fixed ? 'public, max-age=86400' : 'no-cache' };
  if (req.headers.get('if-none-match')?.includes(`"${tag}"`)) return new Response(null, { status: 304, headers });
  let pack = packs.get(name);
  if (!pack) {
    const r = await env.ASSETS!.fetch(new URL(`/packs/${name}.bin`, url).href);
    if (!r.ok) throw new Error(`packs/${name}.bin answered ${r.status}`);
    packs.set(name, pack = await r.arrayBuffer());
  }
  return new Response(req.method === 'HEAD' ? null : new Uint8Array(pack, from, size), { headers });
}

let ready = false, lastMinute = 0;
/** Before each API request: the tables exist and are up to date, and the minute's work is done if it is due. */
export async function prepare(env: Env, ctx: ExecutionContext, minute: (env: Env) => Promise<void>): Promise<void> {
  if (!UPLOAD) return;
  if (!env.DB) throw new ApiError(503, 'database_missing', 'This site is not connected to its database yet. Its owner can see how on the front page.');
  if (!ready) { await migrate(env, UPLOAD.migrations); ready = true; }
  const now = Date.now();
  if (now - lastMinute >= 60_000) { lastMinute = now; ctx.waitUntil(minute(env)); }
}

async function version(env: Env): Promise<number> {
  try { return (await env.DB.prepare('SELECT version FROM schema_meta').first<{ version: number }>())?.version ?? 0; }
  catch (e) { if (/no such table/i.test(String(e))) return 0; throw e; }
}
/**
 * Migration number n leaves the schema at version n. Each runs in one transaction together with its entry in Wrangler's own list
 * of applied migrations, so either tool can carry on after the other, and of two requests at once only one gets through.
 */
async function migrate(env: Env, all: [name: string, statements: string[]][]): Promise<void> {
  for (let at = await version(env); at < all.length;) {
    try {
      await env.DB.batch([
        env.DB.prepare('CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)'),
        ...all.slice(0, at).map(([name]) => env.DB.prepare('INSERT INTO d1_migrations(name) SELECT ?1 WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name=?1)').bind(name)),
        env.DB.prepare('INSERT INTO d1_migrations(name) VALUES(?)').bind(all[at]![0]),
        ...all[at]![1].map(s => env.DB.prepare(s)),
      ]);
      at++;
    } catch (e) {
      const now = await version(env);
      if (now <= at) throw e;
      at = now;
    }
  }
}

/** The front page until the database is connected: only the owner is meant to see it. */
export function connectPage(env: Env): Response | null {
  if (!UPLOAD || env.DB) return null;
  const html = `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect the database</title><link rel="icon" href="/site/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/app.css"></head>
<body><main class="connect"><h1>The site is up. Now connect its database</h1>
<p>Players, games and settings are kept in a Cloudflare D1 database. In the Cloudflare dashboard:</p>
<ol><li>Open <b>Storage &amp; databases</b>, then <b>D1 SQL database</b>, and create a database. Any name will do.</li>
<li>Go back to this project under <b>Workers &amp; Pages</b>, open <b>Settings</b>, then <b>Bindings</b>, and add a <b>D1 database</b>. The variable name has to be <b>DB</b>, in capitals. Choose the database you made.</li>
<li>Under <b>Variables and secrets</b>, add two secrets: <b>ADMIN_SECRET</b> and <b>SESSION_KEY</b>. Each is a different random text of 24 characters or more. ADMIN_SECRET is what you sign in with, so keep a copy.</li>
<li>Make a new deployment by uploading the same folder again. New settings count only from the next deployment.</li></ol>
<p>Then open this page again. The site makes its own tables.</p></main></body></html>`;
  return new Response(html, { status: 503, headers: { ...SECURITY_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
