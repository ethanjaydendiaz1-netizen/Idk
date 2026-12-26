// The site as one folder that Cloudflare's dashboard accepts by drag and drop (docs/CLOUDFLARE_UPLOAD.md): nothing to build, no
// configuration file, few files. Small files are joined into packs that the server hands out one by one (src/api/upload.ts).
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

export const MAX_FILES = 20, MAX_BYTES = 25 * 1024 * 1024;
/** Engine files at least this large stay files of their own, so that Cloudflare serves them without running the server. */
const WHOLE = 512 * 1024;
const TYPES = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.patch': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary',
};
const PACKS = { engines: 'engines', pieces: 'pieces', puzzles: 'puzzles', figures: 'looks', textures: 'looks', models: 'looks' };

/** The statements of a migration file. A trigger's own semicolons do not end it, nor do those in text or comments. */
export function splitSql(sql) {
  const out = [];
  let now = '';
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; now += '\n'; continue; }
    if (c === "'" || c === '"') { const end = sql.indexOf(c, i + 1); if (end < 0) throw new Error('Text without an end in a migration.'); now += sql.slice(i, end + 1); i = end; continue; }
    if (c === ';' && (!/^\s*CREATE\s+TRIGGER\b/i.test(now) || /\bEND\s*$/i.test(now))) { if (now.trim()) out.push(now.trim()); now = ''; continue; }
    now += c;
  }
  if (now.trim()) throw new Error(`A migration ends in the middle of a statement: ${now.trim().slice(0, 60)}`);
  return out;
}

/** Writes everything but the server into `out`; returns what the server has to know. */
export function packFolder(out, release) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'packs'), { recursive: true });
  const files = {}, packs = new Map();
  for (const path of readdirSync('public', { recursive: true }).map(p => p.replaceAll('\\', '/')).sort()) {
    if (path === '_headers' || !statSync(`public/${path}`).isFile()) continue;
    const bytes = readFileSync(`public/${path}`);
    if (path.startsWith('engines/') && bytes.length >= WHOLE) {
      mkdirSync(join(out, dirname(path)), { recursive: true });
      copyFileSync(`public/${path}`, join(out, path));
      files[`/${path}`] = null;
      continue;
    }
    const type = TYPES[extname(path)], name = PACKS[path.split('/')[0]] ?? 'site';
    if (!type) throw new Error(`public/${path}: scripts/upload-folder.mjs does not know this kind of file.`);
    const pack = packs.get(name) ?? packs.set(name, { size: 0, parts: [] }).get(name);
    files[`/${path}`] = [name, pack.size, bytes.length, type, createHash('sha256').update(bytes).digest('hex').slice(0, 20)];
    pack.parts.push(bytes); pack.size += bytes.length;
  }
  for (const [name, p] of packs) writeFileSync(join(out, 'packs', `${name}.bin`), Buffer.concat(p.parts));
  copyFileSync('public/_headers', join(out, '_headers'));
  writeFileSync(join(out, '_routes.json'), `${JSON.stringify({ version: 1, include: ['/*'], exclude: Object.keys(files).filter(f => !files[f]) }, null, 1)}\n`);
  return { release, files, migrations: readdirSync('migrations').filter(f => /^\d{4}_\w+\.sql$/.test(f)).sort().map(f => [basename(f), splitSql(readFileSync(`migrations/${f}`, 'utf8'))]) };
}

/** Refuses a folder that Cloudflare's uploader would. */
export function checkFolder(out) {
  const all = readdirSync(out, { recursive: true }).filter(f => statSync(join(out, f)).isFile());
  const large = all.filter(f => statSync(join(out, f)).size > MAX_BYTES), odd = all.filter(f => /(^|[\\/])(wrangler\.|package(-lock)?\.json$|functions[\\/]|\.)/.test(f));
  if (large.length) throw new Error(`Over 25 MiB: ${large.join(', ')}`);
  if (odd.length) throw new Error(`Cloudflare's uploader does not take ${odd.join(', ')}`);
  if (all.length > MAX_FILES) throw new Error(`${all.length} files; at most ${MAX_FILES} are meant to be uploaded.`);
  return all.length;
}
