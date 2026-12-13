// The disagreement lab with real engines. Stockfish at two strengths runs through the command-line worker;
// Stockfish against Leela runs in a browser when networks/maia-1500.pb is present.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

const POSITIONS = [
  'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
  'r2q1rk1/ppp2ppp/2n1bn2/3p4/3P4/2N1PN2/PP3PPP/R1BQ1RK1 w - - 0 9',
  '8/5pk1/6p1/3P4/2P5/6K1/8/8 w - - 0 1',
  'r1b2rk1/pp2qppp/2n1pn2/2bp4/3P1B2/2NBPN2/PP3PPP/R2QK2R w KQ - 2 9',
];
const haveNet = existsSync('networks/maia-1500.pb');
mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8880, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return { http: res.status, ...(await res.json()) };
}
const WEIGHTS = { move: 0.35, regret: 0.35, pv: 0.10, instability: 0.20 };
function checkItems(d) {
  const compared = d.items.filter(i => i.status === 'compared');
  for (const i of compared) {
    const c = i.result.components;
    const present = Object.keys(WEIGHTS).filter(k => c[k] !== null);
    for (const k of present) assert(c[k] >= 0 && c[k] <= 1, `${k}=${c[k]}`);
    const again = 100 * present.reduce((n, k) => n + WEIGHTS[k] * c[k], 0) / present.reduce((n, k) => n + WEIGHTS[k], 0);
    assert(Math.abs(again - i.result.score) <= 0.05, `score ${i.result.score} vs ${again}`);
    assert.equal(c.move === 1, i.sides[0].main.bestMove !== i.sides[1].main.bestMove);
  }
  return compared;
}

