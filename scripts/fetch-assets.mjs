// Fetches extra cosmetics from two free, keyless APIs and vendors them into assets/, for the site owner to run on their own computer.
// Nothing here runs on the website: the site serves only files that are committed to the repository and hash-checked at build time
// (build.mjs), so visitors never load anything from a third party and the page's CSP stays 'self'.
//
//   node scripts/fetch-assets.mjs polyhaven-board <texture id> [--name "Board name"] [--price 1000]
//       A board from a Poly Haven texture (CC0). Downloads the 1k diffuse JPEG, checks its size and the MD5 that the API lists,
//       records its SHA-256, authors and source in assets/textures/manifest.json. Browse textures at https://polyhaven.com/textures.
//
//   node scripts/fetch-assets.mjs jsdelivr-pieces <npm:package@version | gh:user/repo@version> <folder> --set <id> --name <name>
//       --author <who> --license <SPDX id> --license-url <url> [--price 200] [--license-file <path in package>]
//       A piece set from an npm package or GitHub release, through jsDelivr. The folder must hold wK.svg … bP.svg. Each file is
//       checked against the SHA-256 that jsDelivr's data API lists, and refused if it contains scripts, event handlers or links
//       to other documents. Only licences that allow redistribution are accepted.
//
// Options for tests: --root <dir> writes there instead of this repository; --polyhaven-api, --jsdelivr-api, --jsdelivr-cdn point
// at stand-ins; --allow-download-host adds a download host besides dl.polyhaven.org.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const USER_AGENT = 'UCRN-asset-fetch/1.0'; // Poly Haven asks API users for a unique User-Agent
const ALLOWED_LICENSES = new Set(['CC0-1.0', 'MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'CC-BY-4.0', 'CC-BY-SA-4.0',
  'GPL-2.0-or-later', 'GPL-3.0-or-later', 'AGPL-3.0-or-later', 'OFL-1.1']);
const PIECES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];
const MAX_TEXTURE = 4 * 1024 * 1024, MAX_SVG = 256 * 1024;

const [command, ...rest] = process.argv.slice(2);
const positional = [], opts = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) opts[rest[i].slice(2)] = rest[i + 1], i++;
  else positional.push(rest[i]);
}
const root = opts.root ?? '.';
const fail = msg => { console.error(`fetch-assets: ${msg}`); process.exit(1); };

async function get(url, kind = 'json') {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, redirect: 'error' });
  if (!res.ok) fail(`${url} answered ${res.status}.`);
  return kind === 'json' ? res.json() : Buffer.from(await res.arrayBuffer());
}
const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 1) + '\n');
const sha256 = b => createHash('sha256').update(b).digest('hex');
const price = v => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 100_000) fail('--price must be a whole number from 0 to 100000.'); return n; };
const text = (v, what, max = 80) => { if (!v || typeof v !== 'string' || v.length > max || /[<>\n]/.test(v)) fail(`${what} is required (plain text, at most ${max} characters).`); return v; };

// ---------------------------------------------------------------- Poly Haven

