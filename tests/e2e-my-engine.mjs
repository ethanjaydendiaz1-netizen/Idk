// "Your engines" on the Play page, in Chromium: a visitor adds an engine file from their computer, it is checked, saved in that
// browser only (never sent to the server), played, still there after a reload, absent in another browser profile, and removed.
// The engine used is the pawnocchio WebAssembly build (engines/pawnocchio-wasm/out/); without it the test says so and stops.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, newState, remove, SECRETS, start } from './server.mjs';

const OUT = 'engines/pawnocchio-wasm/out';
if (!existsSync(`${OUT}/pawnocchio-2.0.1.wasm.gz.1`) || !existsSync(`${OUT}/pawnocchio-2.0.1-threads.wasm.gz.1`)) { console.log('Your-engines end-to-end: SKIPPED, engines/pawnocchio-wasm/out/ is not present.'); process.exit(0); }
mkdirSync('tests/shots', { recursive: true });
const files = mkdtempSync(join(tmpdir(), 'ucrn-my-engine-'));
const engineFile = join(files, 'my-pawnocchio.wasm.gz');
writeFileSync(engineFile, Buffer.concat([readFileSync(`${OUT}/pawnocchio-2.0.1.wasm.gz.1`), readFileSync(`${OUT}/pawnocchio-2.0.1.wasm.gz.2`)]));
const threadedFile = join(files, 'my-pawnocchio-threads.wasm.gz');
writeFileSync(threadedFile, Buffer.concat([readFileSync(`${OUT}/pawnocchio-2.0.1-threads.wasm.gz.1`), readFileSync(`${OUT}/pawnocchio-2.0.1-threads.wasm.gz.2`)]));
const emscripten = 'node_modules/stockfish/bin/stockfish-19-lite-single.wasm';
const junk = join(files, 'notes.wasm'); writeFileSync(junk, 'this is not an engine');

const dir = newState(); migrate(dir);
const srv = await start(dir, 8880, SECRETS);
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const sq = (page, s) => page.locator(`.board.play button[aria-label^="${s}"]`);
let biggestUpload = 0;

async function visitor(context) {
  const page = await context.newPage();
  page.on('pageerror', e => problems.push(String(e)));
  page.on('request', r => { biggestUpload = Math.max(biggestUpload, r.postDataBuffer()?.length ?? 0); });
  await page.goto(`${srv.url}/#/play`);
  await page.getByRole('tab', { name: 'Against the computer' }).waitFor();
  await page.getByRole('button', { name: /^Variant bot/ }).waitFor();
  return page;
}
const panel = page => page.locator('details.my-engines');
async function openPanel(page) { if (!(await panel(page).getAttribute('open') !== null)) await panel(page).locator('summary').click(); }

