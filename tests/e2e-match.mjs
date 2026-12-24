// A whole match through the interface in Chromium: planned by the administrator, played by an opted-in tab.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { Chess } from 'chessops/chess';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8840, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);

let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  const data = await res.json();
  assert(res.ok, `${path}: ${JSON.stringify(data)}`);
  return data;
}
async function open(viewport) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  await context.addInitScript(() => {
    const Real = window.Worker; window.__engines = { started: 0, ended: 0 };
    window.Worker = class extends Real { constructor(...a) { super(...a); window.__engines.started++; } terminate() { window.__engines.ended++; super.terminate(); } };
  });
  const page = await context.newPage();
  page.on('pageerror', e => problems.push(String(e)));
  page.on('console', m => m.type() === 'error' && problems.push(m.text()));
  return page;
}

try {
  await api('/admin/session', { secret: SECRET });
  const pkg = (await api('/release/engines')).items[0];
  const engineId = (await api('/engines', pkg.engine)).id;
  const { buildId } = await api(`/engines/${engineId}/versions`, { version: pkg.version, build: { ...pkg.build, environment: 'browser_wasm', status: 'registered',
    files: pkg.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 })) } });
  // A stand-in approval report; the real self-test is exercised by e2e.mjs.
  await api(`/builds/${buildId}/approve`, { idName: 'Stockfish 19 Lite WASM', uciOptions: ['MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: true, limits: ['nodes'], repeatable: 'exact' } });

  const admin = await open({ width: 1280, height: 900 });
  await admin.goto(`${srv.url}/#/settings`);
  await admin.getByLabel('Administrator secret').fill(SECRET);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  await admin.getByText('You are signed in').waitFor();
  await admin.goto(`${srv.url}/#/experiments`);
  await admin.getByRole('button', { name: 'New experiment' }).click();
  await admin.getByLabel('Name').fill('Ten times the nodes');
  await admin.getByLabel('Type').selectOption('match');
  for (const [side, nodes] of [['A', '2000'], ['B', '20000']]) {
    await admin.getByLabel(`Build for engine ${side}`).selectOption(buildId);
    await admin.getByLabel(`Limit per move for engine ${side}`).fill(nodes);
  }
  await admin.getByLabel('Number of games').fill('4');
  await admin.getByLabel('Random seed').fill('5');
  await admin.screenshot({ path: 'tests/shots/19-match-form.png', fullPage: true });
  await admin.getByRole('button', { name: 'Save experiment' }).click();
  await admin.getByRole('button', { name: 'Start experiment' }).click();
  await admin.getByText('No games yet.').waitFor();
  const id = admin.url().split('/').pop();
  step('a match is planned and started through the form');

  const volunteer = await open({ width: 1280, height: 800 });
  await volunteer.goto(`${srv.url}/#/contribute`);
  await volunteer.getByRole('button', { name: 'Start contributing', exact: true }).click();
  await volunteer.getByText(/Game in progress, \d+ half-moves/).waitFor({ timeout: 60_000 });
  await volunteer.screenshot({ path: 'tests/shots/20-playing.png', fullPage: true });
  for (const end = Date.now() + 240_000; (await api(`/experiments/${id}`)).status !== 'completed';) {
    assert(Date.now() < end, JSON.stringify((await api(`/experiments/${id}/games`)).jobs));
    await volunteer.waitForTimeout(1000);
  }
  await volunteer.getByRole('button', { name: 'Stop', exact: true }).first().click();
  await volunteer.getByRole('heading', { name: 'Not contributing' }).waitFor();
  const engines = await volunteer.evaluate(() => window.__engines);
  assert(engines.started >= 2 && engines.ended === engines.started, `engines: ${JSON.stringify(engines)}`);
  step('an opted-in browser plays all four games with two engine copies, and Stop ends both');

  const data = await api(`/experiments/${id}/games`);
  await admin.reload();
  const score = admin.getByRole('table', { name: 'Match score' });
  await score.waitFor();
  const cells = await score.getByRole('row', { name: /All games/ }).getByRole('cell').allTextContents();
  const t = data.stats.all;
  assert.deepEqual(cells.slice(1), [t.games, t.wins, t.draws, t.losses].map(String).concat(`${(t.score * 100).toFixed(1)}%`));
  await admin.getByText('Needs at least 10 different complete pairs').waitFor();
  await admin.getByText('No Elo figure below 20').waitFor();
  const table = admin.getByRole('table', { name: 'Games' });
  assert.equal(await table.getByRole('row').count(), 5);
  step('the page shows the server’s score and withholds an interval and Elo from two pairs');

  await table.getByRole('button', { name: 'Game 2', exact: true }).click();
  const view = admin.getByRole('region', { name: 'Selected game' });
  const second = data.items.find(g => g.gameNo === 1);
  await view.getByRole('heading', { name: `Game 2: ${second.opening}, ${second.result}` }).waitFor();
  assert.equal(await view.locator('.movelist button').count(), second.plies);
  const board = () => view.locator('.board').innerHTML();
  const before = await board();
  await view.getByRole('button', { name: 'Next' }).click();
  assert.notEqual(await board(), before);
  await view.getByRole('button', { name: 'End' }).click();
  assert(await view.getByRole('button', { name: 'Next' }).isDisabled());
  await admin.screenshot({ path: 'tests/shots/21-match.png', fullPage: true });
  step('a game can be stepped through');

  const [download] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: 'Download PGN' }).click()]);
  const text = readFileSync(await download.path(), 'utf8');
  const parsed = parsePgn(text);
  assert.equal(parsed.length, 4);
  parsed.forEach((game, i) => {
    const row = data.items[i];
    const pos = startingPosition(game.headers).unwrap();
    assert(pos instanceof Chess);
    let n = 0;
    for (const node of game.moves.mainline()) { const move = parseSan(pos, node.san); assert(move, `bad SAN ${node.san}`); pos.play(move); n++; }
    assert.equal(n, row.plies);
    assert.equal(game.headers.get('Result'), row.result);
    if (row.termination === 'checkmate') assert(pos.isCheckmate());
  });
  step('the downloaded PGN reads back as the same four games');

  await admin.goto(`${srv.url}/#/`);
  await admin.getByText('Match games stored').waitFor();
  const phone = await open({ width: 375, height: 760 });
  await phone.goto(`${srv.url}/#/experiments/${id}`);
  await phone.getByRole('table', { name: 'Match score' }).waitFor();
  assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'sideways scroll');
  assert.equal(await phone.getByRole('button', { name: 'Start experiment' }).count(), 0);
  await phone.screenshot({ path: 'tests/shots/22-mobile-match.png', fullPage: true });
  step('a visitor on a phone can read the match without sideways scrolling');

  assert.deepEqual(problems, [], 'console or CSP errors');
  console.log('match end-to-end: passed');
} finally { await browser.close(); srv.stop(); remove(dir); }
