import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { admin, goodOutput, protocolWorker, START } from './client.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

const LEASE_S = 3;
const FEN2 = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, build = '', oddBuild = '';
let made: string[] = [];

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8800, { ...SECRETS, ENVIRONMENT: 'development', LEASE_SECONDS: String(LEASE_S), REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
  build = await a.approvedBuild('exact');
  oddBuild = await a.approvedBuild('inexact', 'no');
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });
// Each test starts with an empty queue.
afterEach(async () => { for (const id of made.splice(0)) await a.call(`/experiments/${id}/cancel`, undefined, 'POST'); });

const experiment = async (o: Parameters<typeof a.experiment>[1] = {}, b = build) => { const id = await a.experiment(b, o); made.push(id); return id; };
const worker = (b = build) => protocolWorker(srv.url, b);
const jobState = async (id: string) => (await a.call(`/jobs/${id}`)).body;

describe('starting experiments', () => {
  it('creates one job per distinct input and replica, once, even when started twice at the same moment', async () => {
    const id = await experiment({ start: false, positions: [START, FEN2, START], replicas: 2 });
    const [x, y] = await Promise.all([a.call(`/experiments/${id}/start`, undefined, 'POST'), a.call(`/experiments/${id}/start`, undefined, 'POST')]);
    expect([x.status, y.status]).toEqual([200, 200]);
    expect((await a.results(id)).jobs).toEqual({ available: 4 });
  });
  it('refuses a draft, self-play, too many jobs and a visitor', async () => {
    const draft = (await a.call('/experiments', { kind: 'analysis', name: 'd' })).body.id;
    expect((await a.call(`/experiments/${draft}/start`, undefined, 'POST')).body.error.code).toBe('illegal_transition');
    const match = (await a.call('/experiments', { kind: 'selfplay', name: 's', games: 2, engines: [{ buildId: build, limit: { type: 'nodes', value: 1 } }] })).body.id;
    expect((await a.call(`/experiments/${match}/start`, undefined, 'POST')).body.error.code).toBe('not_supported');
    const many = Array.from({ length: 100 }, (_, i) => START.replace('0 1', `0 ${i + 1}`));
    const big = (await a.call('/experiments', { kind: 'analysis', name: 'big', positions: many, replicas: 3, engines: [{ buildId: build, limit: { type: 'nodes', value: 1 } }, { buildId: oddBuild, limit: { type: 'nodes', value: 1 } }] })).body.id;
    expect((await a.call(`/experiments/${big}/start`, undefined, 'POST')).status).toBe(422);
    const res = await fetch(`${srv.url}/api/experiments/${draft}/start`, { method: 'POST', headers: { origin: srv.url } });
    expect(res.status).toBe(401);
  });
  it('starts the largest allowed experiment in one request', async () => {
    const many = Array.from({ length: 100 }, (_, i) => START.replace('0 1', `0 ${i + 1}`));
    const id = await experiment({ positions: many, replicas: 3, start: false });
    const second = (await a.call('/experiments', { kind: 'analysis', name: 'two', positions: many, replicas: 3, engines: [{ buildId: build, limit: { type: 'nodes', value: 2 } }] })).body.id;
    made.push(second);
    expect((await a.call(`/experiments/${id}/start`, undefined, 'POST')).body.jobs).toBe(300);
    expect((await a.call(`/experiments/${second}/start`, undefined, 'POST')).body.jobs).toBe(300);
  }, 60_000);
});

