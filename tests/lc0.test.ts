// The second engine package: what the server accepts, with and without the operator-supplied network.
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchPackage, RELEASE_PACKAGES } from '../src/shared/release.ts';
import { parseBestmove } from '../src/shared/uci.ts';
import { loadNodeEngine } from '../src/cli/node-engine.ts';
import { admin } from './client.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, start } from './server.mjs';

const lc0 = RELEASE_PACKAGES.find(p => p.family === 'zerofish')!;
const files = lc0.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 }));
const supplied = existsSync('networks/maia-1500.pb');
const report = { idName: 'Lc0', uciOptions: ['MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: true, limits: ['nodes'], repeatable: 'exact' } };
let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, build = '';

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8860, SECRETS);
  a = await admin(srv.url);
  const engineId = (await a.call('/engines', lc0.engine)).body.id;
  build = (await a.call(`/engines/${engineId}/versions`, { version: lc0.version, build: { ...lc0.build, environment: 'browser_wasm', status: 'registered', files } })).body.buildId;
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

describe('package rules', () => {
  it('needs the network file to count as runnable', () => {
    expect(matchPackage(files)?.id).toBe(lc0.id);
    expect(matchPackage(files.filter(f => f.role !== 'network'))).toBeUndefined();
    expect(matchPackage(files.map(f => f.role === 'network' ? { ...f, sha256: 'a'.repeat(64) } : f))).toBeUndefined();
  });
  it('reads a move to the same square as no move', () => {
    expect(parseBestmove('bestmove a1a1')).toEqual({ bestMove: null });
    expect(parseBestmove('bestmove a1a2 ponder b1b2')).toEqual({ bestMove: 'a1a2' });
  });
  it('is not offered to the command-line worker', async () => {
    await expect(loadNodeEngine(files.map(f => ({ path: f.path, sha256: f.sha256, size: f.sizeBytes })), 'public/engines')).rejects.toThrow('browser only');
  });
  it('refuses limits this slow engine cannot meet, whether or not it is available', async () => {
    const make = (type: string, value: number) => a.call('/experiments', { kind: 'analysis', name: 'x', engines: [{ buildId: build, limit: { type, value } }] });
    expect((await make('nodes', 10_001)).status).toBe(422);
    expect((await make('depth', 7)).status).toBe(422);
    expect((await make('nodes', 10_000)).status).toBe(201);
  });
});

describe.runIf(supplied)('with the network supplied', () => {
  it('serves the files, and approval cannot mark it exactly repeatable', async () => {
    const shipped = (await a.call('/release/engines')).body.items.find((p: any) => p.id === lc0.id);
    expect(shipped.available).toBe(true);
    const res = await fetch(`${srv.url}/engines/${lc0.id}/maia-1500.pb`);
    expect((await res.arrayBuffer()).byteLength).toBe(1738564);
    expect((await a.call(`/builds/${build}/approve`, report)).body.status).toBe('approved');
    const item = (await a.call('/builds')).body.items.find((b: any) => b.id === build);
    expect(item.capabilities.repeatable).toBe('no');
    expect(item.runtime.base).toBe(`/engines/${lc0.id}/`);
  });
});

describe.runIf(!supplied)('without the network', () => {
  it('reports the package as unavailable and will not approve it', async () => {
    expect((await a.call('/release/engines')).body.items.map((p: any) => [p.family, p.available])).toEqual([['stockfish-js', true], ['stockfish-js', true], ['zerofish', false]]);
    const r = await a.call(`/builds/${build}/approve`, report);
    expect(r.body.error.code).toBe('not_in_release');
    expect((await a.call('/builds')).body.items.find((b: any) => b.id === build).runtime).toBeNull();
  });
});
