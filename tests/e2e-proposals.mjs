// Improving an engine, end to end, in Chromium and with the real desktop worker. An administrator sets the main line; a visitor
// with no account makes a reward key and submits a fork commit; an administrator adds a reviewer, who trusts the fork; the desktop
// worker (dist/reference-worker.mjs --community-patches) fetches both commits, builds them in its sandbox, checks their bench and
// plays the strict two-stage test; the change passes; its author links a pull request; a stand-in for GitHub's API reports it
// merged; the main line moves to the merge commit; the author spends the points in the shop and the board changes everywhere.
//
// The engine is the toy UCI engine of tests/toy-engine.ts, not Stockfish: it plays scripted positions, well or badly. Its
// "GitHub" repositories are one local git repository that git's insteadOf maps the addresses to. Needs Linux with bubblewrap,
// git, make and a C++ compiler; without them this test says so and stops with failure rather than pretending to pass.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectSandbox, findOnPath } from '../src/cli/confine.ts';
import { forcedGames } from './forced-games.ts';
import { search, toyRepo } from './toy-engine.ts';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

const found = detectSandbox();
if (!found.sandbox || !findOnPath('git') || !findOnPath('make') || !(findOnPath('g++') || findOnPath('c++'))) {
  console.error(`Proposals browser test: cannot run here (${found.unavailable || 'git, make or a C++ compiler is missing'}).`);
  process.exit(1);
}

mkdirSync('tests/shots', { recursive: true });
const OFFICIAL = 'https://github.com/official-stockfish/Stockfish', ADA = 'https://github.com/Ada/Stockfish';
const forced = forcedGames(20);
const root = mkdtempSync(join(tmpdir(), 'ucrn-e2e-patch-'));
const repo = toyRepo(join(root, 'repo'), forced);
const gitconfig = join(root, 'gitconfig');
writeFileSync(gitconfig, `[url "file://${join(root, 'repo')}"]\n\tinsteadOf = ${OFFICIAL}\n\tinsteadOf = ${ADA}\n[protocol "file"]\n\tallow = always\n`);
const good = repo.commit(d => writeFileSync(join(d, 'src', 'search.cpp'), search(true, 1001)), 'Tune futility margin\n\nBench: 1001');

// What GitHub's API would say about pull requests and commits.
const github = new Map();
const gh = createServer((req, res) => { const b = github.get(req.url); res.writeHead(b ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(b ?? { message: 'Not Found' })); }).listen(8978, '127.0.0.1');