describe('claiming', () => {
  it('gives one job to exactly one of many simultaneous claimers', async () => {
    await experiment();
    const workers = await Promise.all(Array.from({ length: 8 }, () => worker()));
    const got = await Promise.all(workers.map(w => w.claim()));
    expect(got.filter(g => g.job)).toHaveLength(1);
    expect(got.find(g => !g.job)!.retryAfterMs).toBeGreaterThan(0);
  });
  it('never shares or double-books across many jobs and workers', async () => {
    await experiment({ positions: [START, FEN2, START.replace('0 1', '0 2'), START.replace('0 1', '0 3')] });
    const workers = await Promise.all([worker(), worker()]);
    const got = await Promise.all([...workers, ...workers, ...workers].map(w => w.claim()));
    const jobs = got.filter(g => g.job).map(g => g.job.id);
    expect(jobs).toHaveLength(2); // one open lease per worker
    expect(new Set(jobs).size).toBe(2);
  });
  it('sends data only, and nothing for builds the worker does not support or that are revoked', async () => {
    await experiment({ multipv: 2 });
    expect((await (await worker(oddBuild)).claim()).job).toBeNull();
    const c = await (await worker()).claim();
    expect(c.job).toMatchObject({ type: 'analysis', payload: { fen: START, multipv: 2 }, limits: { type: 'nodes', value: 20_000, wallTimeoutMs: 120_000 } });
    expect(c.job.build.files.map((f: any) => Object.keys(f).sort())).toContainEqual(['path', 'role', 'sha256', 'size']);
    const doomed = await a.approvedBuild('to revoke');
    await experiment({}, doomed);
    await a.call(`/builds/${doomed}/revoke`, undefined, 'POST');
    expect((await (await worker(doomed)).claim()).job).toBeNull();
  });
  it('requires a known, unexpired token', async () => {
    const w = await worker();
    const good = w.token;
    w.token = '';
    expect((await w.post('claim', { buildsSupported: [build] })).status).toBe(401);
    w.token = 'a'.repeat(64);
    expect((await w.post('claim', { buildsSupported: [build] })).status).toBe(401);
    w.token = good;
    const renewed = await w.post('renew', {});
    expect(renewed.body.workerId).toBe(w.id);
    expect((await w.post('heartbeat', {})).status).toBe(401); // the old token stopped working
    w.token = renewed.body.token;
    expect((await w.post('heartbeat', {})).status).toBe(200);
    sql(dir, `UPDATE workers SET token_expires_at=1 WHERE id='${w.id}'`);
    expect((await w.post('heartbeat', {})).body.error.code).toBe('token_expired');
  });
});

describe('submitting', () => {
  it('accepts a good result once, replays an identical repeat and refuses a different one', async () => {
    const exp = await experiment();
    const w = await worker();
    const c = await w.claim();
    const first = await w.submit(c);
    expect(first.body).toMatchObject({ status: 'accepted', duplicate: false });
    expect((await w.submit(c)).body).toMatchObject({ resultId: first.body.resultId, duplicate: true });
    expect((await w.submit(c, goodOutput('d2d4'))).body.error.code).toBe('submission_mismatch');
    expect(await jobState(c.job.id)).toMatchObject({ state: 'completed', failures: 0 });
    expect(await a.status(exp)).toBe('completed');
    const r = await a.results(exp);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ status: 'accepted', verification: 'structural', bestMove: { uci: 'e2e4', san: 'e4' } });
    expect(JSON.stringify(r)).not.toContain(w.id);
  });
  it('stores one result when the same submission arrives several times at once', async () => {
    const exp = await experiment();
    const w = await worker();
    const c = await w.claim();
    const all = await Promise.all([w.submit(c), w.submit(c), w.submit(c)]);
    expect(all.map(r => r.status)).toEqual([200, 200, 200]);
    expect(new Set(all.map(r => r.body.resultId)).size).toBe(1);
    expect((await a.results(exp)).items).toHaveLength(1);
  });
  it('refuses another worker, a wrong lease token, a wrong input hash and a wrong output hash', async () => {
    await experiment();
    const [owner, thief] = await Promise.all([worker(), worker()]);
    const c = await owner.claim();
    expect((await thief.submit(c)).body.error.code).toBe('not_your_job');
    const body = await owner.submitBody(c);
    expect((await thief.post(`${owner.id}/submit`, body, { 'x-lease-token': c.lease.token })).body.error.code).toBe('not_your_job');
    expect((await owner.post(`${owner.id}/submit`, body, { 'x-lease-token': 'f'.repeat(64) })).body.error.code).toBe('not_your_job');
    expect((await owner.submit(c, undefined, { jobId: 'job_0000' })).body.error.code).toBe('not_your_job');
    expect((await owner.submit(c, undefined, { payloadHash: '0'.repeat(64) })).body.error.code).toBe('not_your_job');
    expect((await owner.submit(c, undefined, { outputHash: '0'.repeat(64) })).status).toBe(422);
    expect((await owner.submit(c, undefined, { verification: 'admin_reproduced' })).status).toBe(422);
    expect((await owner.submit(c)).body.status).toBe('accepted'); // none of that used up the lease
  });
  it.each([
    ['an illegal best move', goodOutput('e2e5'), /not legal/],
    ['an illegal move later in a line', { bestMove: 'e2e4', completion: 'complete', rawLines: ['info depth 2 score cp 1 pv e2e4 e2e4', 'bestmove e2e4'] }, /illegal move/],
    ['an unfinished search', { ...goodOutput(), completion: 'timeout' }, /did not complete/],
    ['no scored line', { bestMove: 'e2e4', completion: 'complete', rawLines: ['bestmove e2e4'] }, /no line with a score/],
    ['a best move that differs from the engine output', { ...goodOutput(), bestMove: 'd2d4' }, /differs/],
    ['more lines than requested', { bestMove: 'e2e4', completion: 'complete', rawLines: ['info depth 1 multipv 2 score cp 1 pv e2e4', 'bestmove e2e4'] }, /more lines/],
  ])('rejects %s and puts the job back', async (_, output, reason) => {
    const exp = await experiment();
    const w = await worker();
    const c = await w.claim();
    const r = await w.submit(c, output);
    expect(r.body.status).toBe('rejected');
    expect(r.body.reason).toMatch(reason);
    expect(await jobState(c.job.id)).toMatchObject({ state: 'available', failures: 1 });
    expect((await w.claim()).job).toBeNull(); // not offered back to the same worker
    expect((await (await fetch(`${srv.url}/api/experiments/${exp}/results`)).json() as any).items).toHaveLength(0); // hidden from visitors
    expect((await a.results(exp)).items[0]).toMatchObject({ status: 'rejected', bestMove: null, lines: [], verification: 'none' });
  });
  it('fails the job and the experiment after three rejections', async () => {
    const exp = await experiment();
    let jobId = '';
    for (let i = 0; i < 3; i++) { const w = await worker(); const c = await w.claim(); jobId = c.job.id; await w.submit(c, goodOutput('e2e5')); }
    expect(await jobState(jobId)).toMatchObject({ state: 'failed', failures: 3, attempts: 3 });
    expect(await a.status(exp)).toBe('failed');
  });
  it('blocks a worker after five rejections', async () => {
    await experiment({ positions: Array.from({ length: 6 }, (_, i) => START.replace('0 1', `0 ${i + 10}`)) });
    const w = await worker();
    for (let i = 0; i < 5; i++) expect((await w.submit(await w.claim(), goodOutput('e2e5'))).body.status).toBe('rejected');
    expect((await w.post('claim', { buildsSupported: [build] })).status).toBe(403);
  });
  it('refuses a body over 256 KB and lines that are not UCI output', async () => {
    await experiment();
    const w = await worker();
    const c = await w.claim();
    const huge = { ...goodOutput(), rawLines: Array.from({ length: 200 }, () => `info ${'x'.repeat(1500)}`) };
    expect((await w.submit(c, huge)).status).toBe(413);
    expect((await w.submit(c, { ...goodOutput(), rawLines: ['rm -rf /', 'bestmove e2e4'] })).status).toBe(422);
  });
});

