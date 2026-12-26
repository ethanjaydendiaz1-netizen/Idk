// Bundles the interface, then embeds it into a single self-contained Worker: dist/worker.js
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { checkFolder, packFolder } from './scripts/upload-folder.mjs';

const common = { bundle: true, minify: true, format: 'esm', target: 'es2022', write: false, define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'eof' };
const [js] = (await build({ ...common, entryPoints: ['src/web/app.tsx'], jsx: 'automatic' })).outputFiles;
const [css] = (await build({ ...common, entryPoints: ['src/web/styles.css'], loader: { '.svg': 'dataurl' } })).outputFiles;
const DESCRIPTION = 'Play chess against the computer or other people in ten variants, solve puzzles, and review your games move by move. No account needed.';
// __ORIGIN__ is the address the page is served from: previews of a shared link need a full address for the picture.
const html = `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>UCRN: play chess and review your games</title>
<meta name="description" content="${DESCRIPTION}"><meta name="theme-color" content="#121519"><meta property="og:type" content="website"><meta property="og:site_name" content="UCRN"><meta property="og:title" content="Play chess and review your games"><meta property="og:description" content="${DESCRIPTION}"><meta property="og:url" content="__ORIGIN__/"><meta property="og:image" content="__ORIGIN__/site/share.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/site/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/site/icon-180.png"><link rel="manifest" href="/site/manifest.webmanifest"><link rel="stylesheet" href="/app.css"></head><body><div id="root"><noscript>This site needs JavaScript: the board, the engines and the reviews all run in your browser.</noscript></div><script type="module" src="/app.js"></script></body></html>`;

// Static assets: the pinned engine files, their licence and source link, and security headers.
const releaseJs = (await build({ entryPoints: ['src/shared/release.ts'], bundle: true, format: 'esm', write: false })).outputFiles[0].text;
const { RELEASE_PACKAGES } = await import(`data:text/javascript,${encodeURIComponent(releaseJs)}`);
rmSync('public', { recursive: true, force: true });
const available = [];
for (const p of RELEASE_PACKAGES) {
  const missing = p.files.filter(f => f.supplied && !existsSync(f.from));
  if (missing.length) { console.log(`Not included: ${p.engine.name} (${p.build.label}). To include it, add ${missing.map(f => f.from).join(', ')}; see README.`); continue; }
  available.push(p.id);
  mkdirSync(`public/engines/${p.id}`, { recursive: true });
  for (const f of p.files) {
    const bytes = readFileSync(f.from);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== f.sha256 || bytes.length !== f.sizeBytes) throw new Error(`${f.from} does not match the pinned hash in src/shared/release.ts`);
    writeFileSync(`public/engines/${p.id}/${f.path}`, bytes);
  }
  writeFileSync(`public/engines/${p.id}/SOURCE.txt`, `${p.engine.name} ${p.version} (${p.build.provenance}), licensed ${p.engine.license}; see the licence file in this folder.\nCorresponding source: ${p.source}\n`);
}
// Piece sets by other artists (src/shared/piece-sets.ts): copied unchanged, each file checked against its pinned hash.
const pieceHashes = JSON.parse(readFileSync('assets/pieces/hashes.json', 'utf8'));
for (const [set, files] of Object.entries(pieceHashes)) {
  mkdirSync(`public/pieces/${set}`, { recursive: true });
  for (const [name, sha256] of Object.entries(files)) {
    const bytes = readFileSync(`assets/pieces/${set}/${name}`);
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`assets/pieces/${set}/${name} does not match assets/pieces/hashes.json`);
    writeFileSync(`public/pieces/${set}/${name}`, bytes);
  }
}
for (const f of readdirSync('assets/pieces').filter(f => /^LICENSE/.test(f))) writeFileSync(`public/pieces/${f}`, readFileSync(`assets/pieces/${f}`));
// Engine logos (assets/brand/README.md), each checked against its pinned hash. A missing file is left out.
mkdirSync('public/brand', { recursive: true });
for (const l of JSON.parse(readFileSync('assets/brand/manifest.json', 'utf8'))) {
  if (!/^[a-z0-9-]+\.(png|svg)$/.test(l.file)) throw new Error(`assets/brand/manifest.json: bad file ${l.file}`);
  if (!existsSync(`assets/brand/${l.file}`)) continue;
  const bytes = readFileSync(`assets/brand/${l.file}`);
  if (createHash('sha256').update(bytes).digest('hex') !== l.sha256) throw new Error(`assets/brand/${l.file} does not match assets/brand/manifest.json`);
  writeFileSync(`public/brand/${l.file}`, bytes);
}
// Board textures from Poly Haven (src/shared/textures.ts), each checked against the SHA-256 recorded when it was fetched.
mkdirSync('public/textures', { recursive: true });
for (const t of JSON.parse(readFileSync('assets/textures/manifest.json', 'utf8'))) {
  if (!/^[a-z0-9_]+$/.test(t.id)) throw new Error(`assets/textures/manifest.json: bad id ${t.id}`);
  const bytes = readFileSync(`assets/textures/${t.id}.jpg`);
  if (createHash('sha256').update(bytes).digest('hex') !== t.sha256) throw new Error(`assets/textures/${t.id}.jpg does not match assets/textures/manifest.json`);
  writeFileSync(`public/textures/${t.id}.jpg`, bytes);
}