async function polyhavenBoard() {
  const id = positional[0];
  if (!/^[a-z0-9_]{2,64}$/.test(id ?? '')) fail('give a Poly Haven texture id, like concrete_floor_01 (lowercase letters, digits and _).');
  const api = opts['polyhaven-api'] ?? 'https://api.polyhaven.com';
  const hosts = new Set(['dl.polyhaven.org', ...(opts['allow-download-host'] ? [opts['allow-download-host']] : [])]);
  const assets = await get(`${api}/assets?t=textures`);
  const a = assets[id];
  if (!a) fail(`Poly Haven lists no texture called ${id}.`);
  if (a.type !== 1) fail(`${id} is not a texture (type ${a.type}).`);
  const files = await get(`${api}/files/${id}`);
  // Texture files are listed per map (Diffuse, nor_gl, Rough, …), then resolution, then format.
  const key = Object.keys(files).find(k => /^(diffuse|diff|albedo|col|color)$/i.test(k));
  if (!key) fail(`the file list for ${id} has no diffuse map (maps: ${Object.keys(files).join(', ')}).`);
  const f = files[key]?.['1k']?.jpg;
  if (!f?.url || typeof f.size !== 'number' || !/^[a-f0-9]{32}$/.test(f.md5 ?? '')) fail(`the file list for ${id} has no 1k JPEG of its diffuse map.`);
  const url = new URL(f.url);
  if (url.protocol !== 'https:' && url.host !== opts['allow-download-host']) fail(`refusing a non-HTTPS download: ${f.url}`);
  if (!hosts.has(url.host)) fail(`refusing to download from ${url.host}; Poly Haven files come from dl.polyhaven.org.`);
  if (f.size > MAX_TEXTURE) fail(`the 1k diffuse map is ${f.size} bytes, over the ${MAX_TEXTURE}-byte limit.`);
  const bytes = await get(f.url, 'bytes');
  if (bytes.length !== f.size) fail(`downloaded ${bytes.length} bytes, but the API listed ${f.size}.`);
  if (createHash('md5').update(bytes).digest('hex') !== f.md5) fail('the download does not match the MD5 the API listed.');
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) fail('the download is not a JPEG image.');
  const dir = join(root, 'assets/textures');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jpg`), bytes);
  const manifest = readJson(join(dir, 'manifest.json'), []).filter(t => t.id !== id);
  const authors = Object.keys(a.authors ?? {}).filter(n => typeof n === 'string' && n.length <= 80 && !/[<>\n]/.test(n)).slice(0, 6);
  manifest.push({ id, name: text(opts.name ?? a.name, 'name', 60), authors, license: 'CC0-1.0', source: `https://polyhaven.com/a/${id}`,
    price: price(opts.price ?? 1000), sha256: sha256(bytes), bytes: bytes.length });
  manifest.sort((x, y) => x.id.localeCompare(y.id));
  writeJson(join(dir, 'manifest.json'), manifest);
  console.log(JSON.stringify({ added: `board-tex-${id}`, file: `assets/textures/${id}.jpg`, bytes: bytes.length, authors }));
}

// ---------------------------------------------------------------- jsDelivr