describe('leases', () => {
  it('expires a silent lease, refuses its late result and gives the job to someone else', async () => {
    await experiment();
    const slow = await worker();
    const c = await slow.claim();
    await sleep(LEASE_S * 1000 + 400);
    expect((await slow.submit(c)).status).toBe(410); // even before anyone else claimed it
    const next = await worker();
    const c2 = await next.claim();
    expect(c2.job.id).toBe(c.job.id);
    expect(c2.job.attempt).toBe(2);
    expect((await slow.submit(c)).status).toBe(410);
    expect((await next.submit(c2)).body.status).toBe('accepted');
  }, 20_000);
  it('keeps a lease alive while progress arrives', async () => {
    await experiment();
    const w = await worker();
    const c = await w.claim();
    for (let i = 0; i < 3; i++) { await sleep(LEASE_S * 500); expect((await w.progress(c)).body.cancel).toBe(false); }
    expect((await jobState(c.job.id)).state).toBe('running');
    expect((await w.submit(c)).body.status).toBe('accepted');
  }, 20_000);
  it('is reclaimed by the scheduled task, and fails the job when attempts run out', async () => {
    const exp = await experiment();
    let jobId = '';
    for (let i = 0; i < 3; i++) {
      jobId = (await (await worker()).claim()).job.id;
      await sleep(LEASE_S * 1000 + 400);
      expect((await fetch(`${srv.url}/cdn-cgi/handler/scheduled`)).status).toBe(200);
    }
    expect(await jobState(jobId)).toMatchObject({ state: 'failed', failures: 3 });
    expect(await a.status(exp)).toBe('failed');
  }, 40_000);
  it('does not count a volunteer stopping, but does count an engine error', async () => {
    await experiment();
    const stopper = await worker();
    const c = await stopper.claim();
    expect((await stopper.release(c, 'stopped')).status).toBe(200);
    expect(await jobState(c.job.id)).toMatchObject({ state: 'available', failures: 0 });
    expect((await stopper.release(c, 'stopped')).status).toBe(409);
    const broken = await worker();
    const c2 = await broken.claim();
    await broken.release(c2, 'engine_error');
    expect(await jobState(c.job.id)).toMatchObject({ state: 'available', failures: 1 });
    expect((await broken.claim()).job).toBeNull();
    expect((await stopper.claim()).job.id).toBe(c.job.id);
  });
});