const dir = newState(); migrate(dir);
const policy = { movetimeMs: 50, games: 40, elo0: 0, elo1: 100, alpha: 0.05, confirmFactor: 2, maxWorkerShare: 0.5, randomPlies: 0, positions: forced.map(f => f.fen) };
const srv = await start(dir, 8985, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100', PROPOSALS_PER_MINUTE: '100',
  PATCH_POLICY: JSON.stringify(policy), GITHUB_API: 'http://127.0.0.1:8978', UPSTREAM_CHECK_MS: '1' }, ['--test-scheduled']);
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const watch = p => { p.on('pageerror', e => problems.push(String(e))); p.on('console', m => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && problems.push(m.text())); return p; };
let cookie = '';
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${srv.url}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { origin: srv.url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body ? { 'content-type': 'application/json' } : {}) } });
  cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  const data = await res.json();
  assert(res.ok, `${path}: ${JSON.stringify(data)}`);
  return data;
}
/** Runs the desktop worker until no job is left; returns its output. */
function worker(key) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, '--community-patches', '--drain', '--slots', '2',
      '--reward-key', key, '--patch-cache', join(root, 'cache'), '--credit-name', 'carol'], { env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } });
    let out = '';
    child.stdout.on('data', d => (out += d)); child.stderr.on('data', d => (out += d));
    child.on('exit', code => code === 0 ? resolve(out) : reject(new Error(`worker exited ${code}:\n${out}`)));
  });
}
const status = async () => (await api('/proposals')).items[0];
const scheduled = () => fetch(`${srv.url}/cdn-cgi/local/explorer/api/local/scheduled?worker=ucrn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"cron":"* * * * *"}' });

try {
  await api('/admin/session', { secret: SECRET });
  const pkg = (await api('/release/engines')).items[0];
  await api('/engines', pkg.engine);

  // The administrator sets the main line on the page.
  const admin = watch(await browser.newPage({ viewport: { width: 1280, height: 1000 } }));
  await admin.goto(`${srv.url}/#/settings`);
  await admin.getByLabel('Administrator secret').fill(SECRET);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  await admin.getByText('You are signed in').waitFor();
  await admin.goto(`${srv.url}/#/contribute`);
  const adminRegion = admin.getByRole('region', { name: 'Improve an engine' });
  await adminRegion.getByText('Set a main line (administrator)').click();
  await adminRegion.locator('details select').selectOption({ label: 'Stockfish' });
  await adminRegion.getByLabel('Commit id').last().fill(repo.base);
  await adminRegion.getByLabel('Bench').last().fill('1000');
  await adminRegion.getByRole('button', { name: 'Set main line' }).click();
  await adminRegion.getByRole('link', { name: `github.com/official-stockfish/Stockfish at ${repo.base.slice(0, 10)}` }).waitFor();
  assert.equal(await adminRegion.getByRole('link', { name: 'Download source (zip)' }).getAttribute('href'), `${OFFICIAL}/archive/${repo.base}.zip`);
  assert.equal(await adminRegion.getByRole('link', { name: 'Fork on github.com' }).getAttribute('href'), `${OFFICIAL}/fork`);
  step('an administrator sets the main line; the page links the fork and a download of that exact commit');

  // A visitor makes a reward key, then submits the change.
  const visitor = watch(await browser.newPage({ viewport: { width: 1280, height: 1000 } }));
  await visitor.goto(`${srv.url}/#/rewards`);
  await visitor.getByRole('button', { name: 'Create a reward key' }).click();
  await visitor.getByRole('heading', { name: '0 points' }).waitFor();
  const key = await visitor.evaluate(() => JSON.parse(localStorage.getItem('ucrn-reward-key')));
  assert.match(key, /^ucrn_rk_[A-Za-z0-9_-]{43}$/);
  step('a visitor with no account creates a reward key in the browser');

  await visitor.goto(`${srv.url}/#/contribute`);
  const region = visitor.getByRole('region', { name: 'Improve an engine' });
  await region.getByText('at 50 ms a move, up to 40 games').waitFor();
  await region.getByLabel('What the change does').fill('Tune futility margin');
  await region.getByLabel('Your fork').fill(ADA);
  await region.getByLabel('Commit id').fill(good);
  await region.getByLabel('Bench').fill('1001');
  await region.getByLabel('Your name (optional, public)').fill('Ada');
  await region.getByText('Points for this change go to').waitFor();
  await region.getByRole('button', { name: 'Submit for testing' }).click();
  await region.getByText('It waits for a reviewer').waitFor();
  await region.getByText('waiting for a reviewer', { exact: true }).waitFor();
  assert.equal(await region.getByRole('button', { name: /Trust/ }).count(), 0, 'visitors get no review controls');
  await visitor.screenshot({ path: 'tests/shots/26-proposal-submitted.png', fullPage: true });
  step('the visitor submits the fork commit with its bench; it waits for a reviewer');

  // The administrator adds a reviewer; the reviewer signs in and trusts the fork.
  await admin.goto(`${srv.url}/#/settings`);
  await admin.getByText('Reviewers (administrator)').click();
  await admin.getByLabel('New reviewer’s name').fill('Rita');
  await admin.getByRole('button', { name: 'Add reviewer' }).click();
  const token = (await admin.locator('.notice.good .key').textContent()).trim();
  assert.match(token, /^ucrn_rv_/);
  const rev = watch(await browser.newPage({ viewport: { width: 1280, height: 1000 } }));
  await rev.goto(`${srv.url}/#/settings`);
  await rev.getByLabel('Reviewer token').fill(token);
  await rev.getByRole('button', { name: 'Use reviewer token' }).click();
  await rev.getByText('Signed in as reviewer Rita').waitFor();
  await rev.goto(`${srv.url}/#/contribute`);
  await rev.getByRole('button', { name: 'Trust ada and test' }).click();
  await rev.getByRole('region', { name: 'Improve an engine' }).getByText('testing', { exact: true }).waitFor();
  step('an administrator adds a reviewer, who signs in with the token and trusts the fork; the test starts');

  // The desktop worker builds both commits in its sandbox and plays both stages.
  let out = '';
  for (let i = 0; i < 10 && !['passed', 'failed'].includes((await status()).status); i++) out += await worker(key);
  const p = await status();
  assert.equal(p.status, 'passed', `${JSON.stringify(p)}\n${out}`);
  assert.match(out, /Community patches: on/);
  assert.match(out, /patch bld_[a-f0-9]+: /, 'built from source');
  assert(p.confirmationId, 'a confirmation ran');
  step(`the desktop worker built both commits in its sandbox, checked the bench, and the change passed both stages`);

  // The author sends it upstream.
  await visitor.reload();
  await region.getByText('passed: send it upstream').waitFor();
  assert.equal(await region.getByRole('link', { name: 'Open a pull request upstream' }).getAttribute('href'), `${OFFICIAL}/compare/master...ada:${good}`);
  github.set('/repos/official-stockfish/Stockfish/pulls/6001', { state: 'open', merged: false, head: { repo: { owner: { login: 'Ada' } } } });
  await region.getByLabel('Pull request address for Tune futility margin').fill(`${OFFICIAL}/pull/6001`);
  await region.getByRole('button', { name: 'Link pull request' }).click();
  await region.getByText('sent upstream', { exact: true }).waitFor();
  await region.getByRole('link', { name: 'Pull request #6001' }).waitFor();
  step('the author opens a pull request upstream and links it');

  const merge = 'f'.repeat(40);
  github.set('/repos/official-stockfish/Stockfish/pulls/6001', { state: 'closed', merged: true, merge_commit_sha: merge, head: { repo: { owner: { login: 'Ada' } } } });
  github.set(`/repos/official-stockfish/Stockfish/commits/${merge}`, { commit: { message: 'Tune futility margin\n\nBench: 1001' } });
  assert.equal((await scheduled()).status, 200);
  for (let i = 0; i < 20 && (await status()).status !== 'accepted'; i++) await new Promise(r => setTimeout(r, 250));
  await visitor.reload();
  await region.getByText('merged upstream', { exact: true }).waitFor();
  await region.getByRole('link', { name: `github.com/official-stockfish/Stockfish at ${merge.slice(0, 10)}` }).waitFor();
  await region.getByText('after “Tune futility margin” by Ada was merged upstream').waitFor();
  await region.getByText('Upstream contributor').first().waitFor();
  await visitor.screenshot({ path: 'tests/shots/27-proposal-accepted.png', fullPage: true });
  step('upstream merges it: the change is marked merged, its author gets the badge, and the main line moves to the merge commit');

  // The author spends the points.
  await visitor.goto(`${srv.url}/#/rewards`);
  const pts = visitor.getByRole('region', { name: 'Your points' });
  const text = await pts.textContent();
  const balance = Number(/([\d,]+) points/.exec(text)[1].replaceAll(',', ''));
  await visitor.getByRole('link', { name: 'Earn points', exact: true }).click();
  const sums = await visitor.getByText(/from changes/).textContent();
  const fromResults = Number(/(\d+) from results/.exec(sums)[1]);
  await visitor.getByRole('navigation', { name: 'Rewards' }).getByRole('link', { name: 'Shop', exact: true }).click();
  assert.equal(balance, 17500 + fromResults, text);
  assert(fromResults > 0 && fromResults <= 300, text);
  // 17,500 points earned in all is Gold rank: 15% off (400 -> 340, 75 -> 64).
  await pts.getByText(/Gold rank/).waitFor();
  const shop = visitor.getByRole('region', { name: 'Shop' });
  const kind = name => shop.getByRole('group', { name: 'Kinds of item' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await kind('Boards');
  // The Upstream contributor badge unlocks the Grandmaster's hall board; the Patch author badge, the Ruby finish.
  await shop.getByRole('article', { name: 'Grandmaster’s hall board' }).getByRole('button', { name: 'Use' }).waitFor();
  await kind('Piece finishes');
  await shop.getByRole('article', { name: 'Ruby finish' }).getByRole('button', { name: 'Wear on both sides' }).waitFor();
  await kind('Boards');
  const midnight = shop.getByRole('article', { name: 'Midnight board' });
  await midnight.getByRole('button', { name: /^Buy for 340/ }).click();
  await midnight.getByRole('button', { name: 'Use' }).click();
  await midnight.getByRole('button', { name: 'In use' }).waitFor();
  await kind('Board mods');
  const coords = shop.getByRole('article', { name: 'Coordinates' });
  await coords.getByRole('button', { name: /Buy for/ }).click();
  await coords.getByRole('button', { name: 'Turn on' }).click();
  await pts.getByRole('heading', { name: `${(balance - 404).toLocaleString('en')} points` }).waitFor();
  // Piece finishes are their own purchase, filed by category: narrow to Metals, buy Bronze and wear it.
  await kind('Piece finishes');
  await shop.getByRole('group', { name: 'Piece finishes categories' }).getByRole('button', { name: /^Metals/ }).click();
  assert.equal(await shop.getByRole('article', { name: 'Ruby finish' }).count(), 0);
  const bronze = shop.getByRole('article', { name: 'Bronze finish' });
  await bronze.getByRole('button', { name: /^Buy for 383/ }).click();
  await bronze.getByRole('button', { name: 'Wear on both sides' }).click();
  await bronze.getByRole('button', { name: 'Take off both sides' }).waitFor();
  await pts.getByRole('heading', { name: `${(balance - 787).toLocaleString('en')} points` }).waitFor();
  // Trying on: a character board goes on the live board without being bought, and Reset takes it off again.
  await shop.getByRole('searchbox', { name: 'Search the shop' }).fill('kraken');
  await shop.getByRole('button', { name: /^Try .*Kraken.* board$/ }).click();
  const tryOn = shop.getByRole('complementary', { name: 'Try-on board' });
  await tryOn.getByRole('heading', { name: 'Trying on' }).waitFor();
  assert.match(await tryOn.locator('.board').getAttribute('class'), /look-char/);
  assert.equal(await tryOn.locator('.board').evaluate(el => getComputedStyle(el.children[27]).backgroundImage.includes('/figures/kraken-')), true, 'the figure is drawn on the squares');
  await visitor.screenshot({ path: 'tests/shots/28-rewards-shop.png', fullPage: true });
  await tryOn.getByRole('button', { name: 'Reset' }).click();
  await tryOn.getByRole('heading', { name: 'What you wear' }).waitFor();
  assert.doesNotMatch(await tryOn.locator('.board').getAttribute('class'), /look-char/);
  await pts.getByRole('heading', { name: `${(balance - 787).toLocaleString('en')} points` }).waitFor();
  await visitor.goto(`${srv.url}/#/experiments/${p.screeningId}`);
  const board = visitor.locator('.board').first();
  await board.waitFor();
  const cls = await board.getAttribute('class');
  for (const want of ['look-board-midnight', 'look-mod-coordinates', 'look-fw-bronze', 'look-fb-bronze']) assert(cls.split(' ').includes(want), cls);
  step(`the author earned ${balance} points (${fromResults} from results), reached Gold rank, has the looks their badges unlock, bought a board, a mod and a piece finish at 15% off, and boards across the site use them`);

  const phone = watch(await browser.newPage({ viewport: { width: 390, height: 844 } }));
  for (const path of ['contribute', 'rewards', 'rewards/earn', 'rewards/items']) {
    await phone.goto(`${srv.url}/#/${path}`);
    await phone.locator('h1').waitFor();
    await phone.waitForLoadState('networkidle');
    assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no sideways scrolling on a phone (${path})`);
  }
  step('readable on a phone without sideways scrolling');

  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('Proposals browser test: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); srv.stop(); gh.close(); remove(dir); rmSync(root, { recursive: true, force: true }); }
