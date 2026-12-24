// The site around the pages, in Chromium: a game begun on the front page, dragging, stepping, taking back, the theme and sound
// choices, moving on the Analyse board, confirming online moves, Help and its sections, clearing this browser, and the phone's menu.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { migrate, newState, remove, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState();
migrate(dir);
const srv = await start(dir, 9010, { CONTACT: 'help@example.org', SOURCE_URL: 'https://example.org/source' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const visitor = async options => {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options })).newPage();
  p.on('pageerror', e => problems.push(String(e))); p.on('console', m => m.type() === 'error' && problems.push(m.text()));
  return p;
};
const center = async (p, s) => { const b = await p.locator(`.board.play [data-sq=${s}]`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const drag = async (p, from, to) => { const [a, b] = await center(p, from), [c, d] = await center(p, to); await p.mouse.move(a, b); await p.mouse.down(); await p.mouse.move((a + c) / 2, (b + d) / 2, { steps: 3 }); await p.mouse.move(c, d, { steps: 3 }); await p.mouse.up(); };
const rows = p => p.locator('.movelist > div');
const answered = (p, n) => p.waitForFunction(k => document.querySelectorAll('.movelist > div')[k - 1]?.querySelectorAll('button').length === 2, n, { timeout: 60_000 });
const occupied = (p, s) => p.locator(`.board.play [data-sq=${s}] .pc`).count();

try {
  const head = await (await fetch(srv.url)).text();
  assert(head.includes(`content="${srv.url}/site/share.png"`), 'the shared-link picture has a full address');
  for (const f of ['icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'share.png', 'manifest.webmanifest']) assert.equal((await fetch(`${srv.url}/site/${f}`)).status, 200, f);
  assert.match(await (await fetch(`${srv.url}/robots.txt`)).text(), /Disallow: \/api\//);

  const a = await visitor();
  await a.goto(srv.url);
  await a.getByRole('heading', { name: 'Play chess and find out why you won or lost' }).waitFor();
  assert.equal(await a.title(), 'UCRN: play chess and review your games');
  await drag(a, 'e2', 'e4');
  await a.waitForURL(/#\/play$/);
  await answered(a, 1);
  assert.match(await rows(a).first().textContent(), /^1\. e4 \S+/);
  step('a piece dragged on the front page starts a game with that move, and the opponent answers');

  await drag(a, 'g1', 'f3');
  await answered(a, 2);
  await drag(a, 'f3', 'f6');
  assert.equal(await rows(a).count(), 2, 'a piece dropped where it cannot go stays where it was');
  await a.keyboard.press('Home');
  assert.equal(await occupied(a, 'e2'), 1, 'the first position is shown');
  assert.equal(await a.locator('.board.play button.can-move').count(), 0, 'no moves can be played while looking back');
  await a.keyboard.press('ArrowRight');
  assert.deepEqual([await occupied(a, 'e2'), await occupied(a, 'e4')], [0, 1]);
  await a.getByRole('button', { name: 'Latest position' }).click();
  await a.getByRole('button', { name: 'Take back' }).click();
  await a.waitForFunction(() => document.querySelectorAll('.movelist > div').length === 1);
  assert.equal(await occupied(a, 'g1'), 1, 'the knight is home again');
  await a.screenshot({ path: 'tests/shots/80-game.png' });
  step('moves can be stepped through with the keyboard, and the last one taken back');

  await a.getByRole('button', { name: 'Resign' }).click();
  await a.getByText(/won: you resigned/).waitFor();
  await a.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await a.getByRole('button', { name: 'Copy PGN' }).click();
  await a.getByRole('button', { name: 'Copied' }).waitFor();
  assert.match(await a.evaluate(() => navigator.clipboard.readText()), /\[Result "0-1"\]\n\n1\. e4 \S+ \{.*resigned.*\} 0-1/);
  await a.getByRole('button', { name: 'Play again, colours swapped' }).click();
  await a.waitForFunction(() => document.querySelectorAll('.movelist > div button').length === 1, null, { timeout: 60_000 });
  assert.equal(await a.locator('.board.play > button').first().getAttribute('data-sq'), 'h1', 'the board is turned to Black’s side');
  step('a finished game is copied as PGN, and a rematch swaps colours');

  await a.goto(`${srv.url}/#/settings`);
  await a.locator('.theme-picker').getByText('Light', { exact: true }).click();
  assert.equal(await a.evaluate(() => document.documentElement.dataset.theme), 'light');
  await a.getByRole('switch', { name: /Less movement/ }).check();
  await a.reload();
  await a.getByRole('heading', { name: 'Settings' }).waitFor();
  assert.deepEqual(await a.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.hasAttribute('data-calm')]), ['light', true]);
  await a.screenshot({ path: 'tests/shots/81-settings-light.png' });
  step('the light theme and reduced movement are kept after a reload');

  await a.goto(`${srv.url}/#/docs/privacy`);
  await a.waitForFunction(() => { const y = document.getElementById('help-privacy')?.getBoundingClientRect().top; return y !== undefined && y < innerHeight; });
  await a.getByRole('link', { name: 'help@example.org' }).first().waitFor();
  await a.goto(`${srv.url}/#/docs/credits`);
  await a.locator('.help-body a[href="https://example.org/source"]').first().waitFor();
  step('Help opens at the section asked for, with the owner’s contact and source code addresses');

  // Online: two browsers, one of which confirms each move.
  await a.goto(`${srv.url}/#/settings`);
  await a.getByRole('switch', { name: /Confirm each online move/ }).check();
  await a.goto(`${srv.url}/#/play?tab=online`);
  await a.getByRole('button', { name: '10+5' }).click();
  await a.getByLabel('You play').selectOption('white');
  await a.getByRole('button', { name: 'Create game' }).click();
  const link = await a.getByLabel('Link to this game').inputValue();
  const b = await visitor();
  await b.goto(srv.url);
  await b.locator('.open-games a').first().waitFor();
  await b.goto(link);
  await b.getByRole('button', { name: 'Join this game' }).click();
  await a.getByText('Your move.').waitFor();
  await drag(a, 'd2', 'd4');
  await a.getByRole('button', { name: 'Choose again' }).click();
  assert.equal(await occupied(a, 'd2'), 1, 'nothing was played');
  await drag(a, 'e2', 'e4');
  await a.getByRole('button', { name: 'Play it' }).click();
  await b.waitForFunction(() => /e4/.test(document.querySelector('.movelist')?.textContent ?? ''));
  assert.match(await a.locator('.clock').first().textContent(), /^\d+:\d\d$/);
  await b.goto(srv.url);
  await b.locator('.my-games .your-turn').waitFor();
  await b.screenshot({ path: 'tests/shots/82-home-your-turn.png' });
  step('an online move waits for “Play it”, and the front page tells the other player it is their turn');

  a.once('dialog', d => d.accept());
  await a.goto(`${srv.url}/#/settings`);
  await a.getByRole('button', { name: 'Remove everything from this browser' }).click();
  await a.getByRole('button', { name: 'Removed' }).waitFor();
  assert.deepEqual(await a.evaluate(() => Object.keys(localStorage)), []);
  step('everything the site keeps in the browser can be removed');

  const phone = await visitor({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const r of ['', 'play', 'review', 'analyse', 'rewards', 'contribute', 'engines', 'experiments', 'datasets', 'library', 'docs', 'settings']) {
    await phone.goto(`${srv.url}/#/${r}`);
    await phone.locator('main h1').first().waitFor();
    assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scrolling on ${r || 'home'}`);
  }
  const quick = phone.getByRole('navigation', { name: 'Quick' });
  await quick.getByRole('button', { name: 'Menu' }).click();
  await phone.screenshot({ path: 'tests/shots/83-phone-menu.png' });
  await phone.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Engines' }).click();
  await phone.getByRole('heading', { name: 'Engines', exact: true }).waitFor();
  assert.equal(await phone.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Datasets' }).isVisible(), false, 'choosing a page closes the menu');
  await quick.getByRole('link', { name: 'Play' }).click();
  await phone.getByRole('heading', { name: 'Play', exact: true }).waitFor();
  step('every page fits a phone, and its bottom bar and menu reach them');

  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('Site browser test: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); await srv.stop(); remove(dir); }
