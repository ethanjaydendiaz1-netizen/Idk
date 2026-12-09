// Runs an engine binary that the person at this computer chose, but only if it is byte for byte a build the administrator registered.
// The server never supplies code. It supplies a hash, and this program refuses anything that does not match.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, rmSync } from 'node:fs';
import { chmod, mkdtemp, open, rm, stat } from 'node:fs/promises';
import { arch as osArch, platform as osPlatform, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { UciEngine, type Transport } from '../engine/uci-engine.ts';
import { NATIVE_MAX_BYTES } from '../shared/schemas.ts';
import { NO_CONFINEMENT, type Confinement } from './confine.ts';

/** Options the worker sets itself, whatever the person at the keyboard prefers, so results from different machines mean the same thing. */
export const NATIVE_OPTIONS: [string, number][] = [['Threads', 1], ['Hash', 16]];

/** What kind of program a file is, read from its first bytes. Only what can be told for certain. */
export interface ProgramKind { format: 'elf' | 'macho' | 'pe' | 'script' | 'unknown'; arch?: string }

const ELF_MACHINES: Record<number, string> = { 3: 'x86', 8: 'mips', 20: 'powerpc', 21: 'powerpc64', 40: 'arm', 62: 'x64', 183: 'arm64', 243: 'riscv64' };
const NODE_ARCH: Record<string, string> = { ia32: 'x86', x64: 'x64', arm: 'arm', arm64: 'arm64', riscv64: 'riscv64' };
const ARCH_NAME: Record<string, string> = { x86: '32-bit x86', x64: 'x86-64', arm: '32-bit ARM', arm64: 'ARM64', riscv64: 'RISC-V 64-bit', mips: 'MIPS', powerpc: 'PowerPC', powerpc64: 'PowerPC 64-bit' };

export function inspectProgram(head: Uint8Array): ProgramKind {
  const b = Buffer.from(head);
  if (b.length >= 20 && b.readUInt32BE(0) === 0x7f454c46) {
    const machine = b[5] === 2 ? b.readUInt16BE(18) : b.readUInt16LE(18);
    return { format: 'elf', arch: ELF_MACHINES[machine] ?? `machine ${machine}` };
  }
  if (b.length >= 4 && [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(b.readUInt32BE(0))) return { format: 'macho' };
  if (b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a) return { format: 'pe' };
  if (b.length >= 2 && b[0] === 0x23 && b[1] === 0x21) return { format: 'script' };
  return { format: 'unknown' };
}

/** Why this program cannot run on this computer, when that is certain; null when it may be able to. */
export function incompatibility(kind: ProgramKind, platform: string = osPlatform(), arch: string = osArch()): string | null {
  const here = NODE_ARCH[arch] ?? arch;
  if (kind.format === 'elf') {
    if (platform !== 'linux') return `is a Linux program, and this computer runs ${platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform}`;
    if (kind.arch && kind.arch !== here) return `is built for ${ARCH_NAME[kind.arch] ?? kind.arch}, and this computer has ${ARCH_NAME[here] ?? here}`;
  }
  if (kind.format === 'macho' && platform !== 'darwin') return `is a macOS program, and this computer runs ${platform === 'win32' ? 'Windows' : 'Linux'}`;
  if (kind.format === 'pe' && platform !== 'win32') return `is a Windows program, and this computer runs ${platform === 'darwin' ? 'macOS' : 'Linux'}`;
  return null;
}

/** What an engine process ending means, in words that say what to do about it. `tail` is the last of what it wrote to stderr. */
export function explainExit(code: number | null, signal: string | null, tail = '', confined = false): string {
  const said = tail.replace(/[^\x20-\x7e]+/g, ' ').trim().slice(-240);
  const extra = said ? ` It said: ${said}` : '';
  if (signal === 'SIGILL' || code === 132) return `The engine stopped with an illegal-instruction error. This computer's CPU lacks an instruction set that this build needs (such as AVX2, AVX-512 or BMI2). Use a build made for a more general CPU, such as the "universal" or "generic" one.`;
  if (signal === 'SIGKILL' || code === 137) return 'The engine was killed by the system, most often because it ran out of memory. Try a smaller --max-hash, or fewer --slots.';
  if (signal === 'SIGSEGV' || signal === 'SIGBUS') return `The engine crashed (${signal}).${extra}`;
  if (confined && (code === 126 || code === 127)) return `The engine could not be started under confinement.${extra}`;
  return `The engine process ended (${signal ? `signal ${signal}` : `code ${code}`}).${extra}`;
}

export interface LocalBinary {
  path: string; sha256: string; sizeBytes: number; kind: ProgramKind;
  /** The private copy that is run: the very bytes that were hashed. Absent when only a hash was wanted. */
  exe?: string;
  /** Removes the private copy. Also done when this program exits. */
  dispose(): void;
}
export interface RegisteredNative { sha256: string; sizeBytes: number }

const privateDirs = new Set<string>();
process.once('exit', () => { for (const dir of privateDirs) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } } });

