// Draws the site's icon files and the picture shown when a link to the site is shared, from assets/site/icon.svg and the site's
// own artwork. Run it after changing either: node scripts/site-images.mjs. Needs a build first (public/) and Playwright's Chromium.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const icon = readFileSync('assets/site/icon.svg', 'utf8');
const data = (file, type) => `data:${type};base64,${readFileSync(file).toString('base64')}`;
const browser = await chromium.launch();
const page = await browser.newPage();
async function draw(width, height, body, file) {
  await page.setViewportSize({ width, height });
  await page.setContent(`<style>*{margin:0;box-sizing:border-box}body{width:${width}px;height:${height}px;overflow:hidden}svg{display:block;width:100%;height:100%}</style>${body}`);
  await page.waitForLoadState('networkidle');
  writeFileSync(file, await page.screenshot({ omitBackground: true }));
  console.log(file);
}
for (const size of [180, 192, 512]) await draw(size, size, size === 180 ? icon.replace('rx="15"', 'rx="0"') : icon, `assets/site/icon-${size}.png`);

const piece = p => data(`assets/pieces/cburnett/${p}.svg`, 'image/svg+xml');
const rows = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R'.split('/');
const squares = rows.flatMap((r, y) => [...r].flatMap(c => (/\d/.test(c) ? Array(Number(c)).fill('') : [c])).map((c, x) => `<i class="${(x + y) % 2 ? 'd' : 'l'}">${c ? `<img src="${piece((c === c.toUpperCase() ? 'w' : 'b') + c.toUpperCase())}">` : ''}</i>`)).join('');
await draw(1200, 630, `<style>body{background:#121519;color:#eceff3;font-family:Inter,"Helvetica Neue",Arial,sans-serif;display:grid;grid-template-columns:1fr 500px;gap:60px;align-items:center;padding:0 65px}
  .mark{width:76px;height:76px;margin-bottom:34px}h1{font-size:62px;line-height:1.08;letter-spacing:-.025em}p{margin-top:24px;font-size:27px;line-height:1.4;color:#9aa3b0}
  .b{display:grid;grid-template-columns:repeat(8,1fr);width:500px;height:500px;border-radius:12px;overflow:hidden}.b i{display:grid;place-items:center}.l{background:#e3c79f}.d{background:#7a4e2d}.b img{width:56px;height:56px}</style>
  <div><div class="mark">${icon}</div><h1>Play chess and review your games</h1><p>Ten kinds of chess, against the computer or people. No account needed.</p></div><div class="b">${squares}</div>`, 'assets/site/share.png');
await browser.close();