/** Refuses SVG that could run code or pull in other documents. Pieces are drawn shapes; they need none of that. */
export function unsafeSvg(svg) {
  if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(svg)) return 'it is not an SVG document';
  if (/<script|<foreignObject|<iframe|<embed|<object/i.test(svg)) return 'it contains a script or embedded document';
  if (/\son[a-z]+\s*=/i.test(svg)) return 'it contains an event handler';
  if (/<!ENTITY/i.test(svg)) return 'it declares entities';
  if (/(href|src)\s*=\s*["']\s*(?!#|data:image\/(png|jpeg|gif|webp);base64,)/i.test(svg)) return 'it links to another document';
  if (/url\(\s*["']?\s*(?!#)/i.test(svg)) return 'it references an outside resource in a style';
  return null;
}

async function jsdelivrPieces() {
  const [spec, folder] = positional;
  const m = /^(npm|gh):((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([0-9A-Za-z.+-]+)$/.exec(spec ?? '');
  if (!m) fail('give npm:package@version or gh:user/repo@version, with an exact version.');
  const [, kind, name, version] = m;
  if (kind === 'gh' && !name.includes('/')) fail('a GitHub source is user/repo.');
  if (!folder || folder.includes('..') || !/^[A-Za-z0-9_./-]+$/.test(folder)) fail('give the folder inside the package that holds wK.svg … bP.svg.');
  const set = opts.set;
  if (!/^[a-z0-9-]{2,32}$/.test(set ?? '')) fail('--set must be 2–32 lowercase letters, digits or dashes.');
  const license = opts.license;
  if (!ALLOWED_LICENSES.has(license)) fail(`--license must be one of ${[...ALLOWED_LICENSES].join(', ')}; sets that forbid commercial use or have no licence are not accepted.`);
  const licenseUrl = opts['license-url'];
  if (!/^https:\/\/\S+$/.test(licenseUrl ?? '')) fail('--license-url must be an https address.');
  const meta = { name: text(opts.name, '--name', 40), author: text(opts.author, '--author') };
  const api = opts['jsdelivr-api'] ?? 'https://data.jsdelivr.com', cdn = opts['jsdelivr-cdn'] ?? 'https://cdn.jsdelivr.net';
  const listing = await get(`${api}/v1/packages/${kind}/${name}@${version}?structure=flat`);
  if (listing.version !== version) fail(`jsDelivr answered for version ${listing.version}, not ${version}.`);
  const byPath = new Map((listing.files ?? []).map(f => [f.name, f]));
  const base = '/' + folder.replace(/^\/+|\/+$/g, '');
  const pieceSets = readJson(join(root, 'assets/pieces/hashes.json'), {});
  if (pieceSets[set] && !opts.replace) fail(`a set called ${set} is already installed; pass --replace yes to overwrite it.`);
  const got = {};
  for (const p of PIECES) {
    const entry = byPath.get(`${base}/${p}.svg`);
    if (!entry) fail(`${base}/${p}.svg is not in ${kind}:${name}@${version}.`);
    if (entry.size > MAX_SVG) fail(`${entry.name} is ${entry.size} bytes, over the ${MAX_SVG}-byte limit.`);
    const bytes = await get(`${cdn}/${kind}/${name}@${version}${entry.name}`, 'bytes');
    if (createHash('sha256').update(bytes).digest('base64') !== entry.hash) fail(`${entry.name} does not match the SHA-256 jsDelivr lists.`);
    const why = unsafeSvg(bytes.toString('utf8'));
    if (why) fail(`${entry.name} was refused: ${why}.`);
    got[`${p}.svg`] = bytes;
  }
  let licenseFile = null;
  if (opts['license-file']) {
    const entry = byPath.get('/' + opts['license-file'].replace(/^\/+/, ''));
    if (!entry || entry.size > 200_000) fail(`${opts['license-file']} is not in the package, or is too large.`);
    const bytes = await get(`${cdn}/${kind}/${name}@${version}${entry.name}`, 'bytes');
    if (createHash('sha256').update(bytes).digest('base64') !== entry.hash) fail(`${entry.name} does not match the SHA-256 jsDelivr lists.`);
    licenseFile = `LICENSE-${set}.txt`;
    writeFileSync(join(root, 'assets/pieces', licenseFile), bytes);
  }
  const dir = join(root, 'assets/pieces', set);
  mkdirSync(dir, { recursive: true });
  pieceSets[set] = {};
  for (const [file, bytes] of Object.entries(got)) { writeFileSync(join(dir, file), bytes); pieceSets[set][file] = sha256(bytes); }
  writeJson(join(root, 'assets/pieces/hashes.json'), pieceSets);
  const extra = readJson(join(root, 'assets/pieces/extra-sets.json'), []).filter(s => s.id !== set);
  extra.push({ id: set, ...meta, license, licenseUrl, price: price(opts.price ?? 200), description: `${meta.name}, from ${kind}:${name}@${version} via jsDelivr.`,
    source: `${cdn}/${kind}/${name}@${version}${base}/`, ...(licenseFile ? { licenseFile } : {}) });
  extra.sort((x, y) => x.id.localeCompare(y.id));
  writeJson(join(root, 'assets/pieces/extra-sets.json'), extra);
  console.log(JSON.stringify({ added: `pieces-set-${set}`, files: Object.keys(got).length, license, licenseFile }));
}

const main = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (!main) { /* imported (tests): run nothing */ }
else if (command === 'polyhaven-board') await polyhavenBoard();
else if (command === 'jsdelivr-pieces') await jsdelivrPieces();
else fail(`unknown command ${command}. Use polyhaven-board or jsdelivr-pieces.`);
