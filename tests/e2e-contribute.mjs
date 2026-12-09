// Opt-in browser contribution in Chromium, with real Stockfish, against the built worker.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

const OPENING = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ITALIAN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
const LEASE_S = 15;
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync('tests/shots', { recursive: true });

const dir = newState(); migrate(dir);
const srv = await start(dir, 8820, { ...SECRETS, ENVIRONMENT: 'development', LEASE_SECONDS: String(LEASE_S), REGISTER_PER_MINUTE: '100' });
const browser = await chromium.launch();
const problems = [];

let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  const data = await res.json();
  assert(res.ok, `${path}: ${JSON.stringify(data)}`);
  return data;
}
await api('/admin/session', { secret: SECRET });
const pkg = (await api('/release/engines')).items[0];
const engineId = (await api('/engines', pkg.engine)).id;
const { buildId } = await api(`/engines/${engineId}/versions`, { version: pkg.version, build: { ...pkg.build, environment: 'browser_wasm', status: 'registered',
  files: pkg.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 })) } });
// A stand-in approval report; the real self-test is exercised by e2e.mjs.
await api(`/builds/${buildId}/approve`, { idName: 'Stockfish 19 Lite WASM', uciOptions: ['MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: true, limits: ['nodes'], repeatable: 'exact' } });

async function experiment(name, positions, nodes, extra = {}) {
  const { id } = await api('/experiments', { kind: 'analysis', name, positions, engines: [{ buildId, limit: { type: 'nodes', value: nodes } }], ...extra });
  await api(`/experiments/${id}/start`, undefined, 'POST');
  return id;
}
const results = id => api(`/experiments/${id}/results`);
const jobsBecome = async (id, expected, ms = 20_000) => {
  let jobs;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    jobs = (await results(id)).jobs;
    if (JSON.stringify(jobs) === JSON.stringify(expected)) return;
  }
  assert.deepEqual(jobs, expected);
};
const cancel = id => api(`/experiments/${id}/cancel`, undefined, 'POST');

/** A separate visitor: no admin cookie, its own storage. Records engine workers and server traffic. */
async function visitor(viewport = { width: 1280, height: 800 }, watchConsole = true) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(() => {
    const Real = window.Worker; window.__engines = { started: 0, ended: 0 };
    window.Worker = class extends Real { constructor(...a) { super(...a); window.__engines.started++; } terminate() { window.__engines.ended++; super.terminate(); } };
    window.__visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { get: () => window.__visibility });
  });
  const page = await context.newPage();
  const traffic = [];
  page.on('request', r => traffic.push(r.url().replace(srv.url, '')));
  page.on('pageerror', e => problems.push(String(e)));
  if (watchConsole) page.on('console', m => m.type() === 'error' && problems.push(m.text()));
  await page.goto(`${srv.url}/#/contribute`);
  await page.getByRole('heading', { name: 'Not contributing' }).waitFor();
  return { context, page, traffic };
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 20_000 });
const counted = (page, n) => page.waitForFunction(n => document.querySelector('section[aria-label="Your contribution"] dd')?.textContent === String(n), n, { timeout: 40_000 });
const visibility = (page, value) => page.evaluate(v => { window.__visibility = v; document.dispatchEvent(new Event('visibilitychange')); }, value);
const touched = traffic => traffic.filter(u => u.startsWith('/api/workers') || u.startsWith('/engines/'));
const shot = (page, n) => page.screenshot({ path: `tests/shots/${n}.png`, fullPage: true });
const step = name => console.log(`  ok  ${name}`);

