// The real reference worker process, running real Stockfish, against the built server.
import { spawn } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadNodeEngine } from '../src/cli/node-engine.ts';
import { fingerprint } from '../src/shared/validate.ts';
import { admin, files, START } from './client.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, start } from './server.mjs';

const ITALIAN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
const MATED = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
const LEASE_S = 15;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, build = '';
let made: string[] = [];

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8810, { ...SECRETS, ENVIRONMENT: 'development', LEASE_SECONDS: String(LEASE_S), REGISTER_PER_MINUTE: '100' });
  a = await admin(srv.url);
  build = await a.approvedBuild('shipped');
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });
afterEach(async () => { for (const id of made.splice(0)) await a.call(`/experiments/${id}/cancel`, undefined, 'POST'); });
const experiment = async (o: Parameters<typeof a.experiment>[1]) => { const id = await a.experiment(build, o); made.push(id); return id; };

function cli(...args: string[]) {
  const child = spawn(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, ...args]);
  let out = '';
  child.stdout.on('data', d => (out += d)); child.stderr.on('data', d => (out += d));
  const exit = new Promise<number | null>(r => child.on('close', code => r(code)));
  const seen = async (text: string, ms = 20_000) => {
    for (const end = Date.now() + ms; !out.includes(text); await sleep(50)) if (Date.now() > end) throw new Error(`never printed "${text}":\n${out}`);
  };
  return { child, exit, seen, output: () => out };
}

describe('reference worker', () => {
  it('computes every job with real Stockfish, and two workers agree exactly', async () => {
    const id = await experiment({ positions: [START, ITALIAN, MATED], replicas: 2, multipv: 3, nodes: 500_000 });
    const first = cli('--drain');
    expect(await first.exit, first.output()).toBe(0);
    expect(first.output()).toContain('Done. 3 accepted, 0 rejected.');
    expect(await a.status(id)).toBe('running'); // the second replicas still need another worker
    const second = cli('--drain');
    expect(await second.exit, second.output()).toBe(0);
    expect(await a.status(id)).toBe('completed');

    const r = await a.results(id);
    expect(r.jobs).toEqual({ completed: 6 });
    expect(r.items.map((x: any) => x.verification)).toEqual(Array(6).fill('replicated_match'));
    const at = (fen: string) => r.items.find((x: any) => x.fen.split(' ')[0] === fen.split(' ')[0]);
    expect(at(ITALIAN).bestMove).toEqual({ uci: 'g8f6', san: 'Nf6' }); // the move measured in Milestones 0 and 2
    expect(at(ITALIAN).lines).toHaveLength(3);
    expect(at(START).bestMove.uci).toBe('e2e4');
    expect(at(MATED)).toMatchObject({ bestMove: null, status: 'accepted' });
  }, 90_000);

  it('gives the same output from a reused engine as from a fresh one', async () => {
    const shipped = files.map(f => ({ path: f.path, sha256: f.sha256, size: f.sizeBytes }));
    const search = { fen: ITALIAN, limit: { type: 'nodes' as const, value: 200_000 }, multipv: 3 };
    const fresh = await loadNodeEngine(shipped, 'public/engines');
    const used = await loadNodeEngine(shipped, 'public/engines');
    try {
      await used.analyse({ fen: START, limit: { type: 'nodes', value: 300_000 }, multipv: 1 });
      const [x, y] = [await fresh.analyse(search), await used.analyse(search)];
      expect(fingerprint(y)).toBe(fingerprint(x));
    } finally { fresh.dispose(); used.dispose(); }
  }, 60_000);

  it('keeps a lease alive through a search longer than the lease', async () => {
    const id = await experiment({ nodes: 16_000_000 });
    const began = Date.now();
    const w = cli('--drain');
    expect(await w.exit, w.output()).toBe(0);
    console.log(`long search took ${((Date.now() - began) / 1000).toFixed(1)} s against a ${LEASE_S} s lease`);
    expect(Date.now() - began).toBeGreaterThan(LEASE_S * 1000);
    expect((await a.results(id)).jobs).toEqual({ completed: 1 });
  }, 120_000);

  it('returns the job without a penalty when stopped', async () => {
    const id = await experiment({ nodes: 100_000_000 });
    const w = cli();
    await w.seen('searching');
    await sleep(500);
    w.child.kill('SIGINT');
    expect(await w.exit, w.output()).toBe(0);
    expect(w.output()).toContain('returned (stopped)');
    expect((await a.results(id)).jobs).toEqual({ available: 1 });
  }, 60_000);

  it('abandons a job that is cancelled while it is searching', async () => {
    const id = await experiment({ nodes: 100_000_000 });
    const w = cli('--drain');
    await w.seen('searching');
    await a.call(`/experiments/${id}/cancel`, undefined, 'POST');
    expect(await w.exit, w.output()).toBe(0);
    expect(w.output()).toContain('not submitted, the job was cancelled');
    expect((await a.results(id)).items).toHaveLength(0);
  }, 60_000);

  it('has its job reassigned after being killed mid-search', async () => {
    const id = await experiment({ nodes: 3_000_000 });
    const doomed = cli();
    await doomed.seen('searching');
    doomed.child.kill('SIGKILL');
    await doomed.exit;
    expect((await a.results(id)).jobs).toEqual({ leased: 1 });
    await sleep(LEASE_S * 1000 + 500);
    const next = cli('--drain');
    expect(await next.exit, next.output()).toBe(0);
    expect(next.output()).toContain('1 accepted');
    expect(await a.status(id)).toBe('completed');
  }, 90_000);

  it('refuses to run engine files that differ from the pinned ones', async () => {
    const id = await experiment({});
    const bad = mkdtempSync(join(tmpdir(), 'ucrn-bad-'));
    try {
      cpSync('public/engines', bad, { recursive: true });
      appendFileSync(join(bad, 'stockfish-19-lite-single/stockfish-19-lite-single.js'), '\n// changed');
      const w = cli('--engines', bad, '--drain');
      await w.exit;
      expect(w.output()).toContain('does not match its pinned hash. It was not run.');
      expect((await a.results(id)).jobs).toEqual({ available: 1 });
    } finally { rmSync(bad, { recursive: true, force: true }); }
  }, 60_000);

  it('refuses files that are not a shipped engine, and plain http to a remote host', async () => {
    await expect(loadNodeEngine([{ path: 'stockfish-19-lite-single.js', sha256: 'a'.repeat(64), size: 1 }], 'public/engines')).rejects.toThrow('not one of the engines');
    const w = spawn(process.execPath, ['dist/reference-worker.mjs', '--server', 'http://example.com']);
    expect(await new Promise(r => w.on('close', r))).toBe(1);
  });
});
