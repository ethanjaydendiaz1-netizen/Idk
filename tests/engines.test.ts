// The pinned engine catalogue and the script that fetches it. The download server here is a local stand-in serving small files;
// the real downloads were checked by running the script against GitHub (see the milestone report).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const catalog = JSON.parse(readFileSync(join(root, 'engines/catalog.json'), 'utf8'));
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

describe('engines/catalog.json', () => {
  it('pins every engine by a SHA-256 and a size, with a licence and an https source', () => {
    expect(catalog.engines.length).toBeGreaterThanOrEqual(4);
    for (const e of catalog.engines) {
      expect(e.binary.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(e.binary.sizeBytes).toBeGreaterThan(1_000_000);
      expect(e.binary.sizeBytes).toBeLessThanOrEqual(300_000_000); // NATIVE_MAX_BYTES
      expect(e.license).toMatch(/GPL|^MIT$/); // licences that allow redistribution of the binary
      expect(e.download.url).toMatch(/^https:\/\/github\.com\//);
      expect(e.repositoryUrl).toMatch(/^https:\/\//);
      expect(e.provenance).not.toBe('');
      if (e.download.archive) expect(e.download.archiveSha256).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(new Set(catalog.engines.map((e: any) => e.id)).size).toBe(catalog.engines.length);
    expect(new Set(catalog.engines.map((e: any) => e.savedAs)).size).toBe(catalog.engines.length);
    expect(new Set(catalog.engines.map((e: any) => e.binary.sha256)).size).toBe(catalog.engines.length); // no two entries are secretly the same file
  });

  it('names Stockfish 19 and an engine that is not Stockfish', () => {
    const names = catalog.engines.map((e: any) => `${e.engine} ${e.version}`);
    expect(names).toContain('Stockfish 19');
    expect(catalog.engines.some((e: any) => e.engine !== 'Stockfish')).toBe(true);
  });

  // The binaries are about 300 MB, so they are not in the zip. When they are present, they must be the pinned ones.
  for (const e of catalog.engines) {
    const file = join(root, 'native', e.savedAs);
    it.skipIf(!existsSync(file))(`${e.id}: the file in native/ is the pinned one`, () => {
      expect(statSync(file).size).toBe(e.binary.sizeBytes);
      expect(sha(readFileSync(file))).toBe(e.binary.sha256);
    }, 60_000); // hashing a 100 MB binary can pass five seconds when the whole suite runs
  }
});

describe('scripts/fetch-engines.mjs', () => {
  let tmp: string, server: Server, base: string;
  const files = new Map<string, Buffer>();
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'ucrn-fetch-test-'));
    server = createServer((req, res) => {
      const body = files.get(req.url ?? '');
      if (!body) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-length': body.length }).end(body);
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(() => { server.close(); rmSync(tmp, { recursive: true, force: true }); });

  const engineBytes = Buffer.from('#!/bin/sh\necho stand-in\n'.repeat(40));
  /** Runs the script without blocking this process, because the stand-in download server lives in it. */
  const exec = (args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn(process.execPath, [join(root, 'scripts/fetch-engines.mjs'), ...args]);
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
  /** Writes a one-entry catalogue and runs the script against it. */
  async function run(name: string, entry: object, extra: string[] = []) {
    const cat = join(tmp, `${name}.json`), out = join(tmp, `${name}-out`);
    writeFileSync(cat, JSON.stringify({ schema: 1, engines: [{ id: 'x', engine: 'X', version: '1', label: 'l', savedAs: 'x-1', ...entry }] }));
    const r = await exec(['--catalog', cat, '--dir', out, ...extra]);
    return { ...r, out, file: join(out, 'x-1'), text: `${r.stdout}${r.stderr}` };
  }

  it('keeps a download whose SHA-256 matches, makes it executable, and does nothing the second time', async () => {
    files.set('/good', engineBytes);
    const entry = { download: { url: `${base}/good` }, binary: { sha256: sha(engineBytes), sizeBytes: engineBytes.length } };
    const first = await run('good', entry);
    expect(first.status).toBe(0);
    expect(readFileSync(first.file)).toEqual(engineBytes);
    expect(statSync(first.file).mode & 0o111).not.toBe(0);
    const again = await exec(['--catalog', join(tmp, 'good.json'), '--dir', first.out]);
    expect(again.stdout).toContain('already here and correct');
  });

  it('keeps nothing when the bytes are not the pinned ones', async () => {
    files.set('/bad', Buffer.from('something else entirely'.repeat(30)));
    const r = await run('bad', { download: { url: `${base}/bad` }, binary: { sha256: sha(engineBytes), sizeBytes: 690 } });
    expect(r.status).toBe(1);
    expect(r.text).toMatch(/not the pinned one/);
    expect(existsSync(r.file)).toBe(false);
  });

  it('refuses a download larger than the catalogue says', async () => {
    files.set('/big', Buffer.alloc(50_000, 1));
    const r = await run('big', { download: { url: `${base}/big` }, binary: { sha256: sha(Buffer.alloc(50_000, 1)), sizeBytes: 1_000 } });
    expect(r.status).toBe(1);
    expect(r.text).toMatch(/larger than the catalogue/);
    expect(existsSync(r.file)).toBe(false);
  });

  it('reports a missing download as a failure', async () => {
    const r = await run('missing', { download: { url: `${base}/nope` }, binary: { sha256: sha(engineBytes), sizeBytes: engineBytes.length } });
    expect(r.status).toBe(1);
    expect(r.text).toMatch(/404/);
  });

  describe('archives', () => {
    const pack = (name: string, setup: (dir: string) => void) => {
      const src = join(tmp, `src-${name}`);
      mkdirSync(join(src, 'pkg'), { recursive: true });
      setup(join(src, 'pkg'));
      const archive = join(tmp, `${name}.tar.gz`);
      expect(spawnSync('tar', ['-czf', archive, '-C', src, 'pkg']).status).toBe(0);
      const bytes = readFileSync(archive);
      files.set(`/${name}.tar.gz`, bytes);
      return { bytes, url: `${base}/${name}.tar.gz` };
    };

    it('unpacks the one named member and checks both hashes', async () => {
      const a = pack('okarc', d => writeFileSync(join(d, 'engine'), engineBytes));
      const entry = { download: { url: a.url, archive: 'tar.gz', member: 'pkg/engine', archiveSha256: sha(a.bytes), archiveSizeBytes: a.bytes.length }, binary: { sha256: sha(engineBytes), sizeBytes: engineBytes.length } };
      const r = await run('okarc', entry);
      expect(r.status).toBe(0);
      expect(readFileSync(r.file)).toEqual(engineBytes);
    });

    it('refuses an archive that is not the pinned one, even if its engine would have matched', async () => {
      const a = pack('wrongarc', d => writeFileSync(join(d, 'engine'), engineBytes));
      const r = await run('wrongarc', { download: { url: a.url, archive: 'tar.gz', member: 'pkg/engine', archiveSha256: sha('other'), archiveSizeBytes: a.bytes.length }, binary: { sha256: sha(engineBytes), sizeBytes: engineBytes.length } });
      expect(r.status).toBe(1);
      expect(r.text).toMatch(/archive is not the pinned one/);
      expect(existsSync(r.file)).toBe(false);
    });

    it('refuses a member that is a link rather than a plain file', async () => {
      const a = pack('linkarc', d => symlinkSync('/etc/hostname', join(d, 'engine')));
      const r = await run('linkarc', { download: { url: a.url, archive: 'tar.gz', member: 'pkg/engine', archiveSha256: sha(a.bytes), archiveSizeBytes: a.bytes.length }, binary: { sha256: sha(engineBytes), sizeBytes: engineBytes.length } });
      expect(r.status).toBe(1);
      // Some systems' tar turns such a link into a plain file holding its target, which then fails the hash; others leave a link, which fails the file check.
      expect(r.text).toMatch(/not a plain file|could not unpack|not the pinned one/);
      expect(existsSync(r.file)).toBe(false);
    });
  });

  it('leaves an existing different file alone unless --force is given', async () => {
    files.set('/good2', engineBytes);
    const entry = { download: { url: `${base}/good2` }, binary: { sha256: sha(engineBytes), sizeBytes: engineBytes.length } };
    const out = join(tmp, 'force-out');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'x-1'), 'a file the person put there');
    const kept = await run('force', entry);
    expect(kept.status).toBe(1);
    expect(readFileSync(kept.file, 'utf8')).toBe('a file the person put there');
    const forced = await run('force', entry, ['--force']);
    expect(forced.status).toBe(0);
    expect(readFileSync(forced.file)).toEqual(engineBytes);
  });
});
