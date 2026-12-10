// Adds a 3D piece set (a .glb file you downloaded, for example from Sketchfab as "glTF binary") to the Play page's 3D board.
// Run it on your own computer, then commit assets/models and deploy:
//
//   node scripts/add-model.mjs path/to/royal-chess.glb --id royal-chess --name "Royal Chess" --author "fire0clop" \
//     --license CC-BY-4.0 --license-url https://creativecommons.org/licenses/by/4.0/ \
//     --source https://sketchfab.com/3d-models/royal-chess-dbea7063d253428c900e43608cd46fd1 [--price 1500] [--turn 180]
//
// It reads only the file's JSON part (nothing in a model is executed) and checks:
//   - it is a glTF 2.0 binary, at most 40 MB (above 10 MB it warns: phones will be slow);
//   - everything is inside the file (no links to other files or addresses);
//   - it needs no decoder this site does not ship (Draco, meshopt, Basis textures): export without compression;
//   - the licence allows redistribution, including commercial use (no NonCommercial, no store licences).
// Then it guesses which object is which piece from the object names (King, Queen, Rook/Castle/Tower, Bishop, Knight/Horse, Pawn,
// with White/Light or Black/Dark). If it cannot tell, it lists the names: put them in assets/models/manifest.json under "pieces".
// Pass --list to only print the object names. A set with only one colour is fine: black is drawn as a darkened copy.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOWED_LICENSES = ['CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'CC-BY-3.0', 'MIT', 'Apache-2.0'];
const UNSUPPORTED = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_texture_basisu'];
const MAX = 40 * 1024 * 1024, WARN = 10 * 1024 * 1024;
const ROLES = [['K', /king|k(?:o|ö|oe)nig|roi|rey/i], ['Q', /queen|dame|reine|reina|lady/i], ['R', /rook|castle|tower|turm|tour|torre/i],
  ['B', /bishop|l[aä]ufer|fou|alfil/i], ['N', /knight|horse|springer|cavalier|caballo|pferd/i], ['P', /pawn|bauer|pion|pe[oó]n/i]];
const WHITE = /white|light|ivory|weiss|weiß|blanc|blanco|gold|\bw\b|[_.\-\s]w(?=$|[_.\-\s\d])|^w[_.\-\s]/i;
const BLACK = /black|dark|ebony|schwarz|noir|negro|silver|\bb\b|[_.\-\s]b(?=$|[_.\-\s\d])|^b[_.\-\s]/i;

/** Reads a .glb and returns its JSON part; throws with a plain reason if it is not a usable glTF 2.0 binary. */
export function readGlb(bytes) {
  if (bytes.length < 20 || bytes.toString('latin1', 0, 4) !== 'glTF') throw new Error('this is not a .glb file (export as "glTF binary").');
  if (bytes.readUInt32LE(4) !== 2) throw new Error(`glTF version ${bytes.readUInt32LE(4)} is not supported; version 2 is.`);
  if (bytes.readUInt32LE(8) !== bytes.length) throw new Error('the file is cut short or has extra bytes after its end.');
  const len = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== 0x4e4f534a || 20 + len > bytes.length) throw new Error('the file has no JSON chunk where glTF puts it.');
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + len));
  const outside = [...(json.buffers ?? []), ...(json.images ?? [])].filter(x => typeof x.uri === 'string' && !x.uri.startsWith('data:'));
  if (outside.length) throw new Error(`the model refers to ${outside.length} outside file(s) (${outside[0].uri}); export it as one .glb with everything inside.`);
  const needs = (json.extensionsRequired ?? []).filter(e => UNSUPPORTED.includes(e));
  if (needs.length) throw new Error(`the model needs ${needs.join(', ')}, which this site does not decode; export it without compression.`);
  return json;
}

