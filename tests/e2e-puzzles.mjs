// Puzzles, the practice partner and kept computer games in Chromium: solving, failing, hints, themes, the daily puzzle and both
// runs with the shipped puzzles; then a game against the partner that survives a reload and is reviewed from its list.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { migrate, newState, remove, SECRET, start } from './server.mjs';

const dir = newState();
migrate(dir);
const srv = await start(dir, 8901);
const browser = await chromium.launch();
const problems = [];
mkdirSync('tests/shots', { recursive: true });
const step = m => console.log(`  ok  ${m}`);
const watch = p => { p.on('pageerror', e => problems.push(String(e))); p.on('console', m => m.type() === 'error' && problems.push(m.text())); p.on('dialog', d => d.accept()); return p; };

/** Every shipped puzzle by its first position, read from the server as the page does. */
const known = new Map();
for (let b = 500; b <= 2700; b += 100) for (const line of (await (await fetch(`${srv.url}/puzzles/${b}.txt`)).text()).trim().split('\n')) { const [id, fen, moves, rating, , themes] = line.split('|'); known.set(fen.split(' ').slice(0, 2).join(' '), { id, moves: moves.split(' '), rating: Number(rating), themes }); }
const LETTER = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
const placement = async page => {
  const squares = await page.locator('.puzzle-board [data-sq]').evaluateAll(all => Object.fromEntries(all.map(x => [x.dataset.sq, x.getAttribute('aria-label')])));
  return [8, 7, 6, 5, 4, 3, 2, 1].map(r => [...'abcdefgh'].map(f => { const m = squares[f + r].match(/, (white|black) (\w+)/); return m ? (m[1] === 'white' ? LETTER[m[2]].toUpperCase() : LETTER[m[2]]) : '1'; }).join('').replace(/1+/g, x => x.length)).join('/');
};
const say = page => page.locator('.puzzle-say');
/** The puzzle on the board, once it is the solver's turn. The board then shows the position after the first move. */
async function current(page) {
  await page.getByText(/Find the best move for (White|Black)\./).waitFor();
  const now = await placement(page), mine = /White/.test(await say(page).textContent()) ? 'w' : 'b';
  for (const [k, p] of known) { const [fen, turn] = k.split(' '); if (turn !== mine && after(fen, p.moves[0]) === now) return p; }
  throw new Error(`the board shows no shipped puzzle: ${now}`);
}
/** The pieces after a move that is not castling, en passant or a promotion out of the ordinary. */
function after(fen, uci) {
  const g = fen.split('/').map(r => [...r].flatMap(c => (/\d/.test(c) ? Array(Number(c)).fill('1') : [c]))), at = s => [8 - Number(s[1]), 'abcdefgh'.indexOf(s[0])];
  const [a, b] = at(uci.slice(0, 2)), [c, d] = at(uci.slice(2, 4)), p = g[a][b];
  if (/k/i.test(p) && Math.abs(b - d) === 2) { const [from, to] = d > b ? [7, 5] : [0, 3]; g[a][to] = g[a][from]; g[a][from] = '1'; }
  if (/p/i.test(p) && b !== d && g[c][d] === '1') g[a][d] = '1';
  g[a][b] = '1'; g[c][d] = uci[4] ? (p === 'P' ? uci[4].toUpperCase() : uci[4]) : p;
  return g.map(r => r.join('').replace(/1+/g, x => x.length)).join('/');
}
async function move(page, uci) {
  await page.waitForFunction(s => document.querySelector(`.puzzle-board [data-sq=${s}].can-move`), uci.slice(0, 2));
  await page.locator(`.puzzle-board [data-sq=${uci.slice(0, 2)}]`).click();
  await page.locator(`.puzzle-board [data-sq=${uci.slice(2, 4)}]`).click();
  if (uci[4]) await page.getByRole('button', { name: `promote to ${{ q: 'queen', r: 'rook', b: 'bishop', n: 'knight' }[uci[4]]}` }).click();
}
const solve = async (page, p) => { for (let i = 1; i < p.moves.length; i += 2) await move(page, p.moves[i]); };
/** A legal move other than the answer, by the king if it has one: that is never another mate. */
async function wrong(page, p) {
  const answer = p.moves[1];
  for (const from of await page.locator('.puzzle-board .can-move').evaluateAll(all => all.sort((a, b) => / king/.test(b.getAttribute('aria-label')) - / king/.test(a.getAttribute('aria-label'))).map(x => x.dataset.sq))) {
    await page.locator(`.puzzle-board [data-sq=${from}]`).click();
    const to = (await page.locator('.puzzle-board .target').evaluateAll(all => all.map(x => x.dataset.sq))).find(t => from + t !== answer.slice(0, 4));
    if (to) { await page.locator(`.puzzle-board [data-sq=${to}]`).click(); const box = page.getByRole('button', { name: 'promote to queen' }); if (await box.count()) await box.click(); return; }
    await page.locator(`.puzzle-board [data-sq=${from}]`).click();
  }
  throw new Error('no other move');
}
const record = page => page.evaluate(() => JSON.parse(localStorage.getItem('ucrn-puzzles')));

