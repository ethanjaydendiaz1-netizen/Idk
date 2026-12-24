// Game review in Chromium with real Stockfish: both shipped Stockfish 19 builds (single- and multi-threaded) are approved,
// the review settings list them, and a review runs on the multi-threaded build with the threads, hash, depth and lines chosen.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { migrate, newState, remove, sql, start, SECRET } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState();
migrate(dir);
const srv = await start(dir, 8991);
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const builds = async () => (await (await fetch(`${srv.url}/api/builds`)).json()).items;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', e => problems.push(String(e)));
  page.on('console', m => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && problems.push(m.text()));
  await page.goto(`${srv.url}/#/settings`);
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();
  for (const label of ['Lite, single thread', 'Lite, multi-threaded']) {
    await page.goto(`${srv.url}/#/engines`);
    await page.getByRole('button', { name: `Add shipped Stockfish 19 (${label})` }).click();
    await page.getByRole('button', { name: 'Test and approve' }).last().click();
    for (let k = 0; !(await builds()).some(b => b.label === label && b.status === 'approved'); k++) {
      assert(k < 120, `${label} was not approved within two minutes`);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  assert.equal(await page.evaluate(() => crossOriginIsolated), true, 'the site is cross-origin isolated, so WebAssembly threads can run');
  step('both shipped Stockfish 19 builds pass the self-test in the browser and are approved');

  // Legal's mate, played on this device.
  const game = { id: 'local', startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: ['e2e4', 'e7e5', 'g1f3', 'd7d6', 'f1c4', 'c8g4', 'b1c3', 'g7g6', 'f3e5', 'g4d1', 'c4f7', 'e8e7', 'c3d5'], white: 'You', black: 'Computer', result: '1-0', you: 'white' };
  await page.evaluate(g => sessionStorage.setItem('ucrn-review-local', JSON.stringify(g)), game);
  await page.goto(`${srv.url}/#/review/local`);
  await page.reload();
  const selects = page.locator('.review-settings select'), inputs = page.locator('.review-settings input');
  await page.waitForFunction(() => (document.querySelector('.review-settings select')?.options.length ?? 0) >= 4);
  assert.deepEqual(await selects.nth(0).locator('option').allTextContents(), ['Automatic (Stockfish 19 (Lite, multi-threaded))', 'Stockfish 19 (Lite, multi-threaded)', 'Stockfish 19 (Lite, single thread)', 'UCRN Student (weaker than Stockfish)']);
  await selects.nth(0).selectOption({ label: 'Stockfish 19 (Lite, single thread)' });
  assert.equal(await selects.nth(1).isDisabled(), true, 'a single-thread build cannot be given threads');
  await selects.nth(0).selectOption({ label: 'Stockfish 19 (Lite, multi-threaded)' });
  assert.deepEqual(await selects.nth(1).locator('option').allTextContents(), ['1 thread', '2 threads', '3 threads', '4 threads', '5 threads', '6 threads', '7 threads', '8 threads'].map((t, i) => i < 2 ? t : `${t} (Deep review)`));
  assert.deepEqual(await selects.nth(2).locator('option').allTextContents(), ['16 MB', '32 MB', '64 MB', '128 MB (Deep review)', '256 MB (Deep review)', '512 MB (Deep review)']);
  await selects.nth(1).selectOption('2');
  await selects.nth(2).selectOption('64');
  await selects.nth(3).selectOption('depth');
  await inputs.nth(0).fill('5');
  assert.equal(await inputs.nth(0).inputValue(), '5', 'what is typed stays while typing');
  await inputs.nth(0).fill('99'); await inputs.nth(0).press('Tab');
  assert.equal(await inputs.nth(0).inputValue(), '20', 'without Deep review, depth stops at 20');
  await inputs.nth(0).fill('12'); await inputs.nth(0).press('Tab');
  await page.screenshot({ path: 'tests/shots/60-review-settings.png' });
  step('the settings list every engine that can review; threads, hash, limit and lines stay inside the caps');

  await page.getByRole('button', { name: 'Start review' }).click();
  assert.equal(await page.getByRole('button', { name: 'Start review' }).count(), 0, 'busy at once: no second start while the engine loads');
  const status = await page.locator('.muted', { hasText: /positions · Stockfish/ }).first().textContent({ timeout: 60_000 });
  assert.match(status, /Stockfish 19 \(Lite, multi-threaded\) · depth 12 a position, 2 lines, 2 threads, 64 MB hash/);
  await page.locator('.review-counts').waitFor({ timeout: 180_000 });
  const moves = await page.locator('.review-moves, .movelist').first().textContent();
  assert.match(moves, /!!\s*Nxe5/, 'Nxe5 is brilliant');
  assert.match(moves, /\?\?\s*Bxd1/, 'Bxd1 is a blunder');
  assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('ucrn-review-settings'))).limit, { type: 'depth', value: 12 });
  await page.screenshot({ path: 'tests/shots/61-review-stockfish.png', fullPage: true });
  step('a review runs on multi-threaded Stockfish with the chosen settings, which are kept for next time');

  // The student engine searches in its own thread: a deep search leaves the page working, and Stop ends it without an error.
  await page.getByText(/Reviewed by Stockfish 19 \(Lite, multi-threaded\) · depth 12/).waitFor();
  await page.getByRole('button', { name: 'Review again with other settings' }).click();
  await selects.nth(0).selectOption({ label: 'UCRN Student (weaker than Stockfish)' });
  await selects.nth(3).selectOption('depth');
  await inputs.nth(0).fill('20'); await inputs.nth(0).press('Tab');
  await page.getByRole('button', { name: 'Start review' }).click();
  await page.locator('.muted', { hasText: /positions · UCRN Student/ }).first().waitFor();
  await page.waitForTimeout(1500);
  const t0 = Date.now();
  assert.equal(await page.evaluate(() => 1 + 1), 2);
  assert.ok(Date.now() - t0 < 1000, 'the page answers while the student engine searches');
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Start review' }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'stopping is not an error');
  await selects.nth(3).selectOption('nodes');
  await inputs.nth(0).fill('2000'); await inputs.nth(0).press('Tab');
  await page.getByRole('button', { name: 'Start review' }).click();
  await page.locator('.review-counts').waitFor({ timeout: 120_000 });
  await page.getByText(/Reviewed by UCRN Student/).waitFor();
  step('the student engine reviews in its own thread; the page stays responsive and Stop is not an error');
  await page.getByRole('button', { name: 'Review again with other settings' }).click();
  await selects.nth(0).selectOption({ label: 'Stockfish 19 (Lite, multi-threaded)' });

  // Deep review: the higher caps, here 512 MB of hash and every core this machine reports (up to 8).
  const key = 'ucrn_rk_' + 'D'.repeat(43);
  await page.evaluate(async k => { localStorage.setItem('ucrn-reward-key', JSON.stringify(k)); await fetch('/api/rewards/me', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' } }); }, key);
  const acct = sql(dir, 'SELECT id FROM reward_accounts')[0].results[0].id;
  sql(dir, `INSERT INTO reward_items(account_id,item_id,at) VALUES('${acct}','feature-deep-review',1)`);
  await page.evaluate(() => sessionStorage.clear());
  await page.evaluate(g => sessionStorage.setItem('ucrn-review-local', JSON.stringify(g)), game);
  await page.reload();
  await page.getByText('Deep review is yours').waitFor();
  const enabled = async n => (await selects.nth(n).locator('option:not([disabled])').allTextContents());
  assert.equal((await enabled(1)).length, 8, 'with Deep review, every thread count up to 8 can be picked, whatever the device');
  assert.deepEqual(await enabled(2), ['16 MB', '32 MB', '64 MB', '128 MB', '256 MB', '512 MB']);
  await selects.nth(1).selectOption('8');
  await selects.nth(2).selectOption('512');
  await selects.nth(3).selectOption('depth');
  await inputs.nth(0).fill('10'); await inputs.nth(0).press('Tab');
  await page.getByRole('button', { name: 'Start review' }).click();
  assert.match(await page.locator('.muted', { hasText: /positions · Stockfish/ }).first().textContent({ timeout: 60_000 }), /8 threads, 512 MB hash/);
  await page.locator('.review-counts').waitFor({ timeout: 180_000 });
  step('with Deep review, the multi-threaded build reviews with 8 threads and 512 MB of hash');

  await page.getByRole('button', { name: 'Review another game (paste PGN)' }).click();
  await page.getByLabel('Game (PGN)').fill('1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf8+');
  await page.getByRole('button', { name: 'Review this game' }).click();
  assert.equal(await page.getByRole('alert').textContent(), 'Move 4. Qxf8+ is not legal in that position.');
  await page.getByLabel('Game (PGN)').fill('[White "Ann"]\n[Black "Bo"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0');
  await page.getByLabel('You played').selectOption('black');
  await page.getByRole('button', { name: 'Review this game' }).click();
  await page.locator('.review-settings select').first().waitFor();
  await page.getByRole('button', { name: 'Start review' }).click();
  await page.locator('.review-counts').waitFor({ timeout: 120_000 });
  assert.equal(await page.locator('.review-moves, .review-main').first().isVisible(), true);
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(`${srv.url}/#/`);
  await page.getByRole('heading', { name: 'Play chess and find out why you won or lost' }).waitFor();
  await page.goto(`${srv.url}/#/review`);
  await page.getByLabel('Game (PGN)').waitFor();
  step('a pasted PGN is checked move by move, then reviewed on this device');

  assert.deepEqual(problems, []);
  console.log('Review browser test: passed');
} catch (e) {
  console.error(e); console.error(problems); process.exitCode = 1;
} finally { await browser.close(); srv.stop(); remove(dir); }
