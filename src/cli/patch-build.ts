// Builds a community patch from source on this computer, the way fishtest workers do, with checks so a bad patch can do little:
//
//  1. Fetch exactly the two commits (the patch and the main line it claims to change) with git. Git checks every object's hash,
//     so the code is the commit id's code.
//  2. Refuse it unless every difference from the main line is an ordinary C++ file (.cpp or .h) under src/: no build files, scripts
//     or symlinks can change, so the build runs the main line's own Makefile.
//  3. Fetch the neural network files the source names, from the engine's official network store, and check each one's hash
//     against its name (Stockfish names a network by the start of its SHA-256).
//  4. Build and run `bench` inside the sandbox (confine.ts detectSandbox: no network, none of your files). The node count must
//     equal the one the author declared, as fishtest requires.
//
// Only then does the worker play games with it, in the same sandbox. A failure says why, and the worker reports it to the server.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sandbox } from './confine.ts';

export interface PatchSource { repoUrl: string; commit: string; bench: number; base: { repoUrl: string; commit: string } | null }
export interface PatchOptions {
  /** A folder this worker owns; builds are kept there by commit, so each is made once. */
  cacheDir: string;
  sandbox: Sandbox;
  /** Parallel compile jobs. */
  jobs?: number;
  /** Stockfish's ARCH; "native" builds for this CPU. */
  arch?: string;
  /** Where networks are fetched from, in order; each is checked against its name. */
  netBases?: string[];
  log?: (line: string) => void;
}

export const NET_BASES = ['https://tests.stockfishchess.org/api/nn/', 'https://github.com/official-stockfish/networks/raw/master/'];
const REPO = /^https:\/\/(github\.com|gitlab\.com|codeberg\.org)\/(?!\.+\/)[A-Za-z0-9_.-]{1,100}\/(?!\.+$)[A-Za-z0-9_.-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;
/** What a patch may change: ordinary C++ source and header files under src/. */
const ALLOWED_PATH = /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:cpp|h)$/;
const NET_NAME = /nn-[0-9a-f]{12}\.nnue/g;
const MAX_NET_BYTES = 400_000_000;

export class PatchError extends Error {}

/** Runs a program, collecting the end of its output; rejects with that output on failure or timeout. */
function run(argv: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd: o.cwd, env: o.env ?? {}, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const keep = (d: Buffer) => { out = (out + d.toString('utf8')).slice(-20_000); };
    child.stdout.on('data', keep); child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs);
    child.on('error', e => { clearTimeout(timer); reject(new PatchError(`${argv[0]} could not start: ${e.message}`)); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new PatchError(`${argv.slice(0, 3).join(' ')} failed (${signal ?? `exit ${code}`}): ${out.replace(/\s+/g, ' ').trim().slice(-300)}`));
    });
  });
}

/** Git, outside the sandbox (it needs the network), never asking for a password and running no hooks on fetch. */
const git = (dir: string, args: string[], timeoutMs = 300_000) => run(['git', '-c', 'core.symlinks=false', '-c', 'protocol.ext.allow=never', ...args],
  { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/false' }, timeoutMs });

/** Parses `git diff --raw -z` and returns why the change is not allowed, or null. */
export function checkDiff(raw: string): string | null {
  const parts = raw.split('\0').filter(Boolean);
  if (!parts.length) return 'it is identical to the main line';
  let files = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const meta = parts[i]!, path = parts[i + 1] ?? '';
    const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([AMD])$/.exec(meta);
    if (!m) return `it changes ${path || 'a file'} in a way that is not allowed (${meta.slice(0, 40)})`;
    if (!ALLOWED_PATH.test(path)) return `it changes ${path}; only .cpp and .h files under src/ may change`;
    for (const mode of [m[1]!, m[2]!]) if (mode !== '100644' && mode !== '000000') return `${path} is not an ordinary file (mode ${mode})`;
    if (++files > 100) return 'it changes more than 100 files';
  }
  return null;
}

/** Downloads a network once into the cache, checking that its SHA-256 starts with the 12 hex digits in its name. */
async function ensureNet(name: string, cacheDir: string, bases: string[], log: (l: string) => void): Promise<string> {
  const dir = join(cacheDir, 'nets'); mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  const want = name.slice(3, 15);
  if (existsSync(path) && createHash('sha256').update(readFileSync(path)).digest('hex').startsWith(want)) return path;
  let last = '';
  for (const base of bases) {
    try {
      log(`fetching network ${name}`);
      const res = await fetch(base + name, { redirect: 'follow' });
      if (!res.ok) { last = `${base}: ${res.status}`; continue; }
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MAX_NET_BYTES) { last = `${base}: too large`; continue; }
      if (!createHash('sha256').update(bytes).digest('hex').startsWith(want)) { last = `${base}: the file does not match its name`; continue; }
      writeFileSync(path + '.part', bytes); renameSync(path + '.part', path);
      return path;
    } catch (e) { last = `${base}: ${(e as Error).message}`; }
  }
  throw new PatchError(`network ${name} could not be fetched and checked (${last})`);
}

