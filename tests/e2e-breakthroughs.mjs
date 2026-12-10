// Two-stage testing through the interface in Chromium: a match with a sequential test and automatic confirmation is planned in the
// form, played by scripted protocol workers with public names (see tests/forced-games.ts; no chess engine plays), confirmed
// automatically at a larger budget, and listed with its credits on the Contribute page.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { canonicalJson, sha256Hex } from '../src/shared/canonical.ts';
import { forcedGames } from './forced-games.ts';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8965, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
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
/** A worker speaking the job protocol directly, under a public name, playing only the games of one experiment. */
async function playExperiment(buildId, experimentId, creditName, byFen) {
  const post = async (path, body, headers = {}) => (await fetch(`${srv.url}/api/workers/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })).json();
  const reg = await post('register', { kind: 'desktop', buildsSupported: [buildId], crossOriginIsolated: false, threads: 1, creditName });
  const auth = { authorization: `Bearer ${reg.token}` };
  let played = 0;
  for (;;) {
    const c = await post('claim', { buildsSupported: [buildId], jobTypes: ['game'] }, auth);
    if (!c?.job) return played;
    const lease = { ...auth, 'x-lease-token': c.lease.token };
    if (c.job.experimentId !== experimentId) { await post(`${reg.workerId}/release`, { jobId: c.job.id, leaseId: c.lease.id, reason: 'stopped' }, lease); return played; }
    const f = byFen.get(c.job.payload.startFen);
    const output = { completion: 'complete', moves: c.job.payload.whiteSlot === 0 ? [f.mate] : [...f.blunder] }; // A wins every game
    const r = await post(`${reg.workerId}/submit`, { jobId: c.job.id, leaseId: c.lease.id, payloadHash: c.job.payloadHash, outputHash: await sha256Hex(canonicalJson(output)), output, environment: { userAgentFamily: 'test', threads: 1, wallMs: 5 } }, lease);
    assert.equal(r.status, 'accepted', JSON.stringify(r));
    played++;
  }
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
  await page.getByLabel('Name').fill('Patch: better king safety');
  await page.getByLabel('Type').selectOption('match');
  for (const [side, nodes] of [['A', '2000'], ['B', '20000']]) {
    await page.getByLabel(`Build for engine ${side}`).selectOption(buildId);
    await page.getByLabel(`Limit per move for engine ${side}`).fill(nodes);
  }
  await page.getByLabel('Number of games').fill('40');
  await page.getByLabel('Opening positions (optional)').fill(forced.map(f => f.fen).join('\n'));
  assert.equal(await page.getByLabel('If A wins, confirm at a larger budget').count(), 0, 'the confirmation choice belongs to the sequential test');
  await page.getByLabel('Stop early when a sequential test').check();
  await page.getByLabel('Elo difference under H0').fill('0');
  await page.getByLabel('Elo difference under H1').fill('100');
  assert.equal(await page.getByLabel('Proposed by (optional)').count(), 0);
  await page.getByLabel('If A wins, confirm at a larger budget').selectOption('4');
  await page.getByLabel('Proposed by (optional)').fill('Ada');
  await page.screenshot({ path: 'tests/shots/24-two-stage-form.png', fullPage: true });
  await page.getByRole('button', { name: 'Save experiment' }).click();
  await page.getByText('If A wins, a confirmation match starts automatically with every limit ×4. Proposed by Ada').waitFor();
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await page.getByText('No decision yet.').waitFor();
  const screening = page.url().split('/').pop();
  step('a two-stage test is planned in the form: confirmation factor and proposer appear only with a sequential test');

  const first = await playExperiment(buildId, screening, 'alice', byFen);
  assert.equal((await api(`/experiments/${screening}`)).status, 'completed');
  const created = (await api(`/experiments/${screening}`)).logs.find(l => l.event === 'confirmation.created');
  assert(created, 'the screening win started a confirmation');
  const confirmation = created.detail;
  const c = await api(`/experiments/${confirmation}`);
  assert.equal(c.status, 'running');
  assert.deepEqual(c.engines.map(e => e.limit.value), [8000, 80000]);
  step(`the screening stopped after ${first} games with H1 and started its confirmation by itself, at 4× the nodes`);

  const second = await playExperiment(buildId, confirmation, 'bob', byFen);
  assert.equal((await api(`/experiments/${confirmation}`)).status, 'completed');
  const list = (await api('/breakthroughs')).items;
  assert.equal(list.length, 1);
  step(`the confirmation accepted H1 after ${second} games and a breakthrough was recorded`);

  await page.goto(`${srv.url}/#/experiments/${confirmation}`);
  await page.getByText('(started automatically). Proposed by Ada').waitFor();
  await page.goto(`${srv.url}/#/contribute`);
  const section = page.getByRole('region', { name: 'Breakthroughs' });
  await section.getByText('proposed by Ada').waitFor();
  const text = await section.innerText();
  assert.match(text, new RegExp(`alice \\(${first}\\)`));
  assert.match(text, new RegExp(`bob \\(${second}\\)`));
  assert.match(text, /there is no money or prize/);
  // With an Elo estimate the page warns it leans high; with too few pairs it says there is none. Never a bare number.
  assert.match(text, /leans high|too few for an Elo estimate/);
  const rows = await section.locator('table tbody tr').allInnerTexts();
  assert(rows.some(r => /alice\s+\d+\s+1/.test(r)) && rows.some(r => /bob\s+\d+\s+1/.test(r)), rows.join(' | '));
  await page.screenshot({ path: 'tests/shots/25-breakthroughs.png', fullPage: true });
  step('the Contribute page lists the breakthrough, its proposer and every named contributor with their games');

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`${srv.url}/#/contribute`);
  await phone.getByRole('region', { name: 'Breakthroughs' }).getByText('proposed by Ada').waitFor();
  assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scrolling on a phone');
  step('readable on a phone without sideways scrolling');

  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('Two-stage browser test: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); srv.stop(); remove(dir); }
