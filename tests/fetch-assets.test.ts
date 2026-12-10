// scripts/fetch-assets.mjs against local stand-ins for the Poly Haven and jsDelivr APIs. The stand-ins answer in the shapes the
// APIs document (Poly Haven's /assets and /files examples; jsDelivr's OpenAPI spec, version metadata with structure=flat).
// The real services were not reachable from the test environment, so this checks the script's checks, not the services.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { unsafeSvg } from '../scripts/fetch-assets.mjs';

const PORT = 8995, HOST = `127.0.0.1:${PORT}`, BASE = `http://${HOST}`;
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]); // a test fixture, not a real photo
const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
const b64 = (b: Buffer) => createHash('sha256').update(b).digest('base64');
const svg = (c: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><circle cx="22" cy="22" r="10" fill="${c}"/></svg>`);
const PIECES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];

let routes: Record<string, () => [number, Buffer | object]> = {};
let server: Server, root: string;
function setRoutes(over: Record<string, () => [number, Buffer | object]> = {}) {
  const files: Record<string, Buffer> = Object.fromEntries(PIECES.map(p => [`/svg/${p}.svg`, svg(p[0] === 'w' ? '#fff' : '#000')]));
  files['/LICENSE'] = Buffer.from('MIT License\n\nCopyright (c) test\n');
  routes = {
    '/assets?t=textures': () => [200, {
      concrete_floor_01: { name: 'Concrete Floor 01', type: 1, authors: { 'Rob Tuytel': 'All' }, category: 'Concrete' },
      dirty_football: { name: 'Dirty Football', type: 2, authors: { 'Rohit Seervi': 'All' } },
    }],
    '/files/concrete_floor_01': () => [200, {
      Diffuse: { '1k': { jpg: { url: `${BASE}/dl/concrete_floor_01_diff_1k.jpg`, size: jpeg.length, md5: md5(jpeg) } } },
      nor_gl: { '1k': { jpg: { url: `${BASE}/dl/nor.jpg`, size: 1, md5: '0'.repeat(32) } } },
    }],
    '/files/dirty_football': () => [200, {}],
    '/dl/concrete_floor_01_diff_1k.jpg': () => [200, jpeg],
    '/v1/packages/npm/@test/pieces@1.0.0?structure=flat': () => [200, { type: 'npm', name: '@test/pieces', version: '1.0.0', default: null,
      files: Object.entries(files).map(([name, b]) => ({ name, hash: b64(b), size: b.length })) }],
    ...Object.fromEntries(Object.entries(files).map(([name, b]) => [`/npm/@test/pieces@1.0.0${name}`, () => [200, b] as [number, Buffer]])),
    ...over,
  };
}
function run(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise(res => execFile('node', ['scripts/fetch-assets.mjs', ...args, '--root', root, '--polyhaven-api', BASE, '--jsdelivr-api', BASE, '--jsdelivr-cdn', BASE],
    (e, stdout, stderr) => res({ code: e ? (e as any).code ?? 1 : 0, out: stdout + stderr })));
}
const pieceArgs = ['jsdelivr-pieces', 'npm:@test/pieces@1.0.0', 'svg', '--set', 'testset', '--name', 'Test set', '--author', 'A. Artist', '--license', 'MIT', '--license-url', 'https://example.org/LICENSE'];

beforeAll(async () => {
  server = createServer((req, res) => {
    const r = routes[req.url!];
    if (!r) { res.writeHead(404).end(); return; }
    const [status, body] = r();
    res.writeHead(status, { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
  await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));
});
afterAll(() => { server.close(); });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ucrn-assets-'));
  mkdirSync(join(root, 'assets/pieces'), { recursive: true });
  writeFileSync(join(root, 'assets/pieces/hashes.json'), '{}');
  setRoutes();
});

describe('Poly Haven texture boards', () => {
  it('downloads the 1k diffuse map, checks size, MD5 and JPEG header, and records it', async () => {
    const r = await run(['polyhaven-board', 'concrete_floor_01', '--allow-download-host', HOST, '--name', 'Concrete']);
    expect(r.out).toContain('board-tex-concrete_floor_01');
    expect(r.code).toBe(0);
    const m = JSON.parse(readFileSync(join(root, 'assets/textures/manifest.json'), 'utf8'));
    expect(m).toEqual([{ id: 'concrete_floor_01', name: 'Concrete', authors: ['Rob Tuytel'], license: 'CC0-1.0', source: 'https://polyhaven.com/a/concrete_floor_01',
      price: 1000, sha256: createHash('sha256').update(jpeg).digest('hex'), bytes: jpeg.length }]);
    expect(readFileSync(join(root, 'assets/textures/concrete_floor_01.jpg'))).toEqual(jpeg);
    rmSync(root, { recursive: true, force: true });
  });
  it('refuses a wrong MD5, a non-JPEG, a model, an unknown id and a download from another host', async () => {
    setRoutes({ '/dl/concrete_floor_01_diff_1k.jpg': () => [200, Buffer.concat([jpeg.subarray(0, -1), Buffer.from([8])])] });
    expect((await run(['polyhaven-board', 'concrete_floor_01', '--allow-download-host', HOST])).out).toMatch(/MD5/);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100)]);
    setRoutes({ '/files/concrete_floor_01': () => [200, { Diffuse: { '1k': { jpg: { url: `${BASE}/dl/x.jpg`, size: png.length, md5: md5(png) } } } }], '/dl/x.jpg': () => [200, png] });
    expect((await run(['polyhaven-board', 'concrete_floor_01', '--allow-download-host', HOST])).out).toMatch(/not a JPEG/);
    setRoutes();
    expect((await run(['polyhaven-board', 'dirty_football', '--allow-download-host', HOST])).out).toMatch(/not a texture/);
    expect((await run(['polyhaven-board', 'no_such_texture', '--allow-download-host', HOST])).out).toMatch(/lists no texture/);
    expect((await run(['polyhaven-board', 'concrete_floor_01'])).out).toMatch(/refusing/);
    expect((await run(['polyhaven-board', '../etc'])).out).toMatch(/texture id/);
    expect(existsSync(join(root, 'assets/textures/manifest.json'))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});

describe('jsDelivr piece sets', () => {
  it('downloads twelve pieces checked against the listed SHA-256 and records the set and its licence file', async () => {
    const r = await run([...pieceArgs, '--license-file', 'LICENSE']);
    expect(r.code, r.out).toBe(0);
    const hashes = JSON.parse(readFileSync(join(root, 'assets/pieces/hashes.json'), 'utf8'));
    expect(Object.keys(hashes.testset).sort()).toEqual(PIECES.map(p => `${p}.svg`).sort());
    const extra = JSON.parse(readFileSync(join(root, 'assets/pieces/extra-sets.json'), 'utf8'));
    expect(extra[0]).toMatchObject({ id: 'testset', name: 'Test set', author: 'A. Artist', license: 'MIT', licenseFile: 'LICENSE-testset.txt' });
    expect(readFileSync(join(root, 'assets/pieces/LICENSE-testset.txt'), 'utf8')).toContain('MIT License');
    expect((await run(pieceArgs)).out).toMatch(/already installed/);
    rmSync(root, { recursive: true, force: true });
  });
  it('refuses a changed file, a script in an SVG, a missing piece, a licence that forbids reuse, and a version range', async () => {
    setRoutes({ '/npm/@test/pieces@1.0.0/svg/wQ.svg': () => [200, svg('#f00')] });
    expect((await run(pieceArgs)).out).toMatch(/does not match the SHA-256/);
    const evil = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    setRoutes();
    const listing = routes['/v1/packages/npm/@test/pieces@1.0.0?structure=flat']!()[1] as any;
    listing.files = listing.files.map((f: any) => (f.name === '/svg/bK.svg' ? { ...f, hash: b64(evil), size: evil.length } : f));
    setRoutes({ '/v1/packages/npm/@test/pieces@1.0.0?structure=flat': () => [200, listing], '/npm/@test/pieces@1.0.0/svg/bK.svg': () => [200, evil] });
    expect((await run(pieceArgs)).out).toMatch(/refused: it contains a script/);
    setRoutes();
    expect((await run(['jsdelivr-pieces', 'npm:@test/pieces@1.0.0', 'pieces', ...pieceArgs.slice(3)])).out).toMatch(/is not in/);
    expect((await run([...pieceArgs.slice(0, -4), '--license', 'CC-BY-NC-SA-4.0', '--license-url', 'https://x.org'])).out).toMatch(/--license must be one of/);
    expect((await run(['jsdelivr-pieces', 'npm:@test/pieces@^1', 'svg', ...pieceArgs.slice(3)])).out).toMatch(/exact version/);
    expect(JSON.parse(readFileSync(join(root, 'assets/pieces/hashes.json'), 'utf8'))).toEqual({});
    rmSync(root, { recursive: true, force: true });
  });
  it('the SVG check refuses active content and outside links but accepts plain drawings', () => {
    expect(unsafeSvg(svg('#fff').toString())).toBeNull();
    expect(unsafeSvg('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/></svg>')).toBeNull();
    for (const bad of ['<svg onload="x()"/>', '<svg><foreignObject/></svg>', '<svg><image href="https://evil.example/a.png"/></svg>',
      '<svg><rect style="fill:url(https://evil.example/x)"/></svg>', '<!DOCTYPE svg [<!ENTITY x "y">]><svg/>', '<html><svg/></html>'])
      expect(unsafeSvg(bad), bad).not.toBeNull();
  });
});