/**
 * Reads a file once, as a stream, hashing it and writing a private read-only copy in the same pass, so the bytes that are hashed
 * are the bytes that will run, and the file is never held in memory. `keepCopy: false` only hashes (for registering a file).
 */
export async function readBinary(path: string, keepCopy = true): Promise<LocalBinary> {
  const info = await stat(path).catch(() => { throw new Error(`No file at ${path}.`); });
  if (!info.isFile()) throw new Error(`${path} is not a file.`);
  const tooBig = () => new Error(`${basename(path)} is larger than ${NATIVE_MAX_BYTES / 1e6} MB, which is more than a registered engine may be.`);
  if (info.size > NATIVE_MAX_BYTES) throw tooBig();
  const dir = keepCopy ? await mkdtemp(join(tmpdir(), 'ucrn-bin-')) : undefined;
  if (dir) privateDirs.add(dir);
  const exe = dir ? join(dir, process.platform === 'win32' ? 'engine.exe' : 'engine') : undefined;
  const dispose = () => { if (dir) { privateDirs.delete(dir); rm(dir, { recursive: true, force: true }).catch(() => {}); } };
  const hash = createHash('sha256');
  let size = 0;
  const head: Buffer[] = [];
  const meter = new Transform({ transform(chunk: Buffer, _enc, done) {
    size += chunk.length;
    if (size > NATIVE_MAX_BYTES) return done(tooBig());
    if (size - chunk.length < 64) head.push(chunk.subarray(0, 64));
    hash.update(chunk);
    done(null, chunk);
  } });
  try {
    await pipeline(createReadStream(path), meter, exe ? createWriteStream(exe, { mode: 0o700 }) : new Writable({ write(_c, _e, done) { done(); } }));
    if (exe) await chmod(exe, 0o500);
  } catch (e) { dispose(); throw e; }
  return { path, sha256: hash.digest('hex'), sizeBytes: size, kind: inspectProgram(Buffer.concat(head).subarray(0, 64)), exe, dispose };
}

/** The registered builds this binary is. Several builds may name the same file. */
export const matches = (b: Pick<LocalBinary, 'sha256' | 'sizeBytes'>, registered: RegisteredNative | null | undefined) => !!registered && registered.sha256 === b.sha256 && registered.sizeBytes === b.sizeBytes;

/**
 * Starts the binary from the private copy of the verified bytes, with an empty environment, no arguments, and an empty folder of
 * its own. Unless it is told otherwise it is not confined: a program you run can do what you can do. The protection is that it can
 * only be a file whose hash the administrator registered, which is why the person at this computer should obtain it from the
 * engine's official source. With a `confine` from detectConfinement() it also has no network access (it can still read and write files).
 */
export async function startNative(bin: LocalBinary, options: [string, number][] = NATIVE_OPTIONS, confine: Confinement = NO_CONFINEMENT): Promise<UciEngine> {
  if (!bin.exe) throw new Error('This file was only hashed, so there is no verified copy to run.');
  const unfit = incompatibility(bin.kind);
  if (unfit) throw new Error(`${basename(bin.path)} ${unfit}, so it cannot run here.`);
  const dir = await mkdtemp(join(tmpdir(), 'ucrn-native-'));
  const clean = () => { rm(dir, { recursive: true, force: true }).catch(() => {}); };
  try {
    const [program, ...front] = confine.argv.length ? [...confine.argv, bin.exe] : [bin.exe];
    const child = spawn(program!, front, { cwd: dir, env: {}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    child.stderr.on('data', d => { tail = (tail + d).slice(-600); }); // read so the engine never blocks writing it; only the end is kept
    let closing = false;
    const kill = () => { child.kill('SIGKILL'); };
    process.once('exit', kill);
    const transport: Transport = {
      post: command => { child.stdin.write(`${command}\n`); },
      listen(onLine, onFail) {
        createInterface({ input: child.stdout }).on('line', onLine);
        child.stdin.on('error', () => {}); // reported by "close" below
        child.on('error', e => onFail(`The engine could not start: ${e.message}`));
        // "close", not "exit": by then all of stderr has been read, so the message can say what the engine said.
        child.on('close', (code, signal) => { if (!closing) onFail(explainExit(code, signal, tail, confine.argv.length > 0)); });
      },
      terminate: () => { closing = true; process.removeListener('exit', kill); child.once('close', clean); kill(); },
    };
    const engine = new UciEngine(transport);
    try {
      await engine.start(options, true); // only options the engine really has; a build without Hash runs without it
    } catch (e) { engine.dispose(); throw e; }
    return engine;
  } catch (e) { clean(); throw e; }
}
