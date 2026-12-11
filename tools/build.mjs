// Builds the two playable packages from web/ and src/:
//   dist/web        – the website (static files; any static host works)
//   dist/extension  – a Manifest V3 browser extension (Chrome, Edge, Firefox,
//                     Safari) whose toolbar button opens the game in a tab.
// The extension requests no permissions and runs on no websites: it only
// hosts this project's own game. Usage: node tools/build.mjs
import { mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const WEB = ['index.html', 'style.css', 'app.js', 'engine.js', 'worker.js', 'aiworker.js'];

function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from)) {
    const a = join(from, f), b = join(to, f);
    if (statSync(a).isDirectory()) copyTree(a, b);
    else if (f.endsWith('.js')) writeFileSync(b, readFileSync(a));
  }
}

function buildSite(out, { offline }) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const f of WEB) {
    let s = readFileSync(join(root, 'web', f), 'utf8');
    if (f.endsWith('.js')) s = s.replaceAll("'../src/", "'./src/");
    // the extension stays fully offline: no font requests
    if (offline && f === 'index.html') s = s.replace(/<link rel="preconnect"[^>]*>\n/, '').replace(/<link href="https:\/\/fonts[^>]*>\n/, '');
    writeFileSync(join(out, f), s);
  }
  copyTree(join(root, 'src', 'sim'), join(out, 'src', 'sim'));
  copyTree(join(root, 'src', 'bots'), join(out, 'src', 'bots'));
}

// --- tiny PNG writer for the toolbar icons -----------------------------------
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) raw.set(pixel((x + 0.5) / size, (y + 0.5) / size), y * (size * 4 + 1) + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// graphite tile, orange tank seen from above, barrel to the upper right
function iconPixel(u, v) {
  const inTile = Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)) < 0.47;
  if (!inTile) return [0, 0, 0, 0];
  const a = -Math.PI / 4, cx = u - 0.5, cy = v - 0.5;
  const x = cx * Math.cos(a) + cy * Math.sin(a), y = -cx * Math.sin(a) + cy * Math.cos(a);
  if (x > 0 && x < 0.42 && Math.abs(y) < 0.06) return [35, 38, 44, 255];       // barrel
  if (Math.hypot(x, y) < 0.12) return [35, 38, 44, 255];                       // turret
  if (Math.abs(x) < 0.27 && Math.abs(y) < 0.22) return [255, 106, 43, 255];    // hull
  return [31, 34, 41, 255];
}

function buildExtension(out) {
  buildSite(out, { offline: true });
  mkdirSync(join(out, 'icons'), { recursive: true });
  const icons = {};
  for (const s of [16, 32, 48, 128]) { writeFileSync(join(out, 'icons', `icon-${s}.png`), png(s, iconPixel)); icons[s] = `icons/icon-${s}.png`; }
  const manifest = {
    manifest_version: 3,
    name: 'Ricochet Tanks',
    short_name: 'Ricochet',
    version: pkg.version.replace(/[^0-9.]/g, '') || '1.0.0',
    description: 'A ricochet tank maze duel against a planning AI. Plays offline in its own tab; runs on no websites.',
    icons,
    action: { default_title: 'Play Ricochet Tanks', default_icon: icons },
    background: { service_worker: 'background.js', scripts: ['background.js'] },
    permissions: [],
    browser_specific_settings: { gecko: { id: 'ricochet-tanks@example.org', strict_min_version: '121.0' } },
  };
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(out, 'background.js'), `// Toolbar button: open the game in a new tab (needs no permissions).
const api = globalThis.browser ?? globalThis.chrome;
api.action.onClicked.addListener(() => api.tabs.create({ url: api.runtime.getURL('index.html') }));
`);
}

buildSite(join(root, 'dist', 'web'), { offline: false });
buildExtension(join(root, 'dist', 'extension'));
console.log('built dist/web and dist/extension');