/** Builds (once) and verifies a source build. Returns the path of the engine program. */
export async function buildPatch(src: PatchSource, o: PatchOptions): Promise<string> {
  const log = o.log ?? (() => {});
  if (!REPO.test(src.repoUrl) || !SHA.test(src.commit)) throw new PatchError('the build names a repository or commit this worker does not accept');
  if (src.base && (!REPO.test(src.base.repoUrl) || !SHA.test(src.base.commit))) throw new PatchError('the main line names a repository or commit this worker does not accept');
  const key = src.base ? `${src.commit}-${src.base.commit.slice(0, 12)}` : src.commit;
  const dir = join(o.cacheDir, 'builds', key);
  const exe = join(dir, 'src', 'stockfish');
  const done = join(dir, '.ucrn-verified');
  if (existsSync(done) && readFileSync(done, 'utf8') === String(src.bench) && existsSync(exe)) return exe;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  log(`fetching ${src.repoUrl} at ${src.commit.slice(0, 12)}`);
  await git(dir, ['init', '-q']);
  await git(dir, ['fetch', '-q', '--depth=1', '--no-tags', src.repoUrl, src.commit]);
  if (src.base) {
    await git(dir, ['fetch', '-q', '--depth=1', '--no-tags', src.base.repoUrl, src.base.commit]);
    const problem = checkDiff(await git(dir, ['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', src.base.commit, src.commit]));
    if (problem) throw new PatchError(`the patch is refused: ${problem}`);
  }
  await git(dir, ['checkout', '-q', '--detach', src.commit]);

  // Networks the source names (Stockfish: in src/evaluate.h), fetched outside the sandbox and checked against their names.
  const evaluate = join(dir, 'src', 'evaluate.h');
  const nets = existsSync(evaluate) ? [...new Set(readFileSync(evaluate, 'utf8').match(NET_NAME) ?? [])].slice(0, 4) : [];
  for (const name of nets) copyFileSync(await ensureNet(name, o.cacheDir, o.netBases ?? NET_BASES, log), join(dir, 'src', name));

  log(`building ${src.commit.slice(0, 12)} in the sandbox`);
  const srcDir = join(dir, 'src');
  await run(o.sandbox.wrap({ rw: [dir], cwd: srcDir }).concat(['make', `-j${Math.max(1, o.jobs ?? 2)}`, 'build', `ARCH=${o.arch ?? 'native'}`]), { timeoutMs: 30 * 60_000 })
    .catch(e => { throw new PatchError(`the build failed: ${(e as Error).message}`); });
  if (!existsSync(exe)) throw new PatchError('the build made no "stockfish" program in src/');

  const out = await run(o.sandbox.wrap({ ro: [dir], cwd: srcDir }).concat([exe, 'bench']), { timeoutMs: 10 * 60_000 })
    .catch(e => { throw new PatchError(`bench failed: ${(e as Error).message}`); });
  const nodes = /Nodes searched\s*:\s*(\d+)/.exec(out)?.[1];
  if (!nodes) throw new PatchError('bench printed no "Nodes searched" line');
  if (Number(nodes) !== src.bench) throw new PatchError(`bench is ${nodes}, the submission says ${src.bench}`);
  writeFileSync(done, String(src.bench));
  log(`${src.commit.slice(0, 12)} built; bench ${nodes} as declared`);
  return exe;
}
