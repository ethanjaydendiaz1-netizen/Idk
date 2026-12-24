// Leela (zerofish) in Chromium: approval, analysis, the engine host's failure handling, a job, and a match against Stockfish.
// Needs networks/maia-1500.pb (see README). Without it the test says so and stops.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { build as bundle } from 'esbuild';
import { existsSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

if (!existsSync('networks/maia-1500.pb')) { console.log('Leela end-to-end: SKIPPED, networks/maia-1500.pb is not present.'); process.exit(0); }
const ITALIAN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
const MATED = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8850, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);

let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return { http: res.status, ...(await res.json()) };
}
async function open(watch = true, viewport = { width: 1280, height: 900 }) {
  const page = await (await browser.newContext({ viewport })).newPage();
  page.on('pageerror', e => watch && problems.push(String(e)));
  page.on('console', m => watch && m.type() === 'error' && problems.push(m.text()));
  return page;
}

try {
  await api('/admin/session', { secret: SECRET });
  const page = await open();
  await page.goto(`${srv.url}/#/settings`);
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();
  const builds = {};
  for (const [key, name] of [['sf', 'Stockfish 19 (Lite, single thread)'], ['lc0', 'Leela Chess Zero 0.29.0+zerofish']]) {
    await page.goto(`${srv.url}/#/engines`);
    await page.getByRole('button', { name: `Add shipped ${name}` }).click();
    await page.getByRole('button', { name: 'Test and approve' }).click();
    await page.getByText(/^Self-test: /).waitFor({ timeout: 90_000 });
    builds[key] = (await api('/builds')).items.find(b => name.startsWith(b.engine));
  }
  assert.equal(builds.lc0.status, 'approved');
  const c = builds.lc0.capabilities;
  assert.deepEqual([c.multipv, c.searchmoves, c.wdl, c.repeatable], [true, true, true, 'no']);
  assert.match(c.idName, /^Lc0 v0\.29/);
  await page.screenshot({ path: 'tests/shots/23-lc0-approved.png', fullPage: true });
  step(`Leela passes the self-test (${c.idName}) and is recorded as not exactly repeatable`);

  await page.goto(`${srv.url}/#/analyse`);
  await page.getByLabel(/^Engine/).selectOption(builds.lc0.id);
  assert.equal(await page.getByLabel('Limit value').inputValue(), '100');
  assert.equal(await page.getByLabel('Limit value').getAttribute('max'), '10000');
  await page.getByText('About this build').click();
  await page.getByText('trained to predict the moves of human players').waitFor();
  await page.getByLabel('Position (FEN)').fill(ITALIAN);
  const go = page.getByRole('button', { name: 'Analyse', exact: true });
  await go.click();
  await page.getByText(/^Best move/).waitFor({ timeout: 60_000 });
  await page.getByText(/White win, draw, loss estimate/).first().waitFor();
  assert.equal(await page.locator('section.pv').count(), 3);
  await page.screenshot({ path: 'tests/shots/24-lc0-analysis.png', fullPage: true });
  await page.getByLabel('Only consider this move').fill('f8c5');
  await go.click();
  await page.getByText('(search restricted to this move)').waitFor({ timeout: 60_000 });
  assert.match(await page.locator('.best').textContent(), /Bc5/);
  await page.getByLabel('Only consider this move').fill('');
  await page.getByLabel('Position (FEN)').fill(MATED);
  await go.click();
  await page.getByText('There is no legal move here').waitFor({ timeout: 60_000 });
  await page.getByLabel('Position (FEN)').fill(ITALIAN);
  await page.getByLabel('Limit value').fill('10000');
  await go.click();
  await page.locator('section.pv').first().waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByText('You stopped this search before it finished').waitFor({ timeout: 20_000 });
  step('analysis shows three lines with win/draw/loss; single-move search, mated position and Stop work');

  // The engine host itself, against the real engine: wall-clock timeout, reuse, crash and a changed file.
  const harness = (await bundle({ stdin: { resolveDir: '.', loader: 'ts', contents: `export { loadEngine } from './src/engine/load.ts';` }, bundle: true, format: 'iife', globalName: 'H', write: false })).outputFiles[0].text;
  const lab = await open(false);
  await lab.route('**/harness.js', r => r.fulfill({ body: harness, contentType: 'text/javascript', headers: { 'cross-origin-resource-policy': 'same-origin' } }));
  await lab.goto(srv.url);
  await lab.addScriptTag({ url: '/harness.js' });
  const host = await lab.evaluate(async ({ runtime, fen }) => {
    window.__workers = [];
    const Real = window.Worker;
    window.Worker = class extends Real { constructor(...a) { super(...a); window.__workers.push(this); } };
    const engine = await H.loadEngine(runtime);
    const slow = await engine.analyse({ fen, limit: { type: 'nodes', value: 10000 } }, { wallTimeoutMs: 1000 });
    const after = await engine.analyse({ fen, limit: { type: 'nodes', value: 1 } });
    const pending = engine.analyse({ fen, limit: { type: 'nodes', value: 10000 } });
    await new Promise(r => setTimeout(r, 500));
    window.__workers.at(-1).onerror(new ErrorEvent('error', { message: 'simulated crash' }));
    const crashed = await pending;
    const again = await H.loadEngine(runtime);
    const recovered = await again.analyse({ fen, limit: { type: 'nodes', value: 1 } });
    again.dispose();
    const changed = { ...runtime, files: runtime.files.map(f => f.role === 'network' ? { ...f, sha256: 'a'.repeat(64) } : f) };
    const refused = await H.loadEngine(changed).then(() => 'ran', e => e.message);
    return { isolated: crossOriginIsolated, slow: slow.completion, after: [after.completion, after.bestMove], crashed: [crashed.completion, crashed.error], dead: engine.dead, recovered: [recovered.completion, recovered.bestMove], refused };
  }, { runtime: builds.lc0.runtime, fen: ITALIAN });
  assert.equal(host.isolated, true);
  assert.equal(host.slow, 'timeout');
  assert.equal(host.after[0], 'complete');
  assert.equal(host.crashed[0], 'error');
  assert.match(host.crashed[1], /simulated crash/);
  assert.deepEqual(host.recovered, host.after);
  assert.match(host.refused, /not one of the engines|does not match/);
  step(`engine host: timeout, reuse, crash recovery and a changed hash refused (1-node move ${host.after[1]})`);

  const tooDeep = await api('/experiments', { kind: 'analysis', name: 'too big', positions: [ITALIAN], engines: [{ buildId: builds.lc0.id, limit: { type: 'nodes', value: 500_000 } }] });
  assert.equal(tooDeep.http, 422);
  const analysis = await api('/experiments', { kind: 'analysis', name: 'Leela positions', positions: [ITALIAN, MATED], multipv: 2, engines: [{ buildId: builds.lc0.id, limit: { type: 'nodes', value: 50 } }] });
  await api(`/experiments/${analysis.id}/start`, undefined, 'POST');
  // The command-line worker cannot run this engine, so it must leave the jobs alone.
  const cli = await promisify(execFile)(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, '--drain']);
  assert.match(cli.stdout, /Working for .* with Stockfish/);
  assert.doesNotMatch(cli.stdout, /Leela/);
  assert.deepEqual((await api(`/experiments/${analysis.id}/results`)).jobs, { available: 2 });
  const match = await api('/experiments', { kind: 'match', name: 'Stockfish against Maia', games: 2, seed: 2,
    engines: [{ buildId: builds.sf.id, limit: { type: 'nodes', value: 5000 } }, { buildId: builds.lc0.id, limit: { type: 'nodes', value: 1 } }] });
  await api(`/experiments/${match.id}/start`, undefined, 'POST');

  const volunteer = await open();
  await volunteer.goto(`${srv.url}/#/contribute`);
  await volunteer.getByRole('button', { name: 'Start contributing', exact: true }).click();
  for (const end = Date.now() + 300_000; ;) {
    const states = await Promise.all([analysis.id, match.id].map(id => api(`/experiments/${id}`)));
    if (states.every(s => s.status !== 'running')) break;
    assert(Date.now() < end, states.map(s => s.status).join());
    await volunteer.waitForTimeout(1000);
  }
  await volunteer.getByRole('button', { name: 'Stop', exact: true }).first().click();
  const results = await api(`/experiments/${analysis.id}/results`);
  assert.deepEqual(results.jobs, { completed: 2 });
  assert(results.items.every(r => r.status === 'accepted'));
  const open2 = results.items.find(r => r.fen.startsWith('r1bq'));
  assert(open2.bestMove && open2.lines.length === 2);
  assert.equal(results.items.find(r => r.fen.startsWith('rnb1')).bestMove, null);
  step('a browser computes Leela analysis jobs, accepted by the server; the command-line worker leaves them');

  const games = await api(`/experiments/${match.id}/games`);
  assert.equal(games.items.length, 2);
  assert.equal(games.stats.pairs.complete, 1);
  console.log('      games (A = Stockfish):', games.items.map(g => `${g.result} ${g.termination} ${g.plies}`).join('; '));
  await page.goto(`${srv.url}/#/experiments/${match.id}`);
  await page.getByRole('table', { name: 'Match score' }).waitFor();
  await page.screenshot({ path: 'tests/shots/25-lc0-match.png', fullPage: true });
  step('Stockfish and Leela play a paired match in the browser');

  assert.deepEqual(problems, [], 'console or CSP errors');
  console.log('Leela end-to-end: passed');
} finally { await browser.close(); srv.stop(); remove(dir); }
