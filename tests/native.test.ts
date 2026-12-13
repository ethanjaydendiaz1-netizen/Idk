// The desktop worker's native engines. The engine here is a small stand-in program that speaks UCI (tests/fixtures/fake-uci.mjs),
// not a chess engine; a real native Stockfish is exercised by tests/e2e-native.mjs when one is present.
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { arch, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, START } from './client.ts';
import { detectConfinement, NO_CONFINEMENT } from '../src/cli/confine.ts';
import { explainExit, incompatibility, inspectProgram, matches, readBinary, startNative } from '../src/cli/native-engine.ts';
import { isNativeFiles } from '../src/shared/schemas.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, tmp: string;
const body = readFileSync(new URL('./fixtures/fake-uci.mjs', import.meta.url), 'utf8').replace(/^#!.*\n/, '');
/** Writes the stand-in as an executable file. `tweak` changes one byte of behaviour so two files have different hashes. */
function engineFile(name: string, tweak = ''): string {
  const path = join(tmp, name);
  writeFileSync(path, `#!${process.execPath}\n${body}\n// ${tweak}\n`);
  chmodSync(path, 0o755);
  return path;
}
beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'ucrn-native-test-'));
  dir = newState(); migrate(dir);
  srv = await start(dir, 8910, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); rmSync(tmp, { recursive: true, force: true }); });

