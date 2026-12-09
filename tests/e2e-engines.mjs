// Real engines, no stand-ins: the pinned catalogue engines are registered with scripts/register-engines.mjs, self-tested and approved
// by the desktop worker, then used for a disagreement comparison, a version-against-version match, and a threads/hash experiment.
// Needs the binaries from `node scripts/fetch-engines.mjs`. Without them the test says so and stops.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

const catalog = JSON.parse(readFileSync('engines/catalog.json', 'utf8')).engines;
const USE = ['stockfish-19', 'stockfish-17.1-avx2', 'reckless-0.9.0-avx2'].map(id => catalog.find(e => e.id === id));
const missing = USE.filter(e => !existsSync(`native/${e.savedAs}`));
if (missing.length) { console.log(`Real-engine end-to-end: SKIPPED, missing ${missing.map(e => `native/${e.savedAs}`).join(', ')} (node scripts/fetch-engines.mjs).`); process.exit(0); }
const [SF19, SF17, RECK] = USE;
const exec = promisify(execFile);
const dir = newState(); migrate(dir);
const srv = await start(dir, 8925, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const step = name => console.log(`  ok  ${name}`);
let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return { status: res.status, body: await res.json() };
}
const run = (file, args, env = {}, timeout = 500_000) => exec(process.execPath, [file, ...args], { env: { ...process.env, ...env }, timeout, maxBuffer: 20_000_000 })
  .then(r => ({ code: 0, out: r.stdout + r.stderr })).catch(e => ({ code: e.code ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') }));
const worker = (args, env = {}) => run('dist/reference-worker.mjs', ['--server', srv.url, ...args], env);
const files = e => ['--native', `native/${e.savedAs}`];
const buildOf = e => { const b = builds.find(x => x.engine === e.engine && x.version === e.version && x.label === e.label); assert(b, `no build for ${e.id}`); return b; };
let builds = [];

try {
  assert.equal((await api('/admin/session', { secret: SECRET })).status, 200);
  // 1. Registration by the script, twice: the second time changes nothing.
  const first = await run('scripts/register-engines.mjs', ['--server', srv.url, '--only', USE.map(e => e.id).join(',')], { UCRN_ADMIN_SECRET: SECRET });
  assert.equal(first.code, 0, first.out);
  assert.equal((first.out.match(/ registered$/gm) ?? []).length, 3, first.out);
  const again = await run('scripts/register-engines.mjs', ['--server', srv.url, '--only', USE.map(e => e.id).join(',')], { UCRN_ADMIN_SECRET: SECRET });
  assert.equal((again.out.match(/already registered/g) ?? []).length, 3, again.out);
  builds = (await api('/builds')).body.items;
  assert.equal(builds.filter(b => b.environment === 'native').length, 3);
  assert(builds.every(b => b.status === 'registered'));
  step('three real engines registered by script from the pinned catalogue; running it again changes nothing');

  // 2. Each is self-tested on the real program and approved. A registered build runs nothing until then.
  const early = await worker([...files(SF19), '--drain']);
  assert.equal(early.code, 1); assert.match(early.out, /not an approved native build/);
  for (const e of USE) {
    const approved = await worker([...files(e), '--approve-build', buildOf(e).id], { UCRN_ADMIN_SECRET: SECRET });
    assert.equal(approved.code, 0, approved.out);
    assert.match(approved.out, new RegExp(`Approved ${e.engine}`));
  }
  builds = (await api('/builds')).body.items;
  for (const e of USE) {
    const b = buildOf(e);
    assert.equal(b.status, 'approved');
    assert.equal(b.capabilities.idName, e.expectedIdName);
    console.log(`        ${e.id}: ${b.capabilities.idName}; lines ${b.capabilities.multipv}, restrict-to-move ${b.capabilities.searchmoves}, repeat ${b.capabilities.repeatable}`);
  }
  step('all three passed the self-test as the real programs and were approved');

  // 3. A genuine disagreement comparison: Stockfish 19 against Reckless 0.9.0, two jobs at once.
  const positions = [
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 0 6',
    '8/8/8/3k4/8/3K4/3P4/8 w - - 0 1',
    '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1',
    'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7',
    'rnbqkb1r/ppp2ppp/4pn2/3p4/2PP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 2 4',
  ];
  const cmp = await api('/experiments', { kind: 'analysis', name: 'Stockfish 19 against Reckless 0.9.0', researchQuestion: 'Where do they choose different moves?', compare: true, positions,
    engines: [{ buildId: buildOf(SF19).id, limit: { type: 'nodes', value: 100_000 } }, { buildId: buildOf(RECK).id, limit: { type: 'nodes', value: 100_000 } }] });
  assert.equal(cmp.status, 201, JSON.stringify(cmp.body));
  assert.equal((await api(`/experiments/${cmp.body.id}/start`, undefined, 'POST')).status, 200);
  const t0 = Date.now();
  const ran = await worker([...files(SF19), ...files(RECK), '--slots', '2', '--drain']);
  assert.equal(ran.code, 0, ran.out);
  assert.match(ran.out, /2 jobs at once/);
  const stance = ran.out.split('\n').find(l => /Native engines/.test(l));
  assert(stance, 'the worker says whether the engines are confined');
  console.log(`        ${stance}`);
  const after = (await api(`/experiments/${cmp.body.id}`)).body;
  assert.equal(after.status, 'completed', `${JSON.stringify(after.progress ?? after)}\n${ran.out}`);
  const lab = (await api(`/experiments/${cmp.body.id}/disagreements`)).body;
  assert.equal(lab.items.length, positions.length);
  const names = lab.engines.map(e => e.name.split(',')[0]);
  console.log(`        ${lab.items.length} positions compared in ${((Date.now() - t0) / 1000).toFixed(0)} s (${names.join(' vs ')}):`);
  const show = f => f ? `${f.bestMove} ${f.score?.type === 'mate' ? `#${f.score.value}` : `${f.score?.value}cp`}` : '–';
  for (const p of lab.items) console.log(`        ${String(p.result?.score ?? '–').padStart(5)}  ${show(p.sides[0].main).padEnd(12)} ${show(p.sides[1].main).padEnd(12)} ${p.fen}`);
  assert(lab.items.every(p => p.status === 'compared' && p.result), 'every position was compared');
  assert(lab.items.every(p => p.sides.every(s => s.main?.bestMove && s.main.pv.length > 0)), 'both engines finished every position');
  // Reckless 0.9.0 cannot restrict a search, so it must not be asked to, and the lab must say what it lacks instead of faking it.
  assert(lab.items.every(p => p.sides[1].own === null && p.sides[1].other === null), 'no restricted searches were made for the engine that cannot do them');
  const differing = lab.items.filter(p => p.sides[0].main.bestMove !== p.sides[1].main.bestMove);
  for (const p of differing) assert(p.sides[0].other !== null && p.sides[0].own !== null, 'Stockfish measured both moves where the engines differ');
  assert(lab.items.every(p => p.result.score >= 0 && p.result.score <= 100));
  console.log(`        ${differing.length} of ${lab.items.length} positions have different best moves; ${lab.jobs.completed ?? 0} jobs completed`);
  step('a real two-engine comparison finished, every position scored');

  // 4. Version against version: Stockfish 19 against 17.1, six games.
  const match = await api('/experiments', { kind: 'match', name: 'Stockfish 19 against 17.1', researchQuestion: 'Is the new version ahead at 20,000 nodes a move?', games: 6, seed: 7,
    engines: [{ buildId: buildOf(SF19).id, limit: { type: 'nodes', value: 20_000 } }, { buildId: buildOf(SF17).id, limit: { type: 'nodes', value: 20_000 } }] });
  assert.equal(match.status, 201, JSON.stringify(match.body));
  assert.equal((await api(`/experiments/${match.body.id}/start`, undefined, 'POST')).status, 200);
  const played = await worker([...files(SF19), ...files(SF17), '--slots', '2', '--drain']);
  assert.equal(played.code, 0, played.out);
  const matchAfter = (await api(`/experiments/${match.body.id}`)).body;
  assert.equal(matchAfter.status, 'completed', `${JSON.stringify(matchAfter.progress ?? matchAfter)}\n${played.out}`);
  const games = (await api(`/experiments/${match.body.id}/games`)).body;
  assert.equal(games.items.length, 6);
  const s = games.stats.all;
  console.log(`        Stockfish 19 vs 17.1, 6 games: +${s.wins} =${s.draws} -${s.losses} (${games.items.map(g => `${g.result} ${g.termination}`).join('; ')})`);
  console.log(`        ${games.stats.eloNote || ''} ${games.stats.pairs.intervalNote}`.trimEnd());
  assert.equal(s.wins + s.draws + s.losses, 6);
  assert.equal(games.stats.elo, null, 'six games must not produce an Elo figure');
  step('six real games played by two Stockfish versions, every move replayed and checked by the server');

  // 5. Threads and hash: the same searches with one thread, then two threads and 64 MB.
  const timing = async (resources, allow) => {
    const e = await api('/experiments', { kind: 'analysis', name: `threads ${resources.threads}`, positions: [positions[1], positions[4]], resources,
      engines: [{ buildId: buildOf(SF19).id, limit: { type: 'nodes', value: 3_000_000 } }] });
    assert.equal(e.status, 201, JSON.stringify(e.body));
    assert.equal((await api(`/experiments/${e.body.id}/start`, undefined, 'POST')).status, 200);
    const w = await worker([...files(SF19), '--drain', ...allow]);
    assert.equal(w.code, 0, w.out);
    const items = (await api(`/experiments/${e.body.id}/results`)).body.items;
    assert.equal(items.length, 2); assert(items.every(i => i.status === 'accepted'));
    assert(items.every(i => i.environment.threads === resources.threads));
    return items.reduce((n, i) => n + i.lines[0].nodes, 0) / (items.reduce((n, i) => n + i.environment.wallMs, 0) / 1000);
  };
  const one = await timing({ threads: 1, hashMb: 16 }, []);
  // A worker that did not allow more takes none of it.
  const refused = await api('/experiments', { kind: 'analysis', name: 'unallowed', positions: [positions[0]], resources: { threads: 2, hashMb: 64 }, engines: [{ buildId: buildOf(SF19).id, limit: { type: 'nodes', value: 1000 } }] });
  await api(`/experiments/${refused.body.id}/start`, undefined, 'POST');
  const none = await worker([...files(SF19), '--drain']);
  assert.match(none.out, /Done\. 0 accepted/);
  assert.equal((await api(`/experiments/${refused.body.id}/results`)).body.items.length, 0);
  const two = await timing({ threads: 2, hashMb: 64 }, ['--max-threads', '2', '--max-hash', '64']);
  console.log(`        Stockfish 19, 3M nodes: ${(one / 1e6).toFixed(2)} M nodes/s with 1 thread, ${(two / 1e6).toFixed(2)} M nodes/s with 2 threads and 64 MB (${(two / one).toFixed(2)}x)`);
  assert(two > one * 1.2, 'two threads should search clearly faster than one');
  step('threads and hash: a worker that did not allow them took nothing; one that did searched faster');

  console.log('Real-engine end-to-end: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { srv.stop(); remove(dir); }