try {
  const profile = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const a = await visitor(profile);
  await openPanel(a);
  await a.getByText('It is never uploaded: nobody else can see or play it.').waitFor();

  await a.getByLabel('Add your engine').setInputFiles(junk);
  await a.getByRole('alert').getByText(/not a WebAssembly file/).waitFor();
  await a.getByLabel('Add your engine').setInputFiles(emscripten);
  await a.getByRole('alert').getByText(/Emscripten/).waitFor();
  step('a file that is not WebAssembly, and an Emscripten build that needs its own JavaScript, are refused with the reason');

  await a.getByLabel('Add your engine').setInputFiles(engineFile);
  await a.getByText('pawnocchio 2.0.1 passed the checks and is saved in this browser.').waitFor({ timeout: 120_000 });
  await a.getByRole('button', { name: /^pawnocchio 2\.0\.1 Your engine, from my-pawnocchio\.wasm\.gz/ }).waitFor();
  await a.screenshot({ path: 'tests/shots/70-my-engine-added.png', fullPage: true });
  step('a visitor adds their own engine file: it is unpacked, checked as a WASI UCI engine, asked for a legal move and saved');

  await a.reload();
  await a.getByRole('button', { name: /^pawnocchio 2\.0\.1 Your engine/ }).click();
  await a.getByLabel('Strength').selectOption({ index: 0 });
  await a.getByLabel('You play').selectOption('white');
  await a.getByRole('button', { name: 'Play pawnocchio 2.0.1' }).click();
  await sq(a, 'e2').click(); await sq(a, 'e4').click();
  await a.waitForFunction(() => /^1\. e2e4 \S+/.test(document.querySelector('.movelist div')?.textContent ?? ''), null, { timeout: 60_000 });
  await a.screenshot({ path: 'tests/shots/71-play-my-engine.png' });
  step(`after a reload it is still there, and plays a game (${(await a.locator('.movelist div').first().textContent()).trim()})`);

  assert.ok(biggestUpload < 100_000, `no request carried the engine (largest request body ${biggestUpload} bytes)`);
  step(`nothing was uploaded: the largest request body the page sent was ${biggestUpload} bytes; the engine is 69 MB`);

  const b = await visitor(await browser.newContext({ viewport: { width: 1280, height: 900 } }));
  assert.equal(await b.getByRole('button', { name: /Your engine, from/ }).count(), 0);
  step('another browser profile (another visitor) does not see it');

  // Its owner sees it among the engines; the other visitor does not.
  for (const [who, n] of [[a, 1], [b, 0]]) {
    await who.goto(`${srv.url}/#/engines`);
    await who.getByRole('heading', { name: 'Variant bot' }).waitFor();
    if (n) await who.getByRole('link', { name: 'Play pawnocchio 2.0.1' }).waitFor();
    await who.getByRole('button', { name: `Yours ${n}` }).click();
    assert.equal(await who.locator('.engine-card h3').count(), n);
  }
  step('the Engines page lists it under Yours for its owner only');
  await a.goto(`${srv.url}/#/play`);
  await openPanel(a);
  a.once('dialog', d => d.accept());
  await a.locator('.my-engine-list').getByRole('button', { name: 'Remove' }).click();
  await a.locator('.my-engine-list').waitFor({ state: 'detached' });
  assert.equal(await a.getByRole('button', { name: /Your engine, from/ }).count(), 0);
  step('the visitor can remove it again');

  const workers = [];
  a.on('worker', w => workers.push(w.url()));
  await openPanel(a);
  await a.getByLabel('Add your engine').setInputFiles(threadedFile);
  await a.getByText('pawnocchio 2.0.1 passed the checks and is saved in this browser.').waitFor({ timeout: 120_000 });
  const cores = await a.evaluate(() => navigator.hardwareConcurrency);
  const threads = Math.max(1, Math.min(4, (cores || 2) - 1));
  await a.getByRole('button', { name: new RegExp(`^pawnocchio 2\\.0\\.1 Your engine, from my-pawnocchio-threads\\.wasm\\.gz, searching with ${threads} thread`) }).click();
  await a.getByLabel('Strength').selectOption({ index: 1 });
  await a.getByLabel('You play').selectOption('white');
  await a.getByRole('button', { name: 'Play pawnocchio 2.0.1' }).click();
  await sq(a, 'd2').click(); await sq(a, 'd4').click();
  await a.waitForFunction(() => /^1\. d2d4 \S+/.test(document.querySelector('.movelist div')?.textContent ?? ''), null, { timeout: 60_000 });
  const engineWorkers = workers.filter(u => u.endsWith('/wasi-thread.js')).length;
  assert.ok(engineWorkers >= 1 + threads, `the engine ran on its own threads (${engineWorkers} engine workers for ${threads} search threads)`);
  step(`an engine built with WebAssembly threads is accepted too, and plays with ${threads} search threads (${engineWorkers} engine workers)`);

  assert.deepEqual(problems, [], 'no page errors');
  console.log('Your-engines end-to-end: passed');
} finally {
  await browser.close();
  await srv.stop();
  remove(dir);
  rmSync(files, { recursive: true, force: true });
}
