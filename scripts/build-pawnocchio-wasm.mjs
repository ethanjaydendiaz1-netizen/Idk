#!/usr/bin/env node
// Builds the browser version of pawnocchio 2.0.1 from the project's own source, the way the shipped files were made:
// Zig 0.16.0 (checked against its published hash), tag v2.0.1 at a pinned commit, its network submodule at a pinned commit,
// engines/pawnocchio-wasm/wasm.patch, then a WebAssembly build. The result must have the pinned SHA-256; it is then gzipped
// and split into parts small enough for Cloudflare's 25 MiB static-file limit, in engines/pawnocchio-wasm/out/.
// Needs git, tar and network access to ziglang.org and github.com. Usage: node scripts/build-pawnocchio-wasm.mjs [--work DIR]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, platform, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { work: { type: 'string' } } });
const work = resolve(values.work ?? join(tmpdir(), 'ucrn-pawnocchio-wasm'));
const here = join(root, 'engines/pawnocchio-wasm');

const ZIG = {
  'linux-x64': ['zig-x86_64-linux-0.16.0', '70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00'],
  'linux-arm64': ['zig-aarch64-linux-0.16.0', 'ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17'],
  'darwin-x64': ['zig-x86_64-macos-0.16.0', '0387557ed1877bc6a2e1802c8391953baddba76081876301c522f52977b52ba7'],
  'darwin-arm64': ['zig-aarch64-macos-0.16.0', 'b23d70deaa879b5c2d486ed3316f7eaa53e84acf6fc9cc747de152450d401489'],
};
const SOURCE = { repo: 'https://github.com/JonathanHallstrom/pawnocchio', tag: 'v2.0.1', commit: '2903efa6652d1b00d0bdd2fb5983ba35165e9282', nets: 'bbaf11347430bfedbf27461a1c3c2b360aa5e930' };
const NETWORK_SHA256 = '8b1d78b2908d330ace30ab69c3679a44db8176e0d6bf4116b60da8c383a4bc17';
const WASM_SHA256 = '1ab1f3dfdfdc36a1e4ebc18521fef33dd43e47fa4e4a374aefe4a1ea5b98d609';
const CPU = 'generic+simd128+bulk_memory+sign_ext+nontrapping_fptoint';
const PART_BYTES = 24 * 1024 * 1024;

const sha256 = b => createHash('sha256').update(b).digest('hex');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
const fail = msg => { console.error(msg); process.exit(1); };

mkdirSync(work, { recursive: true });
const zig = ZIG[`${platform()}-${arch()}`] ?? fail(`No pinned Zig download for ${platform()}-${arch()}.`);
const zigDir = join(work, zig[0]);
if (!existsSync(join(zigDir, 'zig'))) {
  const tarball = join(work, `${zig[0]}.tar.xz`);
  console.log(`Downloading ${zig[0]}…`);
  const res = await fetch(`https://ziglang.org/download/0.16.0/${zig[0]}.tar.xz`);
  if (!res.ok) fail(`ziglang.org answered ${res.status}.`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha256(bytes) !== zig[1]) fail('The Zig download does not match its published SHA-256. Nothing was run.');
  writeFileSync(tarball, bytes);
  run('tar', ['-xJf', tarball], work);
}

const src = join(work, 'pawnocchio');
if (!existsSync(src)) {
  console.log(`Cloning ${SOURCE.repo} ${SOURCE.tag}…`);
  run('git', ['clone', '--quiet', '--depth', '1', '--branch', SOURCE.tag, SOURCE.repo, src], work);
  run('git', ['submodule', 'update', '--init', '--depth', '1'], src);
  run('git', ['apply', join(here, 'wasm.patch')], src);
}
if (run('git', ['rev-parse', 'HEAD'], src) !== SOURCE.commit) fail(`${SOURCE.tag} is not at the pinned commit ${SOURCE.commit}.`);
if (run('git', ['rev-parse', 'HEAD'], join(src, 'pawnocchio-nets')) !== SOURCE.nets) fail('The network submodule is not at the pinned commit.');
if (sha256(readFileSync(join(src, 'pawnocchio-nets/networks/pp_new2.nnue'))) !== NETWORK_SHA256) fail('The network file does not match its pinned SHA-256.');

console.log('Building (a minute or two)…');
const prefix = join(work, 'install');
execFileSync(join(zigDir, 'zig'), ['build', '--release=fast', '-Dtarget=wasm32-wasi', `-Dcpu=${CPU}`, '-Duse_tbs=false', '-Dversion_string=2.0.1', '--prefix', prefix],
  { cwd: src, stdio: 'inherit', env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: join(work, 'zig-cache') } });
const wasm = readFileSync(join(prefix, 'bin/pawnocchio.wasm'));
if (sha256(wasm) !== WASM_SHA256) fail(`The build is ${sha256(wasm)}, not the pinned ${WASM_SHA256}. Not written.`);

const gz = gzipSync(wasm, { level: 9 });
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
for (let i = 0, n = 1; i < gz.length; i += PART_BYTES, n++) {
  const part = gz.subarray(i, i + PART_BYTES);
  writeFileSync(join(out, `pawnocchio-2.0.1.wasm.gz.${n}`), part);
  console.log(`pawnocchio-2.0.1.wasm.gz.${n}  ${part.length} bytes  sha256 ${sha256(part)}`);
}
console.log(`Done: the parts are in ${out}. Their hashes must equal the ones in src/shared/release.ts.`);
