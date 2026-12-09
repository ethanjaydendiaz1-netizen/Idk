// Datasets in a real browser: create, import with duplicates, freeze, download and check the checksum, licence limits, a visitor's view.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
const E4_LATE = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 12 40';
const LINES = ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', E4, E4_LATE, 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1'];
mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8895, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const watch = page => { page.on('pageerror', e => problems.push(String(e))); page.on('console', m => m.type() === 'error' && !/status of 422/.test(m.text()) && problems.push(m.text())); };

async function build(page, name, licence, yes) {
  await page.goto(`${srv.url}/#/datasets`);
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Where the positions come from').fill('typed in by the test');
  await page.getByLabel('Licence or terms').fill(licence);
  await page.getByLabel('May these positions be given to anyone who asks?').selectOption(yes ? 'yes' : 'no');
  await page.getByRole('button', { name: 'Create dataset' }).click();
  await page.getByRole('heading', { name }).waitFor();
}
async function addAndFreeze(page, lines) {
  await page.getByLabel('One FEN per line').fill(lines.join('\n'));
  await page.getByRole('button', { name: 'Add to dataset' }).click();
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); watch(page);
  await page.goto(`${srv.url}/#/settings`);
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();

  // a creation form that does not let the owner skip the licence question
  await page.goto(`${srv.url}/#/datasets`);
  await page.getByLabel('Name', { exact: true }).fill('No answer');
  await page.getByLabel('Where the positions come from').fill('x');
  await page.getByLabel('Licence or terms').fill('CC0-1.0');
  await page.getByRole('button', { name: 'Create dataset' }).click();
  assert.equal(await page.getByRole('heading', { name: 'No answer' }).count(), 0, 'created without answering the redistribution question');
  step('a dataset cannot be created without answering whether it may be handed out');

  await build(page, 'Opening set', 'CC0-1.0', true);
  await addAndFreeze(page, [LINES[0], 'not a position', LINES[1]]);
  await page.getByText(/Position 2/).waitFor();
  step('an illegal line stops the import and names the line');
  await addAndFreeze(page, LINES);
  await page.getByText('3 added, 1 already in this dataset').waitFor();
  await page.getByLabel('One FEN per line').fill(LINES.join('\n'));
  await page.getByRole('button', { name: 'Add to dataset' }).click();
  await page.getByText('0 added, 4 already in this dataset').waitFor();
  step('three positions added from four lines; importing them again adds nothing');

  await page.getByRole('button', { name: 'Freeze this dataset' }).click();
  await page.getByText('Frozen. The checksum below').waitFor();
  // The message appears before the dataset is reloaded; the form goes away with the reload. Wait for it (fails on timeout).
  await page.getByLabel('One FEN per line').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  assert.equal(await page.getByLabel('One FEN per line').count(), 0, 'the add form is still offered after freezing');
  const shown = (await page.locator('dd.mono').innerText()).trim();
  assert.match(shown, /^[0-9a-f]{64}$/);
  step('frozen: the form is gone and a 64-digit checksum is shown');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download (NDJSON)' }).click()]);
  const file = readFileSync(await download.path(), 'utf8');
  assert.equal(createHash('sha256').update(file).digest('hex'), shown);
  assert.equal(file.trim().split('\n').length, 3);
  assert(download.suggestedFilename().endsWith('.ndjson'));
  await page.getByText('Downloaded and checked against the checksum.').waitFor();
  step('the downloaded file hashes to the checksum on the page');
  await page.screenshot({ path: 'tests/shots/28-dataset.png', fullPage: true });

  await build(page, 'Private set', 'Licensed, not for release', false);
  await addAndFreeze(page, [LINES[0], LINES[3]]);
  await page.getByText('2 added').waitFor();
  await page.getByRole('button', { name: 'Freeze this dataset' }).click();
  await page.getByText('Frozen. The checksum below').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Download (NDJSON)' }).count(), 0);
  step('a dataset that may not be handed out offers no download');

  // a visitor
  const visitor = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); watch(visitor);
  await visitor.goto(`${srv.url}/#/datasets`);
  await visitor.getByRole('link', { name: 'Opening set' }).waitFor();
  assert.equal(await visitor.getByRole('button', { name: 'Create dataset' }).count(), 0);
  await visitor.getByRole('link', { name: 'Private set' }).click();
  await visitor.getByText('has not allowed these positions to be shown').waitFor();
  assert(!(await visitor.content()).includes('pppppppp'), 'a private dataset showed a position to a visitor');
  assert.equal(await visitor.getByLabel('One FEN per line').count(), 0);
  await visitor.goto(`${srv.url}/#/datasets`);
  await visitor.getByRole('link', { name: 'Opening set' }).click();
  await visitor.getByRole('table', { name: 'Positions' }).waitFor();
  assert.equal(await visitor.getByRole('row').count(), 4); // header and three positions
  assert.equal(await visitor.getByRole('button', { name: 'Freeze this dataset' }).count(), 0);
  step('a visitor sees the public dataset, not the private one, and has no controls');

  // a phone
  const phone = await (await browser.newContext({ viewport: { width: 375, height: 800 } })).newPage(); watch(phone);
  await phone.goto(`${srv.url}/#/datasets`); await phone.getByRole('heading', { name: 'Datasets' }).waitFor();
  await phone.getByRole('link', { name: 'Opening set' }).click();
  await phone.getByRole('table', { name: 'Positions' }).waitFor();
  assert((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 375, 'sideways scroll on a phone');
  step('readable on a phone without sideways scrolling');
  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('datasets end-to-end: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); srv.stop(); remove(dir); }
