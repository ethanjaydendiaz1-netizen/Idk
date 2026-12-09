// The research library in a real browser: add resources and versions, what a visitor can and cannot get, withdrawing.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { migrate, newState, remove, SECRET, SECRETS, start } from './server.mjs';

mkdirSync('tests/shots', { recursive: true });
const dir = newState(); migrate(dir);
const srv = await start(dir, 8905, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '100' });
const browser = await chromium.launch();
const problems = [];
const step = name => console.log(`  ok  ${name}`);
const watch = page => { page.on('pageerror', e => problems.push(String(e))); page.on('console', m => m.type() === 'error' && !/status of (4\d\d)/.test(m.text()) && problems.push(m.text())); };
const HASH = 'b'.repeat(64);

async function addVersion(page, v) {
  await page.getByLabel('Version', { exact: true }).fill(v.version);
  await page.getByLabel('Licence', { exact: true }).fill(v.license);
  await page.getByLabel(/^Source/).fill(v.source);
  await page.getByLabel('Format', { exact: true }).fill('pb');
  await page.getByLabel('SHA-256').fill(HASH);
  await page.getByLabel('May this be given to anyone who asks?').selectOption(v.open ? 'yes' : 'no');
  if (v.open) await page.getByLabel('Link (https)').fill(v.link);
  await page.getByRole('button', { name: 'Add version' }).click();
  await page.getByRole('region', { name: `Version ${v.version}` }).waitFor();
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); watch(page);
  await page.goto(`${srv.url}/#/settings`);
  await page.getByLabel('Administrator secret').fill(SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('You are signed in').waitFor();

  await page.goto(`${srv.url}/#/library`);
  await page.getByLabel('Name', { exact: true }).fill('Example network');
  await page.getByLabel('Creator').fill('Example Lab');
  await page.getByLabel('Tags').fill('human-like, nets');
  await page.getByLabel('Description').fill('A network for the test.');
  await page.getByRole('button', { name: 'Add resource' }).click();
  await page.getByRole('heading', { name: 'Example network' }).waitFor();
  step('a resource is added');

  await addVersion(page, { version: '1.0', license: 'CC0-1.0', source: 'example.org release page', open: true, link: 'https://example.org/net.pb' });
  await addVersion(page, { version: '2.0-restricted', license: 'Research only, no redistribution', source: 'Apply to Example Lab at lab.example.edu', open: false });
  step('one version that may be given out, one that may not');

  // an insecure link is refused by the form itself and by the server
  await page.getByLabel('Version', { exact: true }).fill('3.0');
  await page.getByLabel('Licence', { exact: true }).fill('MIT'); await page.getByLabel(/^Source/).fill('x'); await page.getByLabel('Format', { exact: true }).fill('pb');
  await page.getByLabel('May this be given to anyone who asks?').selectOption('yes');
  await page.getByLabel('Link (https)').fill('http://example.org/insecure.pb');
  await page.getByRole('button', { name: 'Add version' }).click();
  await page.getByRole('alert').getByText(/https/).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Version 3.0' }).count(), 0);
  step('a link that is not https is refused');
  await page.screenshot({ path: 'tests/shots/29-library.png', fullPage: true });

  const resourceId = page.url().split('/').pop();
  const record = await (await fetch(`${srv.url}/api/resources/${resourceId}`)).json();
  const open = record.versions.find(v => v.version === '1.0'), shut = record.versions.find(v => v.version === '2.0-restricted');

  const visitor = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); watch(visitor);
  await visitor.goto(`${srv.url}/#/library`);
  await visitor.getByRole('link', { name: 'Example network' }).click();
  assert.equal(await visitor.getByRole('button', { name: 'Add version' }).count(), 0);
  assert.equal(await visitor.getByRole('button', { name: /Withdraw/ }).count(), 0);
  const first = visitor.getByRole('region', { name: 'Version 1.0' });
  const href = await first.getByRole('link', { name: 'Go to the file' }).getAttribute('href');
  assert.equal(href, `/api/resources/${resourceId}/versions/${open.id}/download`);
  const hop = await visitor.request.get(`${srv.url}${href}`, { maxRedirects: 0 });
  assert.equal(hop.status(), 302); assert.equal(hop.headers().location, 'https://example.org/net.pb');
  const second = visitor.getByRole('region', { name: 'Version 2.0-restricted' });
  assert.equal(await second.getByRole('link').count(), 0, 'a restricted version offers a link');
  await second.getByText('Not offered here').waitFor();
  assert((await visitor.content()).includes('Apply to Example Lab at lab.example.edu'));
  const refused = await visitor.request.get(`${srv.url}/api/resources/${resourceId}/versions/${shut.id}/download`, { maxRedirects: 0 });
  assert.equal(refused.status(), 403);
  step('a visitor can follow the open link, sees only a description of the restricted one, and the server refuses it');

  await visitor.goto(`${srv.url}/#/library`);
  await visitor.getByLabel('Search').fill('nothing like this');
  await visitor.getByText('Nothing matches.').waitFor();
  await visitor.getByLabel('Search').fill('example');
  await visitor.getByRole('link', { name: 'Example network' }).waitFor();
  await visitor.getByLabel('Search').fill(''); await visitor.getByLabel('Tag').fill('human-like');
  await visitor.getByRole('link', { name: 'Example network' }).waitFor();
  step('search and tag filters work');

  page.on('dialog', d => d.accept());
  await page.getByRole('region', { name: 'Version 1.0' }).getByRole('button', { name: 'Withdraw this version' }).click();
  await page.getByRole('region', { name: 'Version 1.0' }).getByText('Withdrawn: not offered.').waitFor();
  const gone = await visitor.request.get(`${srv.url}${href}`, { maxRedirects: 0 });
  assert.equal(gone.status(), 410);
  assert.equal(await page.getByRole('region', { name: 'Version 1.0' }).getByRole('link').count(), 0);
  step('a withdrawn version offers nothing and the server answers gone');

  const phone = await (await browser.newContext({ viewport: { width: 375, height: 800 } })).newPage(); watch(phone);
  await phone.goto(`${srv.url}/#/library/${resourceId}`);
  await phone.getByRole('region', { name: 'Version 2.0-restricted' }).waitFor();
  assert((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 375, 'sideways scroll on a phone');
  await phone.goto(`${srv.url}/#/library`); await phone.getByRole('table', { name: 'Resources' }).waitFor();
  assert((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 375, 'sideways scroll on a phone (list)');
  step('readable on a phone without sideways scrolling');
  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('library end-to-end: passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); srv.stop(); remove(dir); }