/** Guesses which node draws which piece. Returns the mapping and the node names. */
export function guessPieces(json) {
  const names = (json.nodes ?? []).map(n => n.name).filter(n => typeof n === 'string' && n.length > 0);
  const pieces = {};
  for (const [role, re] of ROLES) {
    const all = names.filter(n => re.test(n));
    const white = all.find(n => WHITE.test(n) && !BLACK.test(n)), black = all.find(n => BLACK.test(n) && !WHITE.test(n));
    if (white) pieces[`w${role}`] = white;
    if (black) pieces[`b${role}`] = black;
    if (!white && !black && all.length) pieces[`w${role}`] = all[0]; // one colour only: black is drawn darkened
  }
  return { pieces, names };
}

function main() {
  const args = process.argv.slice(2), opts = {}, positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--list') opts.list = true;
    else if (args[i].startsWith('--')) opts[args[i].slice(2)] = args[++i];
    else positional.push(args[i]);
  }
  const file = positional[0];
  const fail = m => { console.error(`add-model: ${m}`); process.exit(1); };
  if (!file || !existsSync(file)) fail('give the path of a .glb file.');
  const bytes = readFileSync(file);
  if (bytes.length > MAX) fail(`the file is ${(bytes.length / 1e6).toFixed(1)} MB; the limit is 40 MB. Reduce it (for example with gltf-transform simplify) and try again.`);
  let json; try { json = readGlb(bytes); } catch (e) { fail(e.message); }
  const { pieces, names } = guessPieces(json);
  if (opts.list) { console.log(names.join('\n')); return; }
  const root = opts.root ?? '.';
  const id = opts.id; if (!/^[a-z0-9-]{2,40}$/.test(id ?? '')) fail('--id must be 2–40 lowercase letters, digits or dashes.');
  const text = (k, max = 80) => { const v = opts[k]; if (typeof v !== 'string' || !v || v.length > max || /[<>\n]/.test(v)) fail(`--${k} is required (plain text).`); return v; };
  if (!ALLOWED_LICENSES.includes(opts.license)) fail(`--license must be one of ${ALLOWED_LICENSES.join(', ')}. NonCommercial, NoDerivatives and store licences do not allow this site to serve the file.`);
  for (const k of ['license-url', 'source']) if (!/^https:\/\/\S+$/.test(opts[k] ?? '')) fail(`--${k} must be an https address.`);
  const price = Number(opts.price ?? 1500), turn = Number(opts.turn ?? 0);
  if (!Number.isInteger(price) || price < 0 || price > 100000) fail('--price must be a whole number from 0 to 100000.');
  if (!Number.isFinite(turn)) fail('--turn is in degrees.');
  if (!pieces.wK && !pieces.bK) fail(`no king found among the object names. Run with --list, then put the names in assets/models/manifest.json under "pieces".\nNames: ${names.slice(0, 60).join(', ')}`);
  const missing = ['K', 'Q', 'R', 'B', 'N', 'P'].filter(r => !pieces[`w${r}`] && !pieces[`b${r}`]);
  mkdirSync(join(root, 'assets/models'), { recursive: true });
  copyFileSync(file, join(root, 'assets/models', `${id}.glb`));
  const mp = join(root, 'assets/models/manifest.json');
  const manifest = (existsSync(mp) ? JSON.parse(readFileSync(mp, 'utf8')) : []).filter(m => m.id !== id);
  manifest.push({ id, name: text('name', 40), author: text('author'), license: opts.license, licenseUrl: opts['license-url'], source: opts.source, price,
    file: `${id}.glb`, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, pieces, ...(turn ? { turn } : {}) });
  manifest.sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(mp, JSON.stringify(manifest, null, 1) + '\n');
  console.log(JSON.stringify({ added: `mod-3dset-${id}`, pieces }, null, 1));
  if (bytes.length > WARN) console.warn(`Note: ${(bytes.length / 1e6).toFixed(1)} MB is heavy for phones; consider simplifying the model.`);
  if (missing.length) console.warn(`Note: no ${missing.map(r => ({ K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' })[r]).join(', ')} found by name; those are drawn as plain pieces. Edit "pieces" in assets/models/manifest.json (names: --list).`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