async function register(path: string, over: Record<string, unknown> = {}, files?: unknown[]) {
  const bin = await readBinary(path);
  const eng = (await a.call('/engines', { name: `Fake ${Math.random()}`, category: 'nnue', license: 'GPL-3.0' })).body.id as string;
  const made = await a.call(`/engines/${eng}/versions`, { version: '1', build: { label: 'native test', environment: 'native', platforms: 'linux x64', provenance: 'test fixture', status: 'registered',
    files: files ?? [{ path: 'engine', role: 'binary', sizeBytes: bin.sizeBytes, sha256: bin.sha256 }], ...over } });
  return { made, bin };
}
const approve = (id: string) => a.call(`/builds/${id}/approve`, { idName: 'FakeUCI 1', uciOptions: ['MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: false, limits: ['nodes'], repeatable: 'exact' } });
const cli = (args: string[], env: Record<string, string> = {}) => new Promise<{ code: number | null; out: string }>(resolve => {
  const child = spawn(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, ...args], { env: { ...process.env, ...env } });
  let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
  const t = setTimeout(() => child.kill('SIGKILL'), 120_000);
  child.on('close', code => { clearTimeout(t); resolve({ code, out }); });
});

describe('what counts as a native build', () => {
  it('is one binary, with licence files if wanted, and nothing else', () => {
    expect(isNativeFiles([{ role: 'binary', sizeBytes: 5 }])).toBe(true);
    expect(isNativeFiles([{ role: 'binary', sizeBytes: 5 }, { role: 'license', sizeBytes: 5 }])).toBe(true);
    expect(isNativeFiles([])).toBe(false);
    expect(isNativeFiles([{ role: 'binary', sizeBytes: 5 }, { role: 'binary', sizeBytes: 5 }])).toBe(false);
    expect(isNativeFiles([{ role: 'binary', sizeBytes: 5 }, { role: 'network', sizeBytes: 5 }])).toBe(false);
    expect(isNativeFiles([{ role: 'binary', sizeBytes: 5 }, { role: 'loader', sizeBytes: 5 }])).toBe(false);
    expect(isNativeFiles([{ role: 'binary', sizeBytes: 300_000_001 }])).toBe(false);
  });
  it('is checked when registered', async () => {
    const path = engineFile('shape');
    const bin = await readBinary(path);
    const two = [{ path: 'engine', role: 'binary', sizeBytes: bin.sizeBytes, sha256: bin.sha256 }, { path: 'net.nnue', role: 'network', sizeBytes: 10, sha256: 'a'.repeat(64) }];
    expect((await register(path, {}, two)).made.status).toBe(422);
    expect((await register(path, {}, [])).made.status).toBe(422);
    expect((await register(path, { status: 'planned' }, [])).made.status).toBe(201);
  });
  it('can be approved, but is not offered to browsers', async () => {
    const { made } = await register(engineFile('approve', 'a'));
    expect(made.status).toBe(201);
    const id = made.body.buildId as string;
    expect((await approve(id)).body.status).toBe('approved');
    const list = (await (await fetch(`${srv.url}/api/builds`)).json() as any).items.find((b: any) => b.id === id);
    expect(list).toMatchObject({ environment: 'native', status: 'approved', runtime: null });
    expect(list.native.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it('still cannot approve a browser build whose files are not in this release', async () => {
    const eng = (await a.call('/engines', { name: 'Elsewhere', category: 'nnue', license: 'MIT' })).body.id;
    const made = await a.call(`/engines/${eng}/versions`, { version: '1', build: { label: 'x', environment: 'browser_wasm', platforms: 'web', provenance: 'p', status: 'registered', files: [{ path: 'x.wasm', role: 'binary', sizeBytes: 5, sha256: 'b'.repeat(64) }] } });
    expect((await approve(made.body.buildId)).status).toBe(409);
  });
});

describe('running a native engine', () => {
  it('matches a file only on both hash and size', async () => {
    const b = await readBinary(engineFile('m'));
    expect(matches(b, { sha256: b.sha256, sizeBytes: b.sizeBytes })).toBe(true);
    expect(matches(b, { sha256: b.sha256, sizeBytes: b.sizeBytes + 1 })).toBe(false);
    expect(matches(b, { sha256: 'c'.repeat(64), sizeBytes: b.sizeBytes })).toBe(false);
    expect(matches(b, null)).toBe(false);
    await expect(readBinary(join(tmp, 'nothing'))).rejects.toThrow(/No file/);
    await expect(readBinary(tmp)).rejects.toThrow(/not a file/);
  });
  it('starts it with no arguments, an empty environment, one thread, a 16 MB hash and a folder of its own', async () => {
    const engine = await startNative(await readBinary(engineFile('start', 'b')));
    try {
      expect(engine.idName).toBe('FakeUCI 1');
      const r = await engine.analyse({ fen: START, limit: { type: 'nodes', value: 500 } });
      expect(r.completion).toBe('complete');
      expect(r.bestMove).toBe('e2e4');
      expect(r.rawLines.join('\n')).toMatch(/score cp 0 nodes 500/); // 0 means every one of those held
    } finally { engine.dispose(); }
  });
  it('runs the bytes that were checked, even if the file changes afterwards', async () => {
    const path = engineFile('swap', 'c');
    const bin = await readBinary(path);
    writeFileSync(path, `#!${process.execPath}\nprocess.stdout.write('uciok\\n');\n`); // swapped for something else after the hash was taken
    const engine = await startNative(bin);
    try { expect(engine.idName).toBe('FakeUCI 1'); } finally { engine.dispose(); }
  });
  it('reports an engine that will not start', async () => {
    const path = join(tmp, 'broken'); writeFileSync(path, 'not a program'); chmodSync(path, 0o755);
    await expect(startNative(await readBinary(path))).rejects.toThrow();
  });
});

describe('the command-line worker with a native engine', () => {
  it('prints the hash needed to register a file', async () => {
    const path = engineFile('hashme', 'd');
    const r = await cli(['--hash', path]);
    expect(r.code).toBe(0);
    const bin = await readBinary(path);
    expect(JSON.parse(r.out)).toEqual({ path: 'engine', role: 'binary', sizeBytes: bin.sizeBytes, sha256: bin.sha256 });
  });
  it('does the work for an approved build, and the server accepts it', async () => {
    const path = engineFile('works', 'e');
    const { made } = await register(path);
    await approve(made.body.buildId);
    const exp = await a.experiment(made.body.buildId, { nodes: 777 });
    const r = await cli(['--native', path, '--drain']);
    expect(r.out).toMatch(/accepted/);
    expect(r.code).toBe(0);
    expect(await a.status(exp)).toBe('completed');
    const res = await a.results(exp);
    expect(res.items[0]).toMatchObject({ status: 'accepted', bestMove: { uci: 'e2e4' }, environment: { threads: 1 } });
    expect(res.items[0].lines[0].fromWhite.score.value).toBe(0); // the engine saw no environment, no arguments, one thread and a 16 MB hash
  }, 130_000);
  it('refuses a file that is not a registered build, whatever it claims to be', async () => {
    const real = engineFile('real', 'f');
    const { made } = await register(real);
    await approve(made.body.buildId);
    const exp = await a.experiment(made.body.buildId);
    const impostor = engineFile('impostor', 'different bytes');
    const r = await cli(['--native', impostor, '--drain']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not an approved native build/);
    expect(await a.status(exp)).not.toBe('completed');
  }, 130_000);
  it('refuses a build that is registered but not approved yet', async () => {
    const path = engineFile('unapproved', 'g');
    await register(path);
    const r = await cli(['--native', path, '--drain']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not an approved native build/);
  }, 130_000);
  it('will not approve without the administrator secret, or with the wrong file', async () => {
    const path = engineFile('approvecli', 'h');
    const { made } = await register(path);
    const none = await cli(['--native', path, '--approve-build', made.body.buildId], { UCRN_ADMIN_SECRET: '' });
    expect(none.code).toBe(1); expect(none.out).toMatch(/UCRN_ADMIN_SECRET/);
    const wrong = await cli(['--native', engineFile('other', 'i'), '--approve-build', made.body.buildId], { UCRN_ADMIN_SECRET: SECRETS.ADMIN_SECRET ?? 'x' });
    expect(wrong.code).toBe(1); expect(wrong.out).toMatch(/expects SHA-256/);
  }, 130_000);
});

describe('a native engine that cannot run here', () => {
  /** The first bytes of an ELF program for the given machine number (62 is x86-64, 183 is ARM64). */
  const elf = (machine: number) => { const b = Buffer.alloc(64); b.writeUInt32BE(0x7f454c46, 0); b[4] = 2; b[5] = 1; b.writeUInt16LE(machine, 18); return b; };

  it('tells programs apart by their first bytes, and says nothing when it cannot be sure', () => {
    expect(inspectProgram(elf(62))).toEqual({ format: 'elf', arch: 'x64' });
    expect(inspectProgram(elf(183))).toEqual({ format: 'elf', arch: 'arm64' });
    expect(inspectProgram(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0]))).toEqual({ format: 'macho' });
    expect(inspectProgram(Buffer.from('MZ\x90\x00'))).toEqual({ format: 'pe' });
    expect(inspectProgram(Buffer.from('#!/bin/sh\n'))).toEqual({ format: 'script' });
    expect(inspectProgram(Buffer.from('something else'))).toEqual({ format: 'unknown' });
    expect(inspectProgram(Buffer.alloc(0))).toEqual({ format: 'unknown' });
  });

  it('refuses only what cannot run, and explains why', () => {
    const x64 = { format: 'elf' as const, arch: 'x64' }, arm = { format: 'elf' as const, arch: 'arm64' };
    expect(incompatibility(x64, 'linux', 'x64')).toBeNull();
    expect(incompatibility(arm, 'linux', 'x64')).toBe('is built for ARM64, and this computer has x86-64');
    expect(incompatibility(x64, 'darwin', 'arm64')).toBe('is a Linux program, and this computer runs macOS');
    expect(incompatibility({ format: 'macho' }, 'linux', 'x64')).toBe('is a macOS program, and this computer runs Linux');
    expect(incompatibility({ format: 'pe' }, 'linux', 'x64')).toBe('is a Windows program, and this computer runs Linux');
    expect(incompatibility({ format: 'macho' }, 'darwin', 'arm64')).toBeNull();
    expect(incompatibility({ format: 'script' }, 'linux', 'x64')).toBeNull();
    expect(incompatibility({ format: 'unknown' }, 'linux', 'x64')).toBeNull();
  });

  it('does not run a program built for another CPU', async () => {
    const path = join(tmp, 'wrong-cpu');
    writeFileSync(path, elf(arch() === 'arm64' ? 62 : 183)); chmodSync(path, 0o755);
    await expect(startNative(await readBinary(path))).rejects.toThrow(/wrong-cpu is built for .*, and this computer has .*, so it cannot run here/);
  });

  it('says what an illegal-instruction crash means, for a program that really does it', async () => {
    const path = join(tmp, 'sigill');
    writeFileSync(path, `#!${process.execPath}\nprocess.kill(process.pid, 'SIGILL');\nsetTimeout(() => {}, 5000);\n`); chmodSync(path, 0o755);
    await expect(startNative(await readBinary(path))).rejects.toThrow(/illegal-instruction error.*lacks an instruction set.*"universal" or "generic"/);
  });

  it('explains how an engine process ended, with a bounded, printable tail of what it said', () => {
    expect(explainExit(null, 'SIGILL')).toMatch(/illegal-instruction/);
    expect(explainExit(132, null)).toMatch(/illegal-instruction/);
    expect(explainExit(null, 'SIGKILL')).toMatch(/out of memory/);
    expect(explainExit(137, null)).toMatch(/out of memory/);
        expect(explainExit(null, 'SIGSEGV', 'boom')).toBe('The engine crashed (SIGSEGV). It said: boom');
    expect(explainExit(127, null, 'x', true)).toMatch(/could not be started under confinement. It said: x/);
    expect(explainExit(3, null)).toBe('The engine process ended (code 3).');
    const noisy = explainExit(1, null, `\u0000\u001b[31m${'a'.repeat(1000)}`);
    expect(noisy.length).toBeLessThan(330);
    expect(noisy).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe('confining a native engine', () => {
  const found = detectConfinement();
  const confined = found.confinement.argv.length > 0;
  let listener: ReturnType<typeof createServer>, port = 0;
  beforeAll(async () => {
    listener = createServer(c => c.end());
    await new Promise<void>(r => listener.listen(0, '127.0.0.1', r));
    port = (listener.address() as { port: number }).port;
  });
  afterAll(() => { listener?.close(); });

  /** A stand-in that reports in its UCI name whether it could reach the network and write a file. It is a probe, not a chess engine. */
  async function probe(confine: typeof found.confinement) {
    const path = join(tmp, `probe-${confine.argv.length}`);
    writeFileSync(path, `#!${process.execPath}
const fs = require('node:fs'), net = require('node:net'), readline = require('node:readline');
let write = 'ok'; try { fs.writeFileSync('probe.txt', 'x'.repeat(100)); } catch { write = 'blocked'; }
let state = 'pending';
const sock = net.connect(${port}, '127.0.0.1');
sock.on('connect', () => { state = 'open'; sock.destroy(); });
sock.on('error', () => { state = 'blocked'; });
readline.createInterface({ input: process.stdin }).on('line', l => {
  if (l === 'uci') setTimeout(() => { console.log('id name probe net=' + state + ' write=' + write); console.log('uciok'); }, 400);
  else if (l === 'isready') console.log('readyok');
  else if (l === 'quit') process.exit(0);
});
`);
    chmodSync(path, 0o755);
    const engine = await startNative(await readBinary(path), [], confine);
    try { return engine.idName; } finally { engine.dispose(); }
  }

  it('says whether it is available here, and why not when it is not', () => {
    if (confined) expect(found.confinement.protections).toEqual(['no network access', 'no core dumps', 'at most 128 open files']);
    else expect(found.unavailable).not.toBe('');
  });
  it('lets an unconfined program reach the network and write files (the control, so the next test proves something)', async () => {
    expect(await probe(NO_CONFINEMENT)).toBe('probe net=open write=ok');
  });
  // Writing is deliberately NOT blocked: a file-size limit kills the real Stockfish 19 (see src/cli/confine.ts), and this test keeps
  // the documentation honest about what confinement does and does not do.
  it.skipIf(!confined)('leaves a confined program with no network, but still able to write files', async () => {
    expect(await probe(found.confinement)).toBe('probe net=blocked write=ok');
  });
});

describe('the command-line worker and confinement', () => {
  it('says whether native engines are confined, and honours --no-confine', async () => {
    const path = engineFile('confine-says', 'g');
    const on = await cli(['--native', path, '--drain']);
    expect(on.out).toMatch(/Native engines (run confined: no network access|will NOT be confined on this computer)/);
    const off = await cli(['--native', path, '--no-confine', '--drain']);
    expect(off.out).toContain('Native engines will NOT be confined, because --no-confine was given.');
  });
  it('refuses to run unconfined when asked to require it, and refuses contradictory flags', async () => {
    const path = engineFile('confine-require', 'h');
    const both = await cli(['--native', path, '--no-confine', '--require-confinement', '--drain']);
    expect(both.code).toBe(1);
    expect(both.out).toContain('cannot be used together');
    if (!detectConfinement().confinement.argv.length) {
      const need = await cli(['--native', path, '--require-confinement', '--drain']);
      expect(need.code).toBe(1);
      expect(need.out).toContain('--require-confinement was given, but native engines cannot be confined here');
    }
  });
});