try {
  await api('/admin/session', { secret: SECRET });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.on('pageerror', e => problems.push(String(e)));
  page.on('console', m => m.type() === 'error' && problems.push(m.text()));
  await page.goto(`${srv.url}/#/settings`);
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();
  const approve = async name => {
    await page.goto(`${srv.url}/#/engines`);
    await page.getByRole('button', { name: `Add shipped ${name}` }).click();
    await page.getByRole('button', { name: 'Test and approve' }).click();
    await page.getByText(/^Self-test: /).waitFor({ timeout: 90_000 });
    return (await api('/builds')).items.find(b => name.startsWith(b.engine));
  };
  const sf = await approve('Stockfish 19 (Lite, single thread)');

  // 1. The form, then Stockfish at two strengths.
  await page.goto(`${srv.url}/#/experiments`);
  await page.getByRole('button', { name: 'New experiment' }).click();
  await page.getByLabel('Name').fill('Weak against strong Stockfish');
  await page.getByLabel('Compare two engines position by position').check();
  for (const [side, nodes] of [['A', '2000'], ['B', '200000']]) {
    await page.getByLabel(`Build for engine ${side}`).selectOption(sf.id);
    await page.getByLabel(`Limit per search for engine ${side}`).fill(nodes);
  }
  await page.getByLabel('Positions').fill(POSITIONS.join('\n'));
  await page.getByRole('button', { name: 'Save experiment' }).click();
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await page.getByRole('heading', { name: 'Where the engines disagree' }).waitFor();
  const id = page.url().split('/').pop();
  const w = await promisify(execFile)(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, '--drain'], { timeout: 240_000 });
  assert.match(w.stdout, /accepted/);
  assert.equal((await api(`/experiments/${id}`)).status, 'completed');
  const d = (await api(`/experiments/${id}/disagreements`));
  const compared = checkItems(d);
  assert.equal(compared.length, POSITIONS.length);
  const scores = compared.map(i => i.result.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'ranked by score');
  console.log('      scores:', scores.join(', '), '| different first moves:', compared.filter(i => i.result.components.move === 1).length);
  step('six positions searched by a weak and a strong Stockfish, ranked, and every score re-derived from its components');

  await page.reload();
  const table = page.getByRole('table', { name: 'Disagreements' });
  await table.waitFor();
  assert.equal(await table.getByRole('row').count(), POSITIONS.length + 1);
  const top = d.items[0];
  await page.getByRole('region', { name: 'Selected position' }).getByRole('heading', { name: new RegExp(`^Position ${top.position}`) }).waitFor();
  const rows = page.getByRole('table', { name: 'Score components' }).getByRole('row');
  const shown = (await rows.allTextContents()).slice(1).map(t => t);
  const points = (await page.getByRole('table', { name: 'Score components' }).locator('tbody tr td:last-child').allTextContents()).map(Number).filter(n => !Number.isNaN(n));
  assert(Math.abs(points.reduce((a, b) => a + b, 0) - top.result.score) <= 0.2, `points ${points} vs ${top.result.score}`);
  await page.screenshot({ path: 'tests/shots/26-lab.png', fullPage: true });
  step('the page lists the ranking and shows each component of the top score; the points add up to it');

  // 2. Stockfish against Leela, in a browser.
  if (haveNet) {
    const lc0 = await approve('Leela Chess Zero 0.29.0+zerofish');
    const made = await api('/experiments', { kind: 'analysis', name: 'Stockfish against Maia', compare: true, positions: POSITIONS.slice(0, 4),
      engines: [{ buildId: sf.id, limit: { type: 'nodes', value: 20000 } }, { buildId: lc0.id, limit: { type: 'nodes', value: 100 } }] });
    assert.equal(made.status, 'configured', JSON.stringify(made));
    await api(`/experiments/${made.id}/start`, undefined, 'POST');
    const volunteer = await (await browser.newContext()).newPage();
    volunteer.on('pageerror', e => problems.push(String(e)));
    await volunteer.goto(`${srv.url}/#/contribute`);
    await volunteer.getByRole('button', { name: 'Start contributing', exact: true }).click();
    for (const end = Date.now() + 420_000; (await api(`/experiments/${made.id}`)).status === 'running';) {
      assert(Date.now() < end, 'timed out');
      await volunteer.waitForTimeout(1500);
    }
    await volunteer.getByRole('button', { name: 'Stop', exact: true }).first().click();
    const x = await api(`/experiments/${made.id}/disagreements`);
    assert.equal(x.engines[1].humanModel, true);
    const ok = checkItems(x);
    console.log('      Stockfish vs Maia:', x.items.map(i => `${i.status} ${i.result?.score ?? '-'}`).join(', '), '| jobs', JSON.stringify(x.jobs));
    assert(ok.length >= 1);
    await page.goto(`${srv.url}/#/experiments/${made.id}`);
    await page.getByText('One engine here imitates human play').waitFor();
    await page.screenshot({ path: 'tests/shots/27-lab-maia.png', fullPage: true });
    step('Stockfish and Maia compared in a browser, with the human-model warning shown');
  } else console.log('  --  Stockfish against Maia skipped: networks/maia-1500.pb is not present');

  const phone = await (await browser.newContext({ viewport: { width: 375, height: 760 } })).newPage();
  await phone.goto(`${srv.url}/#/experiments/${id}`);
  await phone.getByRole('table', { name: 'Score components' }).waitFor();
  await phone.waitForTimeout(800);
  const overflow = await phone.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  const wide = await phone.evaluate(() => [...document.querySelectorAll('main *')].filter(e => e.scrollWidth > innerWidth + 1 || e.getBoundingClientRect().right > innerWidth + 1).slice(0, 8).map(e => `${e.tagName}.${e.className}:${e.scrollWidth}`));
  assert(overflow[0] <= overflow[1], `sideways scroll ${overflow}, wide: ${wide}`);
  step('readable on a phone without sideways scrolling');
  assert.deepEqual(problems, [], 'console or CSP errors');
  console.log('lab end-to-end: passed');
} finally { await browser.close(); srv.stop(); remove(dir); }