describe('cancelling', () => {
  it('stops an experiment mid-lease', async () => {
    const exp = await experiment({ positions: [START, FEN2] });
    const w = await worker();
    const c = await w.claim();
    expect((await a.call(`/experiments/${exp}/cancel`, undefined, 'POST')).body.status).toBe('cancelled');
    expect((await a.call(`/experiments/${exp}/cancel`, undefined, 'POST')).status).toBe(200);
    expect((await w.progress(c)).body.cancel).toBe(true);
    expect((await w.submit(c)).body.error.code).toBe('cancelled');
    expect((await a.results(exp)).jobs).toEqual({ cancelled: 2 });
    expect((await w.claim()).job).toBeNull();
  });
  it('cancels one job and lets the rest finish the experiment', async () => {
    const exp = await experiment({ positions: [START, FEN2] });
    const w = await worker();
    const c = await w.claim();
    expect((await a.call(`/jobs/${c.job.id}/cancel`, undefined, 'POST')).body.state).toBe('cancelled');
    const c2 = await w.claim();
    await w.submit(c2, c2.job.payload.fen === START ? goodOutput() : goodOutput('f8c5'));
    expect(await a.status(exp)).toBe('completed');
    expect((await a.call(`/jobs/${c2.job.id}/cancel`, undefined, 'POST')).status).toBe(409);
  });
});

describe('replicas', () => {
  const two = async (second: ReturnType<typeof goodOutput>, b = build) => {
    const exp = await experiment({ replicas: 2 }, b);
    const x = await worker(b);
    const cx = await x.claim();
    await x.submit(cx);
    expect((await x.claim()).job).toBeNull(); // the same worker never computes both
    const y = await worker(b);
    await y.submit(await y.claim(), second);
    return (await a.results(exp)).items.map((r: any) => [r.status, r.verification]);
  };
  it('marks identical independent results as matching', async () => expect(await two(goodOutput())).toEqual([['accepted', 'replicated_match'], ['accepted', 'replicated_match']]));
  it('flags differing results without rejecting them', async () => expect(await two(goodOutput('e2e4', 99))).toEqual([['accepted', 'replicated_mismatch'], ['accepted', 'replicated_mismatch']]));
  it('does not compare a build that is not exactly repeatable', async () => expect(await two(goodOutput('d2d4'), oddBuild)).toEqual([['accepted', 'structural'], ['accepted', 'structural']]));
});

describe('database guards', () => {
  it('refuses an illegal state change even from direct SQL', async () => {
    await experiment();
    const c = await (await worker()).claim();
    expect(() => sql(dir, `UPDATE jobs SET state='completed' WHERE id='${c.job.id}'`)).toThrow();
    expect((await jobState(c.job.id)).state).toBe('leased');
  });
});

describe('upgrading a schema version 2 database', () => {
  it('keeps the records and moves the schema from 1 to 3', async () => {
    const state = newState(), old = mkdtempSync(join(tmpdir(), 'ucrn-v1-'));
    try {
      mkdirSync(join(old, 'migrations'));
      copyFileSync('migrations/0001_registry.sql', join(old, 'migrations/0001_registry.sql'));
      writeFileSync(join(old, 'wrangler.jsonc'), JSON.stringify({ name: 'ucrn', compatibility_date: '2026-11-01', d1_databases: [{ binding: 'DB', database_name: 'ucrn', database_id: '00000000-0000-0000-0000-000000000000', migrations_dir: 'migrations' }] }));
      execFileSync(resolve('node_modules/.bin/wrangler'), ['d1', 'migrations', 'apply', 'ucrn', '--local', '--persist-to', state, '--config', join(old, 'wrangler.jsonc')], { env: { ...process.env, CI: 'true' }, stdio: 'pipe' });
      sql(state, "INSERT INTO engines(id,name,category,license,created_at) VALUES('eng_1','Kept','nnue','GPL-3.0',1)");
      expect(sql(state, 'SELECT version FROM schema_meta')[0].results).toEqual([{ version: 1 }]);
      migrate(state);
      expect(sql(state, 'SELECT version FROM schema_meta')[0].results).toEqual([{ version: 17 }]);
      expect(sql(state, 'SELECT name FROM engines')[0].results).toEqual([{ name: 'Kept' }]);
    } finally { remove(state); rmSync(old, { recursive: true, force: true }); }
  }, 60_000);
});
