// pawnocchio built for WebAssembly, in Chromium: the shipped package is added and approved by the self-test, then a visitor plays it
// on the Play page. Needs engines/pawnocchio-wasm/out/ (scripts/build-pawnocchio-wasm.mjs); without it the test says so and stops.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

if (!existsSync('engines/pawnocchio-wasm/out/pawnocchio-2.0.1.wasm.gz.1')) { console.log('pawnocchio end-to-end: SKIPPED, engines/pawnocchio-wasm/out/ is not present.'); process.exit(0); }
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
  const build = (await api('/builds')).items.find(b => b.engine === 'pawnocchio');
  assert.equal(build.status, 'approved');
  assert.equal(build.capabilities.idName, 'pawnocchio 2.0.1');
  assert.equal(build.capabilities.repeatable, 'exact');
  await page.screenshot({ path: 'tests/shots/60-pawnocchio-approved.png', fullPage: true });
  step(`the browser build downloads, unpacks, checks its hashes and passes the self-test in ${((Date.now() - t0) / 1000).toFixed(1)} s (repeatable: ${build.capabilities.repeatable}, multipv: ${build.capabilities.multipv})`);

  const v = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  v.on('pageerror', e => problems.push(String(e)));
  await v.goto(`${srv.url}/#/play`);
  await v.getByRole('tab', { name: 'Against the computer' }).waitFor();
  await v.getByRole('button', { name: /^pawnocchio 2\.0\.1/ }).click();
  await v.getByRole('button', { name: /^Standard/ }).click();
  await v.getByLabel('Strength').selectOption({ index: 2 });
  await v.getByLabel('You play').selectOption('white');
  await v.getByRole('button', { name: 'Play pawnocchio 2.0.1' }).click();
  await sq(v, 'e2').waitFor({ timeout: 120_000 });
  await sq(v, 'e2').click(); await sq(v, 'e4').click();
  await v.waitForFunction(() => document.querySelectorAll('.movelist div').length === 1 && /e2e4 \S+/.test(document.querySelector('.movelist div').textContent), null, { timeout: 120_000 });
  await sq(v, 'g1').click(); await sq(v, 'f3').click();
  await v.waitForFunction(() => /^2\. g1f3 \S+/.test(document.querySelectorAll('.movelist div')[1]?.textContent ?? ''), null, { timeout: 60_000 });
  const listed = await v.locator('.movelist').textContent();
  await v.screenshot({ path: 'tests/shots/61-play-pawnocchio.png' });
  step(`a visitor plays pawnocchio on the Play page and it answers with legal moves (${listed.replace(/\s+/g, ' ').trim()})`);

  assert.deepEqual(problems, [], 'no page errors');
  console.log('pawnocchio end-to-end: passed');
} finally {
  await browser.close();
  await srv.stop();
  remove(dir);
}