// Character boards (src/shared/characters.ts): each figure is checked against its pinned hash, then drawn twice, once for the
// light squares and once for the dark ones, with a lit and a shaded edge so it reads as cut into the material.
mkdirSync('public/figures/materials', { recursive: true });
const figures = JSON.parse(readFileSync('assets/figures/manifest.json', 'utf8')), HEX = /^#[0-9a-f]{6}$/;
for (const c of figures) {
  if (!/^[a-z0-9-]+$/.test(c.id) || !/^[a-z0-9-]+\.svg$/.test(c.art.file) || ![c.ink, c.glow, ...c.frame].every(x => HEX.test(x)) || !c.strength.every(x => x > 0 && x <= 1)) throw new Error(`assets/figures/manifest.json: bad entry ${c.id}`);
  const bytes = readFileSync(`assets/figures/${c.art.file}`);
  if (createHash('sha256').update(bytes).digest('hex') !== c.art.sha256) throw new Error(`assets/figures/${c.art.file} does not match assets/figures/manifest.json`);
  const shape = [...bytes.toString('utf8').matchAll(/<path (?:fill-rule="evenodd" )?d="([^"<>&]+)"\/>/g)].map(m => `<path d="${m[1]}"/>`).join('');
  if (!shape) throw new Error(`assets/figures/${c.art.file} has no outline`);
  const scale = (800 * c.size) / 512, at = (800 - 512 * scale) / 2;
  const layer = (dx, dy, fill, opacity) => `<g transform="translate(${at + dx} ${at + dy}) scale(${scale})" fill="${fill}" fill-opacity="${opacity}">${shape}</g>`;
  // The lit and shaded edges show only outside the figure, so inside it the colour is exactly the one chosen in the manifest.
  const draw = (fill, opacity, shade, light) => `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800"><!-- ${c.art.title} by ${c.art.author}, ${c.art.source}, CC BY 3.0; recoloured and engraved -->`
    + `<mask id="m"><rect width="800" height="800" fill="#fff"/>${layer(0, 0, '#000', 1)}</mask><g mask="url(#m)">${layer(-2.2, -2.2, '#000', shade)}${layer(2.2, 2.2, '#fff', light)}</g>${layer(0, 0, fill, opacity)}</svg>`;
  writeFileSync(`public/figures/${c.id}-light.svg`, draw(c.ink, c.strength[0], 0.42, 0.7));
  writeFileSync(`public/figures/${c.id}-dark.svg`, draw(c.glow, c.strength[1], 0.6, 0.34));
  for (const m of [c.light, c.dark]) writeFileSync(`public/figures/materials/${m}.svg`, readFileSync(`src/web/looks/${m}.svg`));
}
writeFileSync('public/figures/LICENSE.md', readFileSync('assets/figures/LICENSE.md'));

// Puzzles (src/shared/puzzles.ts), one file for each 100 rating points, each checked against the SHA-256 recorded when it was made.
mkdirSync('public/puzzles', { recursive: true });
for (const b of JSON.parse(readFileSync('assets/puzzles/manifest.json', 'utf8')).bands) {
  if (!/^\d+\.txt$/.test(b.file)) throw new Error(`assets/puzzles/manifest.json: bad file ${b.file}`);
  const bytes = readFileSync(`assets/puzzles/${b.file}`);
  if (createHash('sha256').update(bytes).digest('hex') !== b.sha256) throw new Error(`assets/puzzles/${b.file} does not match assets/puzzles/manifest.json`);
  writeFileSync(`public/puzzles/${b.file}`, bytes);
}