try {
  const page = watch(await browser.newPage({ viewport: { width: 1280, height: 900 } }));
  await page.goto(`${srv.url}/#/puzzles`);
  const first = await current(page);
  assert.ok(Math.abs(first.rating - 1500) <= 200, `the first puzzle is near 1500, not ${first.rating}`);
  await solve(page, first);
  await page.getByText('Solved.', { exact: true }).waitFor();
  let r = await record(page);
  assert.equal(r.solved, 1); assert.equal(r.history[0].id, first.id); assert.ok(r.rating.rating > 1500);
  assert.match(await page.locator('.change').textContent(), /^\+\d+/);
  assert.equal(await page.getByRole('link', { name: 'see it at Lichess' }).getAttribute('href'), `https://lichess.org/training/${first.id}`);
  await page.locator('.puzzle-line button').first().click();
  assert.equal(await placement(page), after([...known].find(([, p]) => p.id === first.id)[0].split(' ')[0], first.moves[0]), 'the first move of the line shows the position after it');
  await page.screenshot({ path: 'tests/shots/60-puzzle-solved.png' });
  step('a puzzle near your rating is solved move by move, and the rating goes up');

  await page.keyboard.press('Tab'); await page.getByRole('button', { name: 'Next puzzle' }).click();
  const second = await current(page), before = (await record(page)).rating.rating;
  assert.notEqual(second.id, first.id);
  await wrong(page, second);
  await page.getByText('That is not it. Try again.').waitFor();
  r = await record(page);
  assert.equal(r.tried, 2); assert.equal(r.solved, 1); assert.ok(r.rating.rating < before);
  await solve(page, second); // the wrong move has been taken back
  await page.getByText('Solved.', { exact: true }).waitFor();
  assert.deepEqual(await record(page), r, 'solving it after a mistake changes nothing');
  step('a wrong move is taken back and costs rating once');

  await page.getByRole('button', { name: 'Next puzzle' }).click();
  const third = await current(page);
  await page.getByRole('button', { name: 'Hint' }).click();
  assert.equal(await page.locator('.puzzle-board .hinted').getAttribute('data-sq'), third.moves[1].slice(0, 2));
  await page.getByRole('button', { name: 'Show the solution' }).click();
  await page.getByText('This was the solution.').waitFor();
  assert.equal(await page.locator('.puzzle-line button').count(), third.moves.length);
  assert.equal((await record(page)).tried, 3);
  step('a hint points at the piece, and the solution can be stepped through');

  await page.reload(); await current(page);
  assert.equal((await record(page)).tried, 3);
  assert.match(await page.locator('.puzzle-rating').textContent(), new RegExp(`^${Math.round((await record(page)).rating.rating)}\\?`));
  await page.goto(`${srv.url}/#/puzzles/themes`);
  await page.getByRole('link', { name: /^Fork/ }).click();
  const rated = (await record(page)).rating, fork = await current(page);
  assert.match(fork.themes, /6/, 'the sixth theme is the fork');
  await solve(page, fork); await page.getByText('Solved.', { exact: true }).waitFor();
  assert.deepEqual((await record(page)).rating, rated, 'practice does not change the rating');
  step('the record survives a reload, and themes give only that theme, unrated');

  await page.goto(`${srv.url}/#/`);
  await page.getByRole('region', { name: 'Today’s puzzle' }).getByRole('link', { name: 'Solve it' }).click();
  const today = await current(page);
  await solve(page, today); await page.getByText('You solved today’s puzzle.').waitFor(); await page.getByText('1 day in a row.').waitFor();
  const other = watch(await (await browser.newContext()).newPage());
  await other.goto(`${srv.url}/#/puzzles/daily`);
  assert.equal((await current(other)).id, today.id);
  await other.close();
  step('everyone gets the same puzzle of the day');

  await page.goto(`${srv.url}/#/puzzles/climb`);
  await page.getByRole('button', { name: 'Start' }).click();
  let last = null;
  for (let i = 0; i < 3; i++) { await page.waitForFunction(n => document.querySelector('.run-bar b')?.textContent === String(n) && /Find the best/.test(document.querySelector('.puzzle-say')?.textContent ?? ''), i); const p = await current(page); assert.notEqual(p.id, last?.id); assert.ok(p.rating < 1000); await solve(page, p); last = p; }
  await page.waitForFunction(() => document.querySelector('.run-bar b')?.textContent === '3' && /Find the best/.test(document.querySelector('.puzzle-say')?.textContent ?? ''));
  await wrong(page, await current(page));
  await page.getByRole('heading', { name: '3 solved' }).waitFor(); await page.getByText('Your best yet.').waitFor();
  assert.equal(await page.locator('.missed li').count(), 1);
  assert.equal((await record(page)).best.climb, 3);
  await page.screenshot({ path: 'tests/shots/61-puzzle-climb.png' });
  step('a climb ends at the first mistake, keeps the best score and shows the puzzle that was missed');

  await page.goto(`${srv.url}/#/puzzles/clock`);
  await page.getByRole('button', { name: 'Start' }).click();
  for (let i = 0; i < 3; i++) { await page.waitForFunction(n => document.querySelectorAll('.lives .on').length === n && /Find the best/.test(document.querySelector('.puzzle-say')?.textContent ?? ''), 3 - i); await wrong(page, await current(page)); }
  await page.getByRole('heading', { name: '0 solved' }).waitFor();
  assert.equal(await page.locator('.missed li').count(), 3);
  step('three mistakes end the three minutes');

  // The practice partner needs the approved browser build of Stockfish.
  assert.equal((await page.goto(`${srv.url}/#/play`), await page.getByRole('button', { name: /^Variant bot/ }).waitFor(), await page.getByRole('button', { name: /^Practice partner/ }).count()), 0);
  const admin = watch(await browser.newPage());
  await admin.goto(`${srv.url}/#/settings`);
  await admin.getByLabel('Administrator secret').fill(SECRET); await admin.getByRole('button', { name: 'Sign in' }).click();
  await admin.getByText('You are signed in').waitFor();
  await admin.goto(`${srv.url}/#/engines`);
  await admin.getByRole('button', { name: 'Add shipped Stockfish 19 (Lite, single thread)' }).click();
  await admin.getByRole('button', { name: 'Test and approve' }).last().click();
  for (let k = 0; !(await (await fetch(`${srv.url}/api/builds`)).json()).items.some(b => b.status === 'approved'); k++) { assert.ok(k < 60, 'Stockfish was not approved within a minute'); await new Promise(r => setTimeout(r, 1000)); }
  await admin.close();

  await page.reload();
  await page.getByRole('button', { name: /^Practice partner/ }).click();
  assert.equal(await page.getByLabel('Strength').locator('option').count(), 10);
  await page.getByLabel('Strength').selectOption({ label: 'Rated 1800' });
  await page.getByRole('button', { name: 'Play Practice partner' }).click();
  await page.locator('.board.play [data-sq=e2]').click(); await page.locator('.board.play [data-sq=e4]').click();
  const moved = () => page.waitForFunction(() => /^1\.\s*e4\s*\S+/.test(document.querySelector('.movelist div')?.textContent ?? ''), null, { timeout: 60_000 });
  await moved();
  const line = await page.locator('.movelist').textContent();
  assert.match(await page.locator('.play-layout aside').textContent(), /Opening: \S/, 'the opening is named beside the board');
  await page.reload();
  await page.getByRole('region', { name: 'Unfinished games' }).getByRole('link', { name: /Practice partner/ }).click();
  await moved();
  assert.equal(await page.locator('.movelist').textContent(), line);
  await page.getByText('Rated 1800').waitFor();
  await page.getByRole('button', { name: 'Resign' }).click(); await page.getByText('Practice partner won: you resigned.').waitFor();
  step('a game against the practice partner survives a reload and goes on where it was');

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: /^Practice partner/ }).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Unfinished games' }).count(), 0);
  assert.equal(await page.getByLabel('Strength').inputValue(), '6', 'the strength you last chose is remembered');
  await page.goto(`${srv.url}/#/review`);
  await page.getByRole('region', { name: 'Your games against the computer' }).getByRole('button', { name: /^Lost Practice partner/ }).click();
  await page.getByText('Practice partner (Rated 1800)').waitFor();
  await page.getByRole('button', { name: 'Start review' }).waitFor();
  step('a finished game is listed for review');

  await page.goto(`${srv.url}/#/help/puzzles`);
  await page.getByRole('heading', { name: 'Puzzles', exact: true }).waitFor();
  step('#/help opens Help');
  assert.deepEqual(problems, []);
  console.log('all puzzle checks passed');
} finally { await browser.close(); await srv.stop(); remove(dir); }
