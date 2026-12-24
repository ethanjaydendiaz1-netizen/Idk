// Drives the real interface in Chromium against the built worker.
import { chromium } from 'playwright';
import { build as bundle } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { migrate, newState, remove, SECRET, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
// A hand registration with a stand-in file; the real engine is added from the release further down.
writeFileSync('tests/shots/stand-in.wasm', Buffer.from('not an engine'));
const files = ['tests/shots/stand-in.wasm'];
const hashes = files.map(f => createHash('sha256').update(readFileSync(f)).digest('hex'));

const dir = newState(); migrate(dir);
const srv = await start(dir, 8795);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const problems = [];
page.on('pageerror', e => problems.push(String(e)));
page.on('console', m => m.type() === 'error' && problems.push(m.text()));
const shot = n => page.screenshot({ path: `tests/shots/${n}.png`, fullPage: true });
const noSideScroll = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways scroll on ${page.url()}`);

try {
  await page.goto(srv.url);
  await page.getByText('None yet.').waitFor();
  await shot('1-overview-empty');
  await page.getByRole('navigation').getByRole('link', { name: 'Engines' }).click();
  await page.getByText('No other engine has been added to this site yet').waitFor();
  await page.getByRole('heading', { name: 'UCRN Student' }).waitFor(); // the built-in engines are always there
  assert.equal(await page.getByRole('button', { name: 'Register engine' }).count(), 0, 'visitors must not see admin actions');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();

  await page.getByRole('navigation').getByRole('link', { name: 'Engines' }).click();
  await page.getByRole('button', { name: 'Register engine' }).click();
  await page.getByLabel('Name').fill('Stockfish');
  await page.getByLabel('Developer or organisation').fill('The Stockfish developers');
  await page.getByLabel('Architecture').selectOption('nnue');
  await page.getByLabel('Licence').fill('GPL-3.0');
  await page.getByLabel('Source repository').fill('https://github.com/nmrugg/stockfish.js');
  await page.getByRole('button', { name: 'Register engine' }).last().click();
  await page.getByRole('heading', { name: 'Stockfish' }).waitFor();

  await page.getByRole('button', { name: 'Add build' }).click();
  await page.getByLabel('Version').fill('19');
  await page.getByLabel('Build label').fill('Registered by hand');
  await page.getByLabel('Platforms').fill('Browsers with WebAssembly');
  await page.getByLabel('Where the files came from').fill('Typed in during the test');
  await page.getByLabel('Build files').setInputFiles(files);
  for (const h of hashes) await page.getByText(h).waitFor();
  await page.getByRole('button', { name: 'Add build' }).last().click();
  await page.getByRole('heading', { name: /19, Registered by hand/ }).waitFor();
  await page.getByText('Files and hashes (').click();
  for (const h of hashes) await page.getByText(h).waitFor();
  await shot('2-engine');

  await page.getByRole('link', { name: 'Experiments', exact: true }).click();
  await page.getByRole('button', { name: 'New experiment' }).click();
  await page.getByLabel('Name').fill('Italian Game replies');
  await page.getByLabel('Research question').fill('Does the preferred reply change with more nodes?');
  await page.getByRole('checkbox', { name: /Stockfish 19/ }).check();
  await page.getByLabel('Positions').fill('not a position');
  await page.getByRole('button', { name: 'Save experiment' }).click();
  await page.getByRole('alert').filter({ hasText: 'not a valid FEN' }).waitFor();
  const expected = problems.splice(0); // the browser logs the deliberate 422
  assert(expected.every(p => p.includes('422')), expected.join('\n'));
  await page.getByLabel('Positions').fill('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3\nr1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4');
  await shot('3-experiment-form');
  await page.getByRole('button', { name: 'Save experiment' }).click();
  await page.getByText('Reproducibility record').waitFor();
  assert.equal(await page.locator('.board span').count(), 64);
  await shot('4-experiment');

  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('link', { name: 'Italian Game replies' }).waitFor();
  await shot('5-overview');

  // --- Real engine execution ---
  await page.getByRole('link', { name: 'Analyse', exact: true }).click();
  await page.getByText('No engine is approved to run').waitFor();
  await page.getByRole('navigation').getByRole('link', { name: 'Engines' }).click();
  await page.getByRole('button', { name: 'Add shipped Stockfish 19 (Lite, single thread)' }).click();
  await page.getByText('do not match anything shipped').waitFor();
  const approve = page.getByRole('button', { name: 'Test and approve' });
  await approve.waitFor();
  assert.equal(await approve.count(), 1, 'only the shipped files can be approved');
  await approve.click();
  await page.getByText('Self-test: Stockfish 19 Lite WASM').waitFor({ timeout: 60_000 });
  await shot('8-approved');

  // The Engines page: what runs here, and links that open Play and Analyse with the engine chosen.
  await page.getByText('No match has been played with this engine yet.').waitFor();
  await page.getByRole('link', { name: 'Play Stockfish' }).click();
  const opponents = page.getByRole('group', { name: 'Opponent' }).getByRole('button');
  await opponents.first().waitFor();
  assert.deepEqual([await opponents.count(), await opponents.first().getAttribute('aria-pressed')], [1, 'true'], 'the engine asked for is chosen');
  await page.getByRole('button', { name: 'Choose another opponent' }).click();
  assert.equal(await opponents.count(), 4);
  assert.match(await opponents.first().textContent(), /^Practice partner/, 'the approved Stockfish build also runs the practice partner');
  await page.getByRole('navigation').getByRole('link', { name: 'Engines' }).click();
  await page.getByRole('link', { name: 'Analyse with Stockfish' }).waitFor();
  assert.equal(await page.locator('.engine-card h3').count(), 3, 'one registered engine and the two built in');
  await page.getByLabel('Search engines').fill('gpl-3.0 nnue');
  assert.deepEqual(await page.locator('.engine-card h3').allTextContents(), ['Stockfish']);
  await page.getByLabel('Search engines').fill('');
  await page.getByRole('button', { name: 'Add your own engine' }).click();
  await page.getByText('It is never uploaded: nobody else can see or play it.').waitFor();
  await shot('8b-engines');

  await page.getByRole('link', { name: 'Analyse', exact: true }).click();
  const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  const fen = page.getByLabel('Position (FEN)'), go = page.getByRole('button', { name: 'Analyse', exact: true });
  const done = () => page.getByText('Reproduction details').waitFor({ timeout: 60_000 });
  await fen.fill(FEN);
  await go.click(); await done();
  assert.equal(await page.locator('.pv').count(), 3);
  const best = await page.locator('.best').innerText();
  assert.match(best, /Best move \S+/);
  await page.getByRole('button', { name: 'Forward one move' }).click();
  assert.equal(await page.locator('.board.play button.last').count(), 2);
  await shot('9-analysis');

  await page.getByLabel('Only consider this move').fill('f8c5');
  await go.click();
  await page.getByText('(search restricted to this move)').waitFor({ timeout: 60_000 });
  assert.match(await page.locator('.best').innerText(), /Bc5/);
  await page.getByLabel('Only consider this move').fill('');

  await page.getByLabel('Limit value').fill('100000000');
  await go.click();
  await page.locator('.pv').first().waitFor();
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByText('You stopped this search').waitFor({ timeout: 10_000 });
  await page.getByLabel('Limit value').fill('50000');

  await fen.fill('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3');
  await go.click();
  await page.getByText('There is no legal move here').waitFor({ timeout: 30_000 });
  await page.getByRole('heading', { name: 'Checkmate' }).waitFor();
  await fen.fill('garbage'); assert(await go.isDisabled());

  // Real engine, real time limit: drive the host directly with a limit it cannot meet.
  const harness = (await bundle({ stdin: { contents: "export { loadEngine } from './src/engine/load.ts'", resolveDir: '.', loader: 'ts' }, bundle: true, format: 'esm', write: false })).outputFiles[0].text;
  await page.route('**/harness.js', r => r.fulfill({ contentType: 'text/javascript', body: harness }));
  const timed = await page.evaluate(async f => {
    const { loadEngine } = await import('/harness.js');
    const item = (await (await fetch('/api/builds')).json()).items.find(b => b.status === 'approved');
    const engine = await loadEngine(item.runtime);
    const slow = await engine.analyse({ fen: f, limit: { type: 'nodes', value: 100_000_000 } }, { wallTimeoutMs: 400 });
    const after = await engine.analyse({ fen: f, limit: { type: 'nodes', value: 500_000 } });
    engine.dispose();
    return { slow: slow.completion, after: [after.completion, after.bestMove] };
  }, FEN);
  assert.deepEqual(timed, { slow: 'timeout', after: ['complete', 'g8f6'] }, 'same move as the reference measurement');

  // A file that does not match its hash must not run; a good retry must then work.
  await page.reload(); await fen.fill(FEN); await page.getByLabel('Limit value').fill('50000');
  await page.route('**/*.wasm', r => r.fulfill({ contentType: 'application/wasm', body: Buffer.from('tampered') }));
  await go.click();
  await page.getByRole('alert').filter({ hasText: 'does not match its registered hash' }).waitFor();
  await page.unroute('**/*.wasm');
  await go.click(); await done();

  // Simulated crash: raise an error event on the live engine worker, then search again.
  await page.addInitScript(() => { const W = window.Worker; window.__workers = []; window.Worker = class extends W { constructor(...a) { super(...a); window.__workers.push(this); } }; });
  await page.reload(); await fen.fill(FEN); await page.getByLabel('Limit value').fill('100000000');
  await go.click(); await page.locator('.pv').first().waitFor();
  await page.evaluate(() => window.__workers.at(-1).onerror(new ErrorEvent('error', { message: 'simulated' })));
  await page.getByText('The search failed: The engine crashed: simulated').waitFor();
  await page.getByLabel('Limit value').fill('50000');
  await go.click();
  await page.getByText('Best move').waitFor({ timeout: 30_000 });
  assert.equal(await page.evaluate(() => window.__workers.length), 2, 'a fresh worker replaced the crashed one');

  // --- Start, compute with the real worker, read the results ---
  await page.goto(`${srv.url}/#/experiments`);
  await page.getByRole('button', { name: 'New experiment' }).click();
  await page.getByLabel('Name').fill('Two runs of two positions');
  await page.getByRole('checkbox', { name: /Lite, single thread/ }).check();
  await page.getByLabel('Positions').fill(`${FEN}\nrnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1`);
  await page.getByLabel('Lines per position').selectOption('3');
  await page.getByLabel('Independent runs').selectOption('2');
  await page.getByRole('button', { name: 'Save experiment' }).click();
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await page.getByText('0 of 4 completed. 4 waiting').waitFor();
  await page.getByText('No results yet.').waitFor();
  await shot('11-running');
  const work = () => promisify(execFile)(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, '--drain']);
  await work();
  await page.getByText('2 of 4 completed. 2 waiting').waitFor({ timeout: 15_000 }); // the page refreshes itself
  await work();
  await page.getByText('4 of 4 completed.').waitFor({ timeout: 15_000 });
  await page.getByText('Runs match').nth(3).waitFor();
  assert.equal(await page.locator('section[aria-label="Selected result"] .pv').count(), 3);
  await page.getByRole('button', { name: FEN }).first().click();
  await page.locator('section[aria-label="Selected result"] h3').filter({ hasText: 'Nf6' }).waitFor();
  await page.locator('section[aria-label="Selected result"]').getByRole('button', { name: 'Next' }).click();
  assert.equal(await page.locator('section[aria-label="Selected result"] .board span.hl').count(), 2);
  await shot('12-results');
  const resultsUrl = page.url();

  await page.getByRole('link', { name: 'Experiments', exact: true }).click();
  await page.getByRole('link', { name: 'Italian Game replies' }).click();
  await page.getByText('Italian Game replies').waitFor();
  await page.goto(`${srv.url}/#/`);
  await page.getByText('Positions analysed').waitFor();
  await shot('13-overview-counts');

  await page.goto(`${srv.url}/#/experiments`);
  await page.getByRole('button', { name: 'New experiment' }).click();
  await page.getByLabel('Name').fill('To be cancelled');
  await page.getByRole('checkbox', { name: /Lite, single thread/ }).check();
  await page.getByLabel('Positions').fill(FEN);
  await page.getByRole('button', { name: 'Save experiment' }).click();
  await page.getByRole('button', { name: 'Start experiment' }).click();
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Cancel experiment' }).click();
  await page.getByText('0 of 1 completed. 1 cancelled').waitFor();

  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(resultsUrl); await page.getByText('Runs match').first().waitFor(); await noSideScroll(); await shot('14-mobile-results');
  for (const hash of ['', 'analyse', 'engines', 'experiments', 'contribute', 'docs', 'settings']) {
    await page.goto(`${srv.url}/#/${hash}`); await page.locator('h1').waitFor(); await page.waitForLoadState('networkidle'); await noSideScroll();
  }
  await page.goto(srv.url); await page.getByText('Italian Game replies').waitFor(); await shot('6-mobile-overview');
  await page.getByText('Italian Game replies').click(); await page.getByRole('heading', { level: 1, name: 'Italian Game replies' }).waitFor(); await page.locator('.board').waitFor(); await noSideScroll(); await shot('7-mobile-experiment');
  await page.goto(`${srv.url}/#/analyse`); await page.getByRole('button', { name: 'Analyse', exact: true }).click();
  await page.getByText('Reproduction details').waitFor({ timeout: 60_000 }); await noSideScroll(); await shot('10-mobile-analysis');
  assert.deepEqual(problems, [], 'console or CSP errors');

  await page.route('**/api/**', r => r.abort());
  await page.goto(`${srv.url}/#/engines`);
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  await page.unroute('**/api/**');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('link', { name: 'Stockfish', exact: true }).waitFor();
  console.log('end-to-end: passed');
} finally { await browser.close(); srv.stop(); remove(dir); }
