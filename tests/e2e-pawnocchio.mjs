// pawnocchio built for WebAssembly, in Chromium: both shipped packages (single thread, and WebAssembly threads) are added and
// approved by the self-test, then a visitor plays each on the Play page; the threaded one with one Web Worker per engine thread.
// Needs engines/pawnocchio-wasm/out/ (scripts/build-pawnocchio-wasm.mjs); without it the test says so and stops.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

if (!existsSync('engines/pawnocchio-wasm/out/pawnocchio-2.0.1.wasm.gz.1') || !existsSync('engines/pawnocchio-wasm/out/pawnocchio-2.0.1-threads.wasm.gz.1')) { console.log('pawnocchio end-to-end: SKIPPED, engines/pawnocchio-wasm/out/ is not present.'); process.exit(0); }
mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8870, SECRETS);
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const sq = (page, s) => page.locator(`.board.play button[aria-label^="${s}"]`);

let cookie = '';
async function api(path) {
  const res = await fetch(`${srv.url}/api${path}`, { headers: { origin: srv.url, cookie } });
  return res.json();
}

try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.on('pageerror', e => problems.push(String(e)));
  page.on('console', m => m.type() === 'error' && problems.push(m.text()));
  await page.goto(`${srv.url}/#/settings`);
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();

  await page.goto(`${srv.url}/#/engines`);
  await page.getByRole('button', { name: 'Add shipped pawnocchio 2.0.1 (WebAssembly, single thread)' }).click();
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Test and approve' }).click();
  await page.getByText(/^Self-test: /).waitFor({ timeout: 180_000 });
  const build = (await api('/builds')).items.find(b => b.engine === 'pawnocchio' && /single/.test(b.label));
  assert.equal(build.status, 'approved');
  assert.equal(build.capabilities.idName, 'pawnocchio 2.0.1');
  assert.equal(build.capabilities.repeatable, 'exact');
  await page.screenshot({ path: 'tests/shots/60-pawnocchio-approved.png', fullPage: true });
  step(`the browser build downloads, unpacks, checks its hashes and passes the self-test in ${((Date.now() - t0) / 1000).toFixed(1)} s (repeatable: ${build.capabilities.repeatable}, multipv: ${build.capabilities.multipv})`);

  await page.goto(`${srv.url}/#/engines`);
  await page.getByRole('button', { name: 'Add shipped pawnocchio 2.0.1 (WebAssembly, multi-threaded)' }).click();
  const t1 = Date.now();
  await page.getByRole('button', { name: 'Test and approve' }).last().click();
  const threadedBuild = async () => (await api('/builds')).items.find(b => b.engine === 'pawnocchio' && /multi-threaded/.test(b.label));
  for (let k = 0; (await threadedBuild())?.status !== 'approved'; k++) {
    assert(k < 180, 'the threaded build was not approved within three minutes');
    await new Promise(r => setTimeout(r, 1000));
  }
  const threaded = await threadedBuild();
  assert.equal(threaded.capabilities.idName, 'pawnocchio 2.0.1');
  assert.equal(threaded.capabilities.repeatable, 'exact');
  step(`the threaded build passes the self-test too in ${((Date.now() - t1) / 1000).toFixed(1)} s (one thread by default, so repeatable: ${threaded.capabilities.repeatable})`);

  const v = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  v.on('pageerror', e => problems.push(String(e)));
  const workers = [];
  v.on('worker', w => workers.push(w));
  await v.goto(`${srv.url}/#/play`);
  const { isolated, cores } = await v.evaluate(() => ({ isolated: crossOriginIsolated, cores: navigator.hardwareConcurrency }));
  assert.equal(isolated, true, 'the Play page is cross-origin isolated, so it can share memory with engine threads');
  const threads = Math.max(1, Math.min(4, (cores || 2) - 1));
  await v.getByRole('tab', { name: 'Against the computer' }).waitFor();
  await v.getByRole('button', { name: /^pawnocchio 2\.0\.1 (?!\(one thread)/ }).click();
  await v.getByText(`Searches with ${threads} thread`).first().waitFor();
  await v.getByRole('button', { name: /^Standard/ }).click();
  await v.getByLabel('Strength').selectOption({ index: 2 });
  await v.getByLabel('You play').selectOption('white');
  await v.getByRole('button', { name: 'Play pawnocchio 2.0.1' }).click();
  await sq(v, 'e2').waitFor({ timeout: 120_000 });
  await sq(v, 'e2').click(); await sq(v, 'e4').click();
  await v.waitForFunction(() => document.querySelectorAll('.movelist div').length === 1 && /e4 \S+/.test(document.querySelector('.movelist div').textContent), null, { timeout: 120_000 });
  await sq(v, 'g1').click(); await sq(v, 'f3').click();
  await v.waitForFunction(() => /^2\. Nf3 \S+/.test(document.querySelectorAll('.movelist div')[1]?.textContent ?? ''), null, { timeout: 60_000 });
  const listed = await v.locator('.movelist').textContent();
  await v.screenshot({ path: 'tests/shots/61-play-pawnocchio.png' });
  const alive = workers.filter(w => w.url().endsWith('/wasi-thread.js'));
  assert.ok(alive.length >= 1 + threads, `a worker for the engine's main thread and each of its ${threads} search threads (saw ${alive.length})`);
  step(`a visitor plays the threaded pawnocchio with ${threads} search threads (${alive.length} engine workers, ${cores} cores reported) and it answers with legal moves (${listed.replace(/\s+/g, ' ').trim()})`);

  const w = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  w.on('pageerror', e => problems.push(String(e)));
  await w.goto(`${srv.url}/#/play`);
  await w.getByRole('tab', { name: 'Against the computer' }).waitFor();
  await w.getByRole('button', { name: /^pawnocchio 2\.0\.1 \(one thread\)/ }).click();
  await w.getByRole('button', { name: /^Standard/ }).click();
  await w.getByLabel('You play').selectOption('white');
  await w.getByRole('button', { name: 'Play pawnocchio 2.0.1 (one thread)' }).click();
  await sq(w, 'e2').waitFor({ timeout: 120_000 });
  await sq(w, 'e2').click(); await sq(w, 'e4').click();
  await w.waitForFunction(() => /e4 \S+/.test(document.querySelector('.movelist div')?.textContent ?? ''), null, { timeout: 120_000 });
  step('the single-thread build still plays, now as one long-lived process');

  assert.deepEqual(problems, [], 'no page errors');
  console.log('pawnocchio end-to-end: passed');
} finally {
  await browser.close();
  await srv.stop();
  remove(dir);
}
