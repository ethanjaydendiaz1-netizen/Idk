// Engines a training or research run may use, and how they are started. Three kinds only:
//   catalog:<id>      a release binary pinned in engines/catalog.json, used only if its SHA-256 and size match the pin exactly.
//   shipped:<id>      an engine package this release ships for the command-line worker (src/shared/release.ts), run by Node
//                     from public/engines after every file is checked against its pinned hash.
//   mini[:<model>]    UCRN's own student engine (dist/ucrn-mini.mjs), with an optional evaluation model file whose hash is checked.
// Nothing is ever downloaded or run from a path the catalogue does not vouch for; see docs/TRAINING.md.
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { UciEngine, type Transport } from '../engine/uci-engine.ts';
import { matches, readBinary, startNative, type LocalBinary } from '../cli/native-engine.ts';
import { loadNodeEngine } from '../cli/node-engine.ts';
import { RELEASE_PACKAGES } from '../shared/release.ts';
import { sha256Hex } from './rng.ts';

export interface CatalogEntry { id: string; engine: string; version: string; label: string; category: string; license: string; savedAs: string; expectedIdName?: string; binary: { sha256: string; sizeBytes: number } }
export interface EngineIdentity { spec: string; idName: string; sha256: string; modelSha256?: string; options: [string, number][] }

/** Where the repository's files are, from this bundled script's location (dist/) or from the source tree in tests. */
export function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) { if (existsSync(join(dir, 'engines/catalog.json'))) return dir; dir = dirname(dir); }
  return process.cwd();
}

export function loadCatalog(path = join(repoRoot(), 'engines/catalog.json')): CatalogEntry[] {
  return JSON.parse(readFileSync(path, 'utf8')).engines as CatalogEntry[];
}

export const DEFAULT_OPTIONS: [string, number][] = [['Threads', 1], ['Hash', 16]];

/**
 * Starts engines by spec. Each binary is read, hashed and privately copied once, then shared by every process started from it,
 * so a pool of N slots does not copy a 100 MB file N times.
 */
export class EngineFactory {
  private binaries = new Map<string, Promise<LocalBinary>>();
  private identities = new Map<string, EngineIdentity>();
  constructor(readonly nativeDir = join(repoRoot(), 'native'), readonly miniScript = join(repoRoot(), 'dist/ucrn-mini.mjs'), private catalog = loadCatalog()) {}

  /** The identity of an engine as last started: what was run, byte for byte, and with which options. */
  identity(spec: string): EngineIdentity | undefined { return this.identities.get(spec); }

  async start(spec: string, options: [string, number][] = DEFAULT_OPTIONS): Promise<UciEngine> {
    const [kind, arg] = splitSpec(spec);
    if (kind === 'catalog') {
      const entry = this.catalog.find(e => e.id === arg);
      if (!entry) throw new Error(`No engine "${arg}" in engines/catalog.json.`);
      if (!this.binaries.has(arg)) this.binaries.set(arg, readBinary(join(this.nativeDir, entry.savedAs)).then(bin => {
        if (!matches(bin, entry.binary)) { bin.dispose(); throw new Error(`${entry.savedAs} is not the pinned ${entry.id} (SHA-256 ${bin.sha256}). Run scripts/fetch-engines.mjs.`); }
        return bin;
      }));
      const bin = await this.binaries.get(arg)!;
      const engine = await startNative(bin, options);
      this.identities.set(spec, { spec, idName: engine.idName, sha256: bin.sha256, options: options.filter(([n]) => engine.options.some(o => o.name === n)) });
      return engine;
    }
    if (kind === 'shipped') {
      const pkg = RELEASE_PACKAGES.find(p => p.id === arg);
      if (!pkg) throw new Error(`No shipped engine "${arg}". Shipped engines: ${RELEASE_PACKAGES.filter(p => p.cli).map(p => p.id).join(', ')}.`);
      if (!pkg.cli) throw new Error(`${pkg.id} runs in a browser only.`);
      const engine = await loadNodeEngine(pkg.files.map(f => ({ path: f.path, sha256: f.sha256, size: f.sizeBytes })), join(repoRoot(), 'public/engines'));
      const wanted = options.filter(([n]) => engine.options.some(o => o.name === n));
      try { if (wanted.length) await engine.configure(wanted.map(([n, v]) => [n, v, v])); } catch (e) { engine.dispose(); throw e; }
      const binary = pkg.files.find(f => f.role === 'binary')!;
      this.identities.set(spec, { spec, idName: engine.idName, sha256: binary.sha256, options: wanted });
      return engine;
    }
    if (kind === 'mini') {
      if (!existsSync(this.miniScript)) throw new Error(`${this.miniScript} is missing; run npm run build.`);
      const args = [this.miniScript];
      let modelSha256: string | undefined;
      if (arg) {
        const path = resolve(arg);
        modelSha256 = sha256Hex(readFileSync(path));
        args.push('--model', path, '--model-sha256', modelSha256);
      }
      const engine = new UciEngine(spawnTransport(process.execPath, args));
      try { await engine.start(options, true); } catch (e) { engine.dispose(); throw e; }
      this.identities.set(spec, { spec, idName: engine.idName, sha256: sha256Hex(readFileSync(this.miniScript)), modelSha256, options: options.filter(([n]) => engine.options.some(o => o.name === n)) });
      return engine;
    }
    throw new Error(`Unknown engine spec "${spec}". Use catalog:<id>, shipped:<id> or mini[:<model.json>].`);
  }

  dispose() { for (const b of this.binaries.values()) b.then(x => x.dispose(), () => {}); this.binaries.clear(); }
}

export function splitSpec(spec: string): [string, string] {
  const i = spec.indexOf(':');
  return i < 0 ? [spec, ''] : [spec.slice(0, i), spec.slice(i + 1)];
}

// One exit listener for every engine process, rather than one each: a league keeps several engines per slot alive at once.
const live = new Set<() => void>();
let exitHook = false;

/** A UCI transport over a child process's standard streams, with an empty environment. */
export function spawnTransport(program: string, args: string[]): Transport {
  const child = spawn(program, args, { env: {}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let tail = '', closing = false;
  child.stderr.on('data', d => { tail = (tail + d).slice(-400); });
  const kill = () => { child.kill('SIGKILL'); };
  live.add(kill);
  if (!exitHook) { exitHook = true; process.once('exit', () => { for (const k of live) k(); }); }
  return {
    post: command => { child.stdin.write(`${command}\n`); },
    listen(onLine, onFail) {
      createInterface({ input: child.stdout }).on('line', onLine);
      child.stdin.on('error', () => {});
      child.on('error', e => onFail(`The engine could not start: ${e.message}`));
      child.on('close', (code, signal) => { if (!closing) onFail(`The engine process ended (${signal ?? code}). ${tail.trim()}`); });
    },
    terminate: () => { closing = true; live.delete(kill); kill(); },
  };
}
