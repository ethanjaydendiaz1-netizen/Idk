// The Play page in Chromium: a fog-of-war game against the variant bot (with its intro, skipped), a game between two built-in
// engines, and an online game between two browsers (create, join by link, moves, draw offer accepted), then a phone-width check.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { migrate, newState, remove, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState();
migrate(dir);
const srv = await start(dir, 8990);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }); // software WebGL for the 3D board
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const watch = p => { p.on('pageerror', e => problems.push(String(e))); p.on('console', m => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && problems.push(m.text())); return p; };
const sq = (page, s) => page.locator(`.board.play button[aria-label^="${s}"]`);
const moves = page => page.locator('.movelist div');

try {
  const a = watch(await browser.newPage({ viewport: { width: 1280, height: 900 } }));
  await a.goto(`${srv.url}/#/play`);
  await a.getByRole('tab', { name: 'Against the computer' }).waitFor();
  await a.getByRole('button', { name: /^Variant bot/ }).click();
  await a.getByRole('button', { name: /^Fog of war/ }).click();
  await a.getByLabel('Strength').selectOption({ index: 0 });
  await a.getByLabel('You play').selectOption('white');
  await a.getByRole('button', { name: 'Play Variant bot' }).click();
  const intro = a.getByRole('dialog', { name: /Intro: Variant bot/ });
  await intro.waitFor();
  await a.waitForTimeout(2500);
  await a.screenshot({ path: 'tests/shots/40-intro-bot.png' });
  await a.getByRole('button', { name: 'Skip intro' }).click();
  await intro.waitFor({ state: 'detached' });
  step('the intro plays fullscreen and can be skipped');

  assert.equal(await a.locator('.board.play button.fog').count() > 20, true, 'most of the board is fogged at the start');
  assert.match(await sq(a, 'e7').getAttribute('aria-label'), /hidden/, "black's pawns are hidden");
  await sq(a, 'e2').click(); await sq(a, 'e4').click();
  await a.waitForFunction(() => document.querySelectorAll('.movelist div').length === 1 && /••••/.test(document.querySelector('.movelist div').textContent));
  assert.match(await moves(a).first().textContent(), /^1\. e2e4 ••••/);
  await a.screenshot({ path: 'tests/shots/41-play-fog.png' });
  step("in fog you see only your side's squares, and the bot's moves stay hidden");
  await a.getByRole('button', { name: 'Resign' }).click();
  await a.getByText('Variant bot won: you resigned.').waitFor();
  await a.getByText('Game review covers ordinary chess and Chess960.').waitFor();
  await a.getByRole('button', { name: 'New game' }).click();

  // Computer vs computer, intro off.
  await a.getByRole('tab', { name: 'Computer vs computer' }).click();
  await a.getByLabel('Play the cinematic intro').uncheck();
  await a.getByRole('group', { name: 'White engine' }).getByRole('button', { name: /^UCRN Student/ }).click();
  await a.getByRole('group', { name: 'Black engine' }).getByRole('button', { name: /^Variant bot/ }).click();
  await a.getByLabel('Black strength').selectOption({ index: 0 });
  assert.equal(await a.getByRole('button', { name: /^Atomic/ }).isDisabled(), true, 'modes one engine cannot play are disabled');
  await a.getByRole('button', { name: 'Start the game' }).click();
  await a.waitForFunction(() => document.querySelectorAll('.movelist div').length >= 3, null, { timeout: 60_000 });
  assert.equal(await a.getByRole('dialog').count(), 0, 'no intro when switched off');
  await a.screenshot({ path: 'tests/shots/42-play-engines.png' });
  step('two engines play each other, move by move');
  await a.getByRole('button', { name: 'New game' }).click();

  // Online.
  await a.getByRole('tab', { name: 'Online' }).click();
  await a.getByLabel('Your name (shown to your opponent)').fill('Ada');
  await a.getByRole('button', { name: /^Standard/ }).click();
  await a.getByLabel('You play').selectOption('white');
  await a.getByRole('button', { name: 'Create game' }).click();
  await a.waitForURL(/#\/play\/pg_/);
  await a.getByText('Waiting for someone to join').waitFor();
  const link = await a.getByLabel('Link to this game').inputValue();

  const b = watch(await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage());
  await b.goto(`${srv.url}/#/play`);
  await b.getByRole('tab', { name: 'Online' }).click();
  await b.getByRole('cell', { name: 'Ada (white)' }).waitFor();
  await b.goto(link);
  await b.getByRole('button', { name: 'Join this game' }).click();
  await b.getByRole('dialog', { name: /Intro: online game against Ada/ }).waitFor();
  await b.keyboard.press('Escape');
  await b.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await a.getByRole('dialog').count(), 0, 'the first browser switched intros off');
  step('the second browser finds the game in the lobby and joins by link; its intro plays (the first has intros off)');

  await a.getByText('Your move.').waitFor();
  await sq(a, 'e2').click(); await sq(a, 'e4').click();
  await b.waitForFunction(() => /e2e4/.test(document.querySelector('.movelist')?.textContent ?? ''));
  await sq(b, 'e7').click(); await sq(b, 'e5').click();
  await a.waitForFunction(() => /e7e5/.test(document.querySelector('.movelist')?.textContent ?? ''));
  assert.match(await a.locator('.clock').first().textContent(), /^\d:\d\d$/);
  await a.getByRole('button', { name: 'Offer a draw' }).click();
  await b.getByText('Your opponent offers a draw.').waitFor();
  await b.screenshot({ path: 'tests/shots/43-play-online.png' });
  await b.getByRole('button', { name: 'Accept' }).click();
  await a.getByText('Draw: draw agreed.').waitFor();
  const review = a.getByRole('link', { name: 'Review this game' });
  await review.waitFor();
  await a.getByText('See your mistakes and the better moves, move by move.').waitFor();
  step('moves reach the other browser, clocks run, a draw offer is accepted, and both players are offered a review');

  const phone = watch(await browser.newPage({ viewport: { width: 390, height: 844 } }));
  await phone.goto(link);
  await phone.locator('.board.play').waitFor();
  assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scrolling on a phone');
  await phone.screenshot({ path: 'tests/shots/44-play-phone.png', fullPage: true });
  step('a finished game reads on a phone without sideways scrolling');

  const t = watch(await browser.newPage({ viewport: { width: 1280, height: 900 } }));
  await t.addInitScript(() => { localStorage.setItem('ucrn-equipped', JSON.stringify({ board: 'classic', pieces: 'cburnett', mods: ['mod-3d'] })); localStorage.setItem('ucrn-play-intros', 'off'); });
  await t.goto(`${srv.url}/#/play`);
  await t.getByRole('button', { name: /^Variant bot/ }).click();
  await t.getByLabel('You play').selectOption('white');
  await t.getByRole('button', { name: 'Play Variant bot' }).click();
  await t.waitForSelector('.board3d[data-ready="1"]', { timeout: 30000 });
  const key = s => t.locator(`.board3d-access button[aria-label^="${s}"]`);
  await key('e2').focus(); await t.keyboard.press('Enter'); await key('e4').focus(); await t.keyboard.press('Enter');
  await t.waitForFunction(() => /^1\. e2e4 \S+/.test(document.querySelector('.movelist div')?.textContent ?? ''), null, { timeout: 20000 });
  await t.evaluate(() => document.activeElement?.blur?.());
  await t.locator('.board3d').screenshot({ path: 'tests/shots/45-play-3d.png' });
  step('the 3D board draws with WebGL and is playable from the keyboard');

  await review.click();
  await a.getByRole('heading', { name: 'Game review' }).waitFor();
  await a.getByText(/Ada \(White\) against/).waitFor();
  step('the review link opens the finished online game in game review');

  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('Play browser test: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); srv.stop(); remove(dir); }
