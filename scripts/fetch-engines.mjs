#!/usr/bin/env node
// Downloads the engines pinned in engines/catalog.json into a folder, and keeps a file only if its SHA-256 is the pinned one.
// It never runs anything it downloads. Usage:
//   node scripts/fetch-engines.mjs [--dir native] [--only id,id] [--list] [--force] [--catalog FILE]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { dir: { type: 'string', default: 'native' }, catalog: { type: 'string' }, only: { type: 'string' }, list: { type: 'boolean' }, force: { type: 'boolean' }, help: { type: 'boolean' } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(values.catalog ? resolve(values.catalog) : join(root, 'engines/catalog.json'), 'utf8'));
const want = values.only ? new Set(values.only.split(',').map(s => s.trim())) : null;
for (const id of want ?? []) if (!catalog.engines.some(e => e.id === id)) { console.error(`No engine "${id}" in the catalogue.`); process.exit(1); }
const chosen = catalog.engines.filter(e => !want || want.has(e.id));

if (values.help) { console.log('node scripts/fetch-engines.mjs [--dir native] [--only id,id] [--list] [--force]'); process.exit(0); }
if (values.list) {
  for (const e of catalog.engines) console.log(`${e.id.padEnd(24)} ${e.engine} ${e.version} (${e.label}), ${e.license}, ${(e.binary.sizeBytes / 1e6).toFixed(0)} MB, sha256 ${e.binary.sha256.slice(0, 16)}…`);
  process.exit(0);
}

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const dir = resolve(values.dir);
mkdirSync(dir, { recursive: true });

/** Streams a download to a file, refusing more bytes than the catalogue says to expect. */
async function download(url, to, expectedBytes) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
  let seen = 0;
  const limit = expectedBytes + 1024;
  const guard = new TransformStream({ transform(chunk, controller) { seen += chunk.length; if (seen > limit) throw new Error('the download is larger than the catalogue says'); controller.enqueue(chunk); } });
  await pipeline(Readable.fromWeb(res.body.pipeThrough(guard)), createWriteStream(to));
  return seen;
}

let failed = 0;
for (const e of chosen) {
  const target = join(dir, e.savedAs);
  const say = text => console.log(`${e.id.padEnd(24)} ${text}`);
  if (existsSync(target)) {
    if (sha256(target) === e.binary.sha256) { say(`already here and correct (${target})`); continue; }
    if (!values.force) { say(`${target} exists but is not the pinned file, so I left it alone. Use --force to replace it.`); failed++; continue; }
  }
  const work = mkdtempSync(join(tmpdir(), 'ucrn-fetch-'));
  try {
    const arc = e.download.archive;
    const fetched = join(work, arc ? 'archive' : 'engine');
    say(`downloading ${(((arc ? e.download.archiveSizeBytes : e.binary.sizeBytes)) / 1e6).toFixed(0)} MB…`);
    await download(e.download.url, fetched, arc ? e.download.archiveSizeBytes : e.binary.sizeBytes);
    let binary = fetched;
    if (arc) {
      if (sha256(fetched) !== e.download.archiveSha256) throw new Error('the archive is not the pinned one (its SHA-256 differs)');
      const flag = arc === 'tar.gz' ? '-xzf' : '-xf';
      const r = spawnSync('tar', [flag, fetched, '-C', work, e.download.member], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`could not unpack the archive: ${r.stderr || r.error?.message}`);
      binary = join(work, e.download.member);
      if (!lstatSync(binary).isFile()) throw new Error('the unpacked entry is not a plain file');
    }
    if (lstatSync(binary).size !== e.binary.sizeBytes || sha256(binary) !== e.binary.sha256) throw new Error('the program is not the pinned one (its SHA-256 or size differs)');
    chmodSync(binary, 0o755);
    renameSync(binary, target);
    say(`ok, SHA-256 ${e.binary.sha256.slice(0, 16)}… saved as ${target}`);
  } catch (error) {
    failed++;
    say(`FAILED: ${error.message}`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}
if (failed) { console.error(`${failed} of ${chosen.length} failed. Nothing that failed the check was kept.`); process.exit(1); }
console.log('All requested engines are present and match their pinned hashes.');