// The 3D board: three.js and the board, a separate file loaded only when someone turns the 3D board on.
await build({ ...common, write: true, entryPoints: ['src/web/play/board3d-entry.ts'], outfile: 'public/board3d.js' });
// The student engine's search thread, for game review, the evaluation bar and the coach.
await build({ ...common, write: true, entryPoints: ['src/web/student-worker.ts'], outfile: 'public/student.js' });
await build({ ...common, write: true, entryPoints: ['src/engine/wasi-uci-worker.ts'], outfile: 'public/wasi-uci.js' });
await build({ ...common, write: true, entryPoints: ['src/engine/wasi-thread-worker.ts'], outfile: 'public/wasi-thread.js' });
// 3D piece sets (src/shared/models3d.ts), each checked against the SHA-256 recorded by scripts/add-model.mjs.
mkdirSync('public/models', { recursive: true });
for (const m of JSON.parse(readFileSync('assets/models/manifest.json', 'utf8'))) {
  if (!/^[a-z0-9-]+\.glb$/.test(m.file)) throw new Error(`assets/models/manifest.json: bad file name ${m.file}`);
  const bytes = readFileSync(`assets/models/${m.file}`);
  if (createHash('sha256').update(bytes).digest('hex') !== m.sha256) throw new Error(`assets/models/${m.file} does not match assets/models/manifest.json`);
  writeFileSync(`public/models/${m.file}`, bytes);
}

const server = (outfile, upload) => build({
  entryPoints: ['src/api/worker.ts'], bundle: true, format: 'esm', target: 'es2022', outfile, legalComments: 'eof',
  banner: { js: '// UCRN (Universal Chess Research Network) - AGPL-3.0-or-later. Generated from src/ by build.mjs; edit the source, not this file.' },
  plugins: [{ name: 'assets', setup(b) {
    b.onResolve({ filter: /^virtual:/ }, ({ path }) => ({ path: path.slice(8), namespace: 'v' }));
    b.onLoad({ filter: /^upload$/, namespace: 'v' }, () => ({ loader: 'js', contents: `export const UPLOAD=${JSON.stringify(upload)};` }));
    b.onLoad({ filter: /^assets$/, namespace: 'v' }, () => ({ loader: 'js', contents:
      `export const APP_HTML=${JSON.stringify(html)};export const APP_CSS=${JSON.stringify(css.text)};export const APP_JS=${JSON.stringify(js.text)};export const AVAILABLE_PACKAGES=${JSON.stringify(available)};` }));
  } }],
});
await server('dist/worker.js', null);

// Command-line reference worker.
await build({
  entryPoints: ['src/cli/worker.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: 'dist/reference-worker.mjs', legalComments: 'eof',
  banner: { js: '#!/usr/bin/env node\n// UCRN reference worker - AGPL-3.0-or-later. Generated from src/ by build.mjs.' },
});

// Training and research tools (Node): the student engine and the training/benchmark command line.
await build({
  entryPoints: ['src/mini/uci-main.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: 'dist/ucrn-mini.mjs', legalComments: 'eof',
  banner: { js: '#!/usr/bin/env node\n// ucrn-mini student engine - AGPL-3.0-or-later. Generated from src/ by build.mjs.' },
});
if (existsSync('src/cli/train.ts')) await build({
  entryPoints: ['src/cli/train.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: 'dist/ucrn-train.mjs', legalComments: 'eof',
  banner: { js: '#!/usr/bin/env node\n// UCRN training and research tools - AGPL-3.0-or-later. Generated from src/ by build.mjs.' },
});

// Icons, the picture for shared links, and what a phone needs to add the site to its home screen.
mkdirSync('public/site', { recursive: true });
for (const f of ['icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'share.png']) writeFileSync(`public/site/${f}`, readFileSync(`assets/site/${f}`));
writeFileSync('public/site/manifest.webmanifest', JSON.stringify({ name: 'UCRN', short_name: 'UCRN', description: DESCRIPTION, start_url: '/', scope: '/', display: 'standalone', background_color: '#121519', theme_color: '#121519',
  icons: [192, 512].map(n => ({ src: `/site/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png' })) }));
writeFileSync('public/robots.txt', 'User-agent: *\nDisallow: /api/\n');

const headersJs = (await build({ entryPoints: ['src/api/http.ts'], bundle: true, format: 'esm', write: false })).outputFiles[0].text;
const { SECURITY_HEADERS } = await import(`data:text/javascript,${encodeURIComponent(headersJs)}`);
writeFileSync('public/_headers', `/*\n${Object.entries(SECURITY_HEADERS).map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n  cache-control: no-cache\n`);

// The folder for Cloudflare's drag-and-drop uploader.
if (process.argv.includes('--upload')) {
  const out = 'dist/ucrn-upload';
  await server(`${out}/_worker.js`, packFolder(out, JSON.parse(readFileSync('package.json', 'utf8')).version));
  console.log(`${out}: ${checkFolder(out)} files, ready to upload`);
}
