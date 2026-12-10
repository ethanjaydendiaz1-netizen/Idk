// Proposals through the interface in Chromium: someone with no account submits a fork commit on the Contribute page, an
// administrator links a two-stage match to it on the same page, scripted protocol workers play it (tests/forced-games.ts; no chess
// engine plays and no proposed code is built here), and the change ships: the page shows it as the new main line to fork from.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { canonicalJson, sha256Hex } from '../src/shared/canonical.ts';
import { forcedGames } from './forced-games.ts';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8985, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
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
/** A worker speaking the job protocol directly, slot A winning every game, until no job is left. */
async function playEverything(builds, byFen) {
  const post = async (path, body, headers = {}) => (await fetch(`${srv.url}/api/workers/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })).json();
  const reg = await post('register', { kind: 'desktop', buildsSupported: builds, crossOriginIsolated: false, threads: 1, creditName: 'carol' });
  const auth = { authorization: `Bearer ${reg.token}` };
  let played = 0;
  for (;;) {
    const c = await post('claim', { buildsSupported: builds, jobTypes: ['game'] }, auth);
    if (!c?.job) return played;
    const f = byFen.get(c.job.payload.startFen);
    const output = { completion: 'complete', moves: c.job.payload.whiteSlot === 0 ? [f.mate] : [...f.blunder] };
    const r = await post(`${reg.workerId}/submit`, { jobId: c.job.id, leaseId: c.lease.id, payloadHash: c.job.payloadHash, outputHash: await sha256Hex(canonicalJson(output)), output, environment: { userAgentFamily: 'test', threads: 1, wallMs: 5 } }, { ...auth, 'x-lease-token': c.lease.token });
    assert.equal(r.status, 'accepted', JSON.stringify(r));
    played++;
  }
}

try {
  await api('/admin/session', { secret: SECRET });
  const pkg = (await api('/release/engines')).items[0];
  const engineId = (await api('/engines', pkg.engine)).id;
  const builds = [];
  for (const label of ['main', 'candidate']) {
    const { buildId } = await api(`/engines/${engineId}/versions`, { version: pkg.version, build: { ...pkg.build, label, environment: 'browser_wasm', status: 'registered',
      files: pkg.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 })) } });
    await api(`/builds/${buildId}/approve`, { idName: 'Stockfish 19 Lite WASM', uciOptions: ['MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: true, limits: ['nodes'], repeatable: 'exact' } });
    builds.push(buildId);
  }
  const [main, candidate] = builds;
  const forced = forcedGames(20), byFen = new Map(forced.map(f => [f.fen, f]));

  // Before any main line, the page points to the official source of the Stockfish build this site runs.
  const visitor = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  visitor.on('pageerror', e => problems.push(String(e)));
  visitor.on('console', m => m.type() === 'error' && problems.push(m.text()));
  await visitor.goto(`${srv.url}/#/contribute`);
  const region = visitor.getByRole('region', { name: 'Improve an engine' });
  await region.getByText('No main line yet').waitFor();
  assert.equal(await region.getByRole('link', { name: 'official-stockfish/Stockfish at sf_19' }).getAttribute('href'), 'https://github.com/official-stockfish/Stockfish/tree/sf_19');
  assert.equal(await region.getByRole('button', { name: 'Submit for testing' }).count(), 0, 'nothing to submit against yet');
  step('without a main line the page links the official Stockfish source and offers no form');

  await api('/mainline', { buildId: main, repoUrl: 'https://github.com/official-stockfish/Stockfish', sourceRef: 'sf_19' });
  await visitor.reload();
  await region.getByRole('link', { name: 'github.com/official-stockfish/Stockfish at sf_19' }).waitFor();
  await region.getByLabel('What the change does').fill('Tune futility margin');
  await region.getByLabel('Your fork').fill('https://github.com/ada/Stockfish');
  await region.getByLabel('Commit id').fill('0123456789abcdef0123456789abcdef01234567');
  await region.getByLabel('Your name (optional, public)').fill('Ada');
  await region.getByRole('button', { name: 'Submit for testing' }).click();
  await region.getByText('Submitted. It is listed below as waiting for review.').waitFor();
  await region.getByText('waiting for review', { exact: true }).waitFor();
  assert.equal(await region.getByRole('link', { name: '0123456789' }).getAttribute('href'), 'https://github.com/ada/Stockfish/commit/0123456789abcdef0123456789abcdef01234567');
  assert.equal(await region.getByRole('button', { name: 'Reject' }).count(), 0, 'visitors get no review controls');
  await visitor.screenshot({ path: 'tests/shots/26-proposal-submitted.png', fullPage: true });
  step('a visitor with no account submits a fork commit and sees it waiting for review');

  const screening = (await api('/experiments', { kind: 'match', name: 'Proposal: Tune futility margin', games: 40, seed: 5, positions: forced.map(f => f.fen),
    engines: [candidate, main].map(buildId => ({ buildId, limit: { type: 'nodes', value: 2000 } })), sprt: { elo0: 0, elo1: 100, alpha: 0.05, beta: 0.05 }, confirm: { factor: 2 } })).id;
  const adminPage = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  adminPage.on('pageerror', e => problems.push(String(e)));
  await adminPage.goto(`${srv.url}/#/settings`);
  await adminPage.getByLabel('Administrator secret').fill(SECRET);
  await adminPage.getByRole('button', { name: 'Sign in' }).click();
  await adminPage.getByText('You are signed in').waitFor();
  await adminPage.goto(`${srv.url}/#/contribute`);
  const adminRegion = adminPage.getByRole('region', { name: 'Improve an engine' });
  await adminRegion.getByLabel('Experiment that tests Tune futility margin').fill(screening);
  await adminRegion.getByRole('button', { name: 'Link test' }).click();
  await adminRegion.getByText('testing', { exact: true }).waitFor();
  step('an administrator links a two-stage match of the built change against the main line');

  await api(`/experiments/${screening}/start`, undefined, 'POST');
  const played = await playEverything(builds, byFen);
  const p = (await api('/proposals')).items[0];
  assert.equal(p.status, 'shipped', JSON.stringify(p));
  step(`both stages passed (${played} games) and the change shipped by itself`);

  await visitor.reload();
  await region.getByText('shipped', { exact: true }).waitFor();
  await region.getByRole('link', { name: 'github.com/ada/Stockfish at 0123456789' }).waitFor();
  await region.getByText('from “Tune futility margin” by Ada').waitFor();
  await region.getByRole('link', { name: 'Confirmation' }).waitFor();
  await visitor.getByRole('region', { name: 'Breakthroughs' }).getByText('proposed by Ada').waitFor();
  await visitor.screenshot({ path: 'tests/shots/27-proposal-shipped.png', fullPage: true });
  step('the page shows the change as the new main line to fork from, and the breakthrough credits its author');

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`${srv.url}/#/contribute`);
  await phone.getByRole('region', { name: 'Improve an engine' }).getByText('shipped', { exact: true }).waitFor();
  assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scrolling on a phone');
  step('readable on a phone without sideways scrolling');

  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('Proposals browser test: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); srv.stop(); remove(dir); }
