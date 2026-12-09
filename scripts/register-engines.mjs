#!/usr/bin/env node
// Registers catalogue engines on a UCRN server as native builds (an administrator step), and prints how to approve each one.
//   UCRN_ADMIN_SECRET=... node scripts/register-engines.mjs --server https://your-ucrn.example [--only id,id] [--dir native]
// Registering records a hash. It does not make anything runnable: a build still has to be approved by running its self-test.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { server: { type: 'string' }, only: { type: 'string' }, dir: { type: 'string', default: 'native' }, help: { type: 'boolean' } } });
if (values.help || !values.server) { console.log('UCRN_ADMIN_SECRET=... node scripts/register-engines.mjs --server URL [--only id,id] [--dir native]'); process.exit(values.help ? 0 : 1); }
const secret = process.env.UCRN_ADMIN_SECRET;
if (!secret) { console.error('Set UCRN_ADMIN_SECRET.'); process.exit(1); }
const origin = new URL(values.server).origin;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(join(root, 'engines/catalog.json'), 'utf8'));
const want = values.only ? new Set(values.only.split(',').map(s => s.trim())) : null;
const chosen = catalog.engines.filter(e => !want || want.has(e.id));
if (want && chosen.length !== want.size) { console.error('Some of those ids are not in engines/catalog.json.'); process.exit(1); }

const sess = await fetch(`${origin}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ secret }) });
if (!sess.ok) { console.error(`The administrator sign-in was refused (${sess.status}).`); process.exit(1); }
const cookie = (sess.headers.get('set-cookie') ?? '').split(';')[0];
const call = async (method, path, body) => {
  const res = await fetch(`${origin}/api${path}`, { method, headers: { 'content-type': 'application/json', origin, cookie, 'idempotency-key': crypto.randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const have = id => { const f = join(resolve(values.dir), id); return existsSync(f) ? createHash('sha256').update(readFileSync(f)).digest('hex') : null; };
/** Reads every engine, a page at a time. A failed read stops the script rather than looking like "no engines". */
async function allEngines() {
  const found = [];
  let cursor = '';
  do {
    const r = await call('GET', `/engines?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (r.status !== 200) { console.error(`Could not list the engines (${r.status}): ${r.body?.error?.message ?? 'no answer'}`); process.exit(1); }
    found.push(...r.body.items);
    cursor = r.body.nextCursor ?? '';
  } while (cursor);
  return found;
}
let engines = await allEngines();
for (const e of chosen) {
  const local = have(e.savedAs);
  if (local && local !== e.binary.sha256) { console.error(`${e.id}: the file in ${values.dir}/ is not the pinned one. Run scripts/fetch-engines.mjs --force first.`); process.exit(1); }
  let eng = engines.find(x => x.name === e.engine);
  if (!eng) {
    const made = await call('POST', '/engines', { name: e.engine, description: '', developer: e.developer, category: e.category, repositoryUrl: e.repositoryUrl, license: e.license });
    if (made.status !== 201) { console.error(`${e.id}: could not register the engine: ${made.body?.error?.message ?? made.status}`); process.exit(1); }
    engines = await allEngines();
    eng = engines.find(x => x.name === e.engine);
    if (!eng) { console.error(`${e.id}: the engine was created but is not in the list.`); process.exit(1); }
  }
  const res = await call('POST', `/engines/${eng.id}/versions`, { version: e.version, build: {
    label: e.label, environment: 'native', platforms: e.platforms, requirements: e.requirements, provenance: e.provenance, status: 'registered',
    files: [{ path: 'engine', role: 'binary', sizeBytes: e.binary.sizeBytes, sha256: e.binary.sha256 }] } });
  console.log(`${e.id.padEnd(24)} ${res.status === 201 ? 'registered' : res.status === 409 ? 'already registered' : `FAILED ${res.status}: ${res.body?.error?.message}`}`);
}
const listed = await call('GET', '/builds');
if (listed.status !== 200) { console.error(`Could not list the builds (${listed.status}).`); process.exit(1); }
const builds = listed.body.items;
console.log('\nTo approve (on a computer that has the file, after fetch-engines):');
for (const e of chosen) {
  const b = builds.find(x => x.engine === e.engine && x.version === e.version && x.label === e.label && x.environment === 'native');
  if (b) console.log(`  ${b.status.padEnd(10)} UCRN_ADMIN_SECRET=... node dist/reference-worker.mjs --server ${origin} --native ${join(values.dir, e.savedAs)} --approve-build ${b.id}`);
}
