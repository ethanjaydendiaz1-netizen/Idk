// A real native engine through the desktop worker: register by hash, self-test and approve, analyse, and refuse a changed file.
// Needs the pinned Stockfish 19 at native/stockfish-19 (node scripts/fetch-engines.mjs --only stockfish-19). Without it the test says so and stops.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

const BIN = process.env.UCRN_NATIVE_ENGINE ?? 'native/stockfish-19';
if (!existsSync(BIN)) { console.log(`Native end-to-end: SKIPPED, no engine binary at ${BIN}.`); process.exit(0); }
const exec = promisify(execFile);
const dir = newState(); migrate(dir);
const srv = await start(dir, 8915, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const tmp = mkdtempSync(join(tmpdir(), 'ucrn-native-e2e-'));
const step = name => console.log(`  ok  ${name}`);
let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return { status: res.status, body: await res.json() };
}
const worker = (args, env = {}) => exec(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, ...args], { env: { ...process.env, ...env }, timeout: 280_000 }).then(r => ({ code: 0, out: r.stdout + r.stderr }), e => ({ code: e.code, out: (e.stdout ?? '') + (e.stderr ?? '') }));

try {
  await api('/admin/session', { secret: SECRET });
  const hashed = await exec(process.execPath, ['dist/reference-worker.mjs', '--hash', BIN]);
  const file = JSON.parse(hashed.stdout);
  assert.match(file.sha256, /^[0-9a-f]{64}$/);
  step(`hashed the engine: ${file.sizeBytes.toLocaleString()} bytes`);

  const eng = (await api('/engines', { name: 'Stockfish (native)', category: 'nnue', license: 'GPL-3.0', developer: 'The Stockfish developers', repositoryUrl: 'https://github.com/official-stockfish/Stockfish' })).body.id;
  const made = await api(`/engines/${eng}/versions`, { version: '19', build: { label: 'native x86-64', environment: 'native', platforms: 'Linux x86-64', provenance: 'official-stockfish release sf_19', status: 'registered', files: [file] } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const buildId = made.body.buildId;

  // Before approval nothing may run it.
  const early = await worker(['--native', BIN, '--drain']);
  assert.equal(early.code, 1); assert.match(early.out, /not an approved native build/);
  step('a registered build that is not approved yet is not run');

  const approved = await worker(['--native', BIN, '--approve-build', buildId], { UCRN_ADMIN_SECRET: SECRET });
  assert.equal(approved.code, 0, approved.out); assert.match(approved.out, /Approved Stockfish \(native\) 19/);
  const listed = (await api('/builds')).body.items.find(b => b.id === buildId);
  assert.equal(listed.status, 'approved');
  assert.deepEqual([listed.capabilities.multipv, listed.capabilities.searchmoves, listed.capabilities.wdl], [true, true, true]);
  step(`self-test on the real engine passed: ${listed.capabilities.idName}; repeat search ${listed.capabilities.repeatable}`);

  const positions = ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'];
  const exp = (await api('/experiments', { kind: 'analysis', name: 'native', engines: [{ buildId, limit: { type: 'nodes', value: 50_000 } }], positions, replicas: 1, multipv: 2 })).body.id;
  await api(`/experiments/${exp}/start`, undefined, 'POST');
  const ran = await worker(['--native', BIN, '--drain']);
  assert.equal(ran.code, 0, ran.out);
  assert.equal((await api(`/experiments/${exp}`)).body.status, 'completed');
  const items = (await api(`/experiments/${exp}/results`)).body.items;
  assert.equal(items.length, 4); assert(items.every(i => i.status === 'accepted'));
  assert(items.every(i => i.lines.length >= 1 && /native/.test(i.environment.userAgentFamily)));
  const mated = items.find(i => i.fen.startsWith('rnb1kbnr'));
  assert.equal(mated.lines[0].fromWhite.score.type, 'mate'); // the position is already checkmate for white; a real engine says so
  step('four positions analysed by the real engine, all accepted by the server');

  // A single changed byte makes it a different file.
  const changed = join(tmp, 'stockfish-changed'); copyFileSync(BIN, changed); appendFileSync(changed, Buffer.from([0]));
  const refused = await worker(['--native', changed, '--drain']);
  assert.equal(refused.code, 1); assert.match(refused.out, /not an approved native build/);
  step('the same engine with one byte added is refused');

  console.log('Native end-to-end: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { srv.stop(); remove(dir); rmSync(tmp, { recursive: true, force: true }); }