try {
  const shared = await experiment('Two independent runs', [OPENING, ITALIAN], 500_000, { multipv: 3, replicas: 2 });
  const a = await visitor();
  await sleep(2000);
  assert.deepEqual(touched(a.traffic), [], 'nothing may happen before Start');
  assert.equal(await a.page.evaluate(() => window.__engines.started), 0);
  await shot(a.page, '15-contribute-off');
  step('nothing is registered, downloaded or run before Start');

  await button(a.page, 'Start contributing').click();
  await counted(a.page, 2);
  await jobsBecome(shared, { available: 2, completed: 2 });
  await button(a.page, 'Stop').click();
  await heading(a.page, 'Not contributing');
  await a.page.reload();
  await heading(a.page, 'Not contributing');
  const before = a.traffic.length;
  await sleep(1500);
  assert.deepEqual(touched(a.traffic.slice(before)), [], 'a reload must not resume by itself');
  await button(a.page, 'Start contributing').click();
  await a.page.getByText('No work for this browser right now').waitFor();
  await jobsBecome(shared, { available: 2, completed: 2 });
  assert.equal(a.traffic.filter(u => u === '/api/workers/register').length, 1, 'same tab, same worker');
  await button(a.page, 'Stop').click();
  await heading(a.page, 'Not contributing');
  step('full loop; Stop, reload and Start cannot make one tab count as two workers');

  await promisify(execFile)(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, '--drain']);
  const both = await results(shared);
  assert.deepEqual(both.jobs, { completed: 4 });
  assert.deepEqual(both.items.map(r => r.verification), Array(4).fill('replicated_match'));
  assert.deepEqual([...new Set(both.items.map(r => r.environment.userAgentFamily.split(' ')[0]))].sort(), ['Chromium', 'ucrn-cli']);
  step('a browser run and a command-line run of the same jobs match exactly');

  const long = await experiment('Long search', [ITALIAN], 100_000_000);
  await button(a.page, 'Start contributing').click();
  await a.page.getByRole('heading', { name: 'Current job' }).waitFor();
  await shot(a.page, '16-contributing');
  await button(a.page, 'Pause').click();
  await heading(a.page, 'Paused');
  await jobsBecome(long, { available: 1 });
  const asked = a.traffic.filter(u => u === '/api/workers/claim').length;
  await sleep(3000);
  assert.equal(a.traffic.filter(u => u === '/api/workers/claim').length, asked, 'no claims while paused');
  await button(a.page, 'Resume').click();
  await jobsBecome(long, { leased: 1 }).catch(() => jobsBecome(long, { running: 1 }));
  step('Pause returns the job and claims nothing; Resume carries on');

  await visibility(a.page, 'hidden');
  await heading(a.page, 'Paused while this tab is hidden');
  await jobsBecome(long, { available: 1 });
  await visibility(a.page, 'visible');
  await a.page.getByRole('heading', { name: 'Current job' }).waitFor();
  await a.page.getByLabel('Keep working when this tab is hidden').check();
  await visibility(a.page, 'hidden');
  await sleep(1000);
  await heading(a.page, 'Contributing');
  await visibility(a.page, 'visible');
  await a.page.getByLabel('Keep working when this tab is hidden').uncheck();
  step('pauses when hidden unless asked to keep working');

  await a.page.getByRole('navigation').getByRole('link', { name: 'Experiments' }).click();
  const bar = a.page.locator('.bar');
  await bar.getByText('Contributing').waitFor();
  await shot(a.page, '17-bar');
  await bar.getByRole('button', { name: 'Stop' }).click();
  await bar.waitFor({ state: 'detached' });
  await jobsBecome(long, { available: 1 });
  const engines = await a.page.evaluate(() => window.__engines);
  assert(engines.started >= 1 && engines.ended === engines.started, `engine still alive: ${JSON.stringify(engines)}`);
  const job = (await api(`/experiments/${long}`)).logs.filter(l => l.event === 'job.engine_error');
  assert.deepEqual(job, []);
  await cancel(long);
  step('controls follow you to other pages; Stop ends the engine and costs the job no attempt');

  const closing = await experiment('Closed tab', [ITALIAN], 3_000_000);
  const b = await visitor();
  await button(b.page, 'Start contributing').click();
  await b.page.getByRole('heading', { name: 'Current job' }).waitFor();
  await b.context.close();
  assert.equal((await results(closing)).items.length, 0);
  assert.equal((await results(closing)).jobs.completed, undefined);
  await sleep(LEASE_S * 1000 + 500);
  const c = await visitor();
  await button(c.page, 'Start contributing').click();
  await counted(c.page, 1);
  await jobsBecome(closing, { completed: 1 });
  await button(c.page, 'Stop').click();
  step('a tab closed mid-job loses its lease and another visitor completes the job');

  const flaky = await experiment('Download fails', [OPENING], 100_000);
  const d = await visitor({ width: 375, height: 760 }, false);
  await d.page.route('**/*.wasm', r => r.abort());
  await button(d.page, 'Start contributing').click();
  await d.page.getByText('The engine could not be downloaded').first().waitFor();
  await jobsBecome(flaky, { available: 1 });
  await d.page.unroute('**/*.wasm');
  await counted(d.page, 1);
  assert(await d.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'sideways scroll');
  await shot(d.page, '18-mobile-contribute');
  step('a failed download returns the job and retries; no sideways scroll on a phone');

  assert.deepEqual(problems, [], 'console or CSP errors');
  console.log('contribution end-to-end: passed');
} finally { await browser.close(); srv.stop(); remove(dir); }
