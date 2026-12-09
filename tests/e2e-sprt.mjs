// The sequential test through the interface in Chromium: planned in the form, played by a scripted protocol worker (see
// tests/forced-games.ts; no chess engine plays), stopped early, and described on the page without overstating what it shows.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { canonicalJson, sha256Hex } from '../src/shared/canonical.ts';
import { forcedGames } from './forced-games.ts';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8945, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  const data = await res.json();
  assert(res.ok, `${path}: ${JSON.stringify(data)}`);
  return data;
}
/** A worker speaking the job protocol directly. */
async function protocolWorker(buildId) {
  const post = async (path, body, headers = {}) => (await fetch(`${srv.url}/api/workers/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })).json();
  const reg = await post('register', { kind: 'desktop', buildsSupported: [buildId], crossOriginIsolated: false, threads: 1 });
  const auth = { authorization: `Bearer ${reg.token}` };
  return {
    claim: async () => post('claim', { buildsSupported: [buildId], jobTypes: ['game'] }, auth),
    async play(c, output) {
      return post(`${reg.workerId}/submit`, { jobId: c.job.id, leaseId: c.lease.id, payloadHash: c.job.payloadHash, outputHash: await sha256Hex(canonicalJson(output)), output, environment: { userAgentFamily: 'test', threads: 1, wallMs: 5 } }, { ...auth, 'x-lease-token': c.lease.token });
    },
    post: (path, body) => post(path, body, auth),
  };
}

try {
  await api('/admin/session', { secret: SECRET });
  const pkg = (await api('/release/engines')).items[0];
  const engineId = (await api('/engines', pkg.engine)).id;
  const { buildId } = await api(`/engines/${engineId}/versions`, { version: pkg.version, build: { ...pkg.build, environment: 'browser_wasm', status: 'registered',
    files: pkg.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 })) } });
  await api(`/builds/${buildId}/approve`, { idName: 'Stockfish 19 Lite WASM', uciOptions: ['MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: true, limits: ['nodes'], repeatable: 'exact' } });
  const forced = forcedGames(20), byFen = new Map(forced.map(f => [f.fen, f]));

  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', e => problems.push(String(e)));
  page.on('console', m => m.type() === 'error' && problems.push(m.text()));
  await page.goto(`${srv.url}/#/settings`);
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();
  await page.goto(`${srv.url}/#/experiments`);
  await page.getByRole('button', { name: 'New experiment' }).click();
  await page.getByLabel('Name').fill('Is it 100 Elo better?');
  assert.equal(await page.getByLabel('Elo difference under H1').count(), 0, 'the test settings appear only when asked for');
  await page.getByLabel('Type').selectOption('match');
  for (const [side, nodes] of [['A', '2000'], ['B', '20000']]) {
    await page.getByLabel(`Build for engine ${side}`).selectOption(buildId);
    await page.getByLabel(`Limit per move for engine ${side}`).fill(nodes);
  }
  await page.getByLabel('Number of games').fill('40');
  await page.getByLabel('Opening positions (optional)').fill(forced.map(f => f.fen).join('\n'));
  await page.getByLabel('Stop early when a sequential test').check();
  await page.getByLabel('Elo difference under H0').fill('0');
  await page.getByLabel('Elo difference under H1').fill('100');
  await page.screenshot({ path: 'tests/shots/22-sprt-form.png', fullPage: true });
  await page.getByRole('button', { name: 'Save experiment' }).click();
  await page.getByText('stops early under a sequential test (H0: 0 Elo, H1: 100 Elo, alpha 0.05, beta 0.05)').waitFor();
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await page.getByText('No decision yet.').waitFor();
  const id = page.url().split('/').pop();
  step('a match with a sequential test is planned and started through the form, and says no decision has been reached yet');

  // Engine A wins every pair: with a scripted worker, the test should end the match well before 40 games.
  const w = await protocolWorker(buildId);
  let played = 0;
  for (;;) {
    const c = await w.claim();
    if (!c?.job) break;
    const f = byFen.get(c.job.payload.startFen);
    const whiteWins = c.job.payload.whiteSlot === 0;
    const r = await w.play(c, { completion: 'complete', moves: whiteWins ? [f.mate] : [...f.blunder] });
    assert.equal(r.status, 'accepted', JSON.stringify(r));
    played++;
  }
  assert(played >= 16 && played < 40, `played ${played} games`);
  assert.equal((await api(`/experiments/${id}`)).status, 'completed');
  const pairsAtStop = (await api(`/experiments/${id}/games`)).sprt.pairs;
  // Both colours of an opening are handed out one after the other, so stopping wastes no half-played pair.
  assert.equal(played, 2 * pairsAtStop, `${played} games for ${pairsAtStop} pairs`);
  step(`the test stopped the match after ${played} of 40 games (${pairsAtStop} whole pairs)`);

  await page.reload();
  await page.getByText('Stopped early. H1 accepted: A is better than B by at least 100 Elo under these conditions.').waitFor();
  const text = await page.locator('main').innerText();
  assert.match(text, /LLR \d+\.\d+ after \d+ pairs; it decides at -2\.94 \(H0\) or \+2\.94 \(H1\)/);
  assert.match(text, /error rates are targets that were checked by simulation, not guarantees/);
  assert.match(text, /overstates the size of a difference/);
  assert.doesNotMatch(text, /No stopping test is applied/);
  const cancelled = (await api(`/experiments/${id}/games`)).jobs.cancelled;
  assert(cancelled > 0 && cancelled === 40 - played, `cancelled ${cancelled}`);
  await page.screenshot({ path: 'tests/shots/23-sprt-stopped.png', fullPage: true });
  step('the page says what was accepted and what that does and does not show, and the unplayed games are cancelled');

  // A plain match, for contrast, says no test was applied.
  const plain = await api('/experiments', { kind: 'match', name: 'plain', games: 2, positions: [forced[0].fen], engines: [0, 1].map(i => ({ buildId, limit: { type: 'nodes', value: 1000 * (i + 1) } })) });
  await api(`/experiments/${plain.id}/start`, undefined, 'POST');
  const p = await protocolWorker(buildId);
  for (let i = 0; i < 2; i++) { const c = await p.claim(); const f = forced[0]; await p.play(c, { completion: 'complete', moves: c.job.payload.whiteSlot === 0 ? [f.mate] : [...f.blunder] }); }
  await page.goto(`${srv.url}/#/experiments/${plain.id}`);
  await page.getByText('No stopping test is applied.').waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Sequential test' }).count(), 0);
  step('a match without the test says that none was applied');

  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('Sequential-test browser test: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); srv.stop(); remove(dir); }
