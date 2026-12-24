// Computing power: several jobs at once in one worker, and experiments that ask for more threads and hash memory.
// The engine in the process-level test is the stand-in program (tests/fixtures/fake-uci.mjs), not a chess engine; real Stockfish runs in tests/e2e-compute.mjs.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, goodOutput, START } from './client.ts';
import { readBinary } from '../src/cli/native-engine.ts';
import { UciEngine, type Transport } from '../src/engine/uci-engine.ts';
import { canonicalJson, sha256Hex } from '../src/shared/canonical.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const D4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
const C4 = 'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1';
// White to move, so the stand-in's one answer, e2e4, is legal in each of these.
const W1 = 'rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 2 2';
const W2 = 'r1bqkbnr/pppppppp/2n5/8/8/2N5/PPPPPPPP/R1BQKBNR w KQkq - 2 2';
const W3 = 'rnbqkbnr/1ppppppp/p7/8/8/P7/1PPPPPPP/RNBQKBNR w KQkq - 0 2';
const TRACE = '/tmp/ucrn-fake-uci-trace.log';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, tmp: string;
const fake = readFileSync(new URL('./fixtures/fake-uci.mjs', import.meta.url), 'utf8').replace(/^#!.*\n/, '');
beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'ucrn-compute-test-'));
  dir = newState(); migrate(dir);
  srv = await start(dir, 8920, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); rmSync(tmp, { recursive: true, force: true }); rmSync(TRACE, { force: true }); });

/** A native build that is approved without a file behind it, which is enough for tests that never run it. */
async function nativeBuild(uciOptions = ['Threads', 'Hash', 'MultiPV'], file?: { sha256: string; sizeBytes: number }) {
  const eng = (await a.call('/engines', { name: `Compute ${Math.random()}`, category: 'nnue', license: 'GPL-3.0' })).body.id as string;
  const made = await a.call(`/engines/${eng}/versions`, { version: '1', build: { label: 'native', environment: 'native', platforms: 'linux x64', provenance: 'test fixture', status: 'registered',
    files: [{ path: 'engine', role: 'binary', sizeBytes: file?.sizeBytes ?? 4096, sha256: file?.sha256 ?? [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('') }] } });
  const id = made.body.buildId as string;
  const ok = await a.call(`/builds/${id}/approve`, { idName: 'FakeUCI 1', uciOptions, capabilities: { multipv: true, searchmoves: true, wdl: false, limits: ['nodes'], repeatable: 'exact' } });
  expect(ok.body.status).toBe('approved');
  return id;
}
const start_ = (id: string) => a.call(`/experiments/${id}/start`, undefined, 'POST');
async function experiment(buildId: string, over: Record<string, unknown> = {}, nodes = 20_000) {
  const made = await a.call('/experiments', { kind: 'analysis', name: 'compute', engines: [{ buildId, limit: { type: 'nodes', value: nodes } }], positions: [START, E4], ...over });
  expect(made.status).toBe(201);
  return made.body.id as string;
}

/** A protocol-level worker whose registration the test controls. */
async function worker(buildId: string, caps: Record<string, unknown> = {}) {
  let token = '';
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${srv.url}/api/workers/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
    return { status: res.status, body: (await res.json()) as any };
  };
  const reg = await post('register', { kind: 'desktop', buildsSupported: [buildId], crossOriginIsolated: false, threads: 1, ...caps });
  if (reg.status !== 201) return { reg } as any;
  token = reg.body.token;
  const id = reg.body.workerId as string;
  const claim = async () => (await post('claim', { buildsSupported: [buildId] })).body;
  const submit = async (c: any, threads = 1) => {
    const output = goodOutput();
    return post(`${id}/submit`, { jobId: c.job.id, leaseId: c.lease.id, payloadHash: c.job.payloadHash, outputHash: await sha256Hex(canonicalJson(output)), output,
      environment: { userAgentFamily: 'test', threads, wallMs: 5 } }, { 'x-lease-token': c.lease.token });
  };
  const release = (c: any) => post(`${id}/release`, { jobId: c.job.id, leaseId: c.lease.id, reason: 'stopped' }, { 'x-lease-token': c.lease.token });
  return { reg, id, claim, submit, release };
}

describe('asking for threads and hash memory', () => {
  it('has defaults that every worker offers, and limits', async () => {
    const id = await experiment(await nativeBuild());
    expect((await a.call(`/experiments/${id}`)).body.config.resources).toEqual({ threads: 1, hashMb: 16 });
    const bad = (resources: object) => a.call('/experiments', { kind: 'analysis', name: 'x', engines: [], positions: [START], resources });
    expect((await bad({ threads: 9 })).status).toBe(422);
    expect((await bad({ threads: 0 })).status).toBe(422);
    expect((await bad({ hashMb: 8 })).status).toBe(422);
    expect((await bad({ hashMb: 2048 })).status).toBe(422);
    expect((await bad({ threads: 2, extra: 1 })).status).toBe(422);
    expect((await bad({ threads: 8, hashMb: 1024 })).status).toBe(201);
  });

  it('changes the configuration hash, but only when it asks for something other than the defaults', async () => {
    const build = await nativeBuild();
    const hashOf = async (resources?: object) => (await a.call(`/experiments/${await experiment(build, resources ? { resources } : {})}`)).body.configHash as string;
    const plain = await hashOf(), explicit = await hashOf({ threads: 1, hashMb: 16 }), more = await hashOf({ threads: 2, hashMb: 16 }), other = await hashOf({ threads: 1, hashMb: 64 });
    expect(explicit).toBe(plain);
    expect(new Set([plain, more, other]).size).toBe(3);
  });

  it('refuses to start on a browser build, or a build with no such option', async () => {
    const browser = await a.approvedBuild('compute browser');
    const r1 = await start_(await experiment(browser, { resources: { threads: 2, hashMb: 16 } }));
    expect(r1.status).toBe(409);
    expect(r1.body.error.code).toBe('resources_not_supported');
    const noThreads = await nativeBuild(['MultiPV', 'Hash']);
    const r2 = await start_(await experiment(noThreads, { resources: { threads: 2, hashMb: 16 } }));
    expect(r2.status).toBe(409);
    expect(r2.body.error.message).toMatch(/no Threads option/);
    const noHash = await nativeBuild(['MultiPV', 'Threads']);
    expect((await start_(await experiment(noHash, { resources: { threads: 1, hashMb: 64 } }))).body.error.message).toMatch(/no Hash option/);
    // The defaults ask for nothing, so they start anywhere.
    const plain = await experiment(browser);
    expect((await start_(plain)).status).toBe(200);
    await a.call(`/experiments/${plain}/cancel`, undefined, 'POST');
  });
});

describe('who may claim a job that asks for more', () => {
  it('goes only to a worker whose owner offered that much', async () => {
    const build = await nativeBuild();
    const id = await experiment(build, { resources: { threads: 2, hashMb: 64 } });
    expect((await start_(id)).status).toBe(200);
    const plain = await worker(build);
    expect((await plain.claim()).job).toBeNull();
    const threadsOnly = await worker(build, { maxThreads: 2 });
    expect((await threadsOnly.claim()).job).toBeNull();
    const hashOnly = await worker(build, { maxHashMb: 128 });
    expect((await hashOnly.claim()).job).toBeNull();
    const enough = await worker(build, { maxThreads: 4, maxHashMb: 64 });
    const c = await enough.claim();
    expect(c.job.payload).toMatchObject({ fen: expect.any(String), threads: 2, hashMb: 64 });
  });

  it('is not added to the job input when it is the default, so older jobs keep their hashes', async () => {
    const build = await nativeBuild();
    const id = await experiment(build, { positions: [START] });
    await start_(id);
    const c = await (await worker(build)).claim();
    expect(c.job.payload).toEqual({ fen: expect.any(String), multipv: 1 });
  });

  it('is not compared between replicas, because several threads do not repeat exactly', async () => {
    const build = await nativeBuild();
    const verifications = async (resources?: object) => {
      const id = await experiment(build, { positions: [START], replicas: 2, ...(resources ? { resources } : {}) });
      await start_(id);
      const caps = { maxThreads: 4, maxHashMb: 128 };
      for (let i = 0; i < 2; i++) { const w = await worker(build, caps); const c = await w.claim(); expect((await w.submit(c, (resources as any)?.threads ?? 1)).body.status).toBe('accepted'); }
      return ((await a.results(id)).items as any[]).map(r => r.verification);
    };
    expect(await verifications()).toEqual(['replicated_match', 'replicated_match']);
    const multi = await verifications({ threads: 2, hashMb: 16 });
    expect(multi).toHaveLength(2);
    expect(multi.join()).not.toMatch(/replicated/);
  });
});

describe('slots', () => {
  it('lets a worker that registered two hold two jobs, and no more', async () => {
    const build = await nativeBuild();
    const id = await experiment(build, { positions: [START, E4, D4, C4] });
    await start_(id);
    const w = await worker(build, { slots: 2 });
    const first = await w.claim(), second = await w.claim();
    expect(first.job).not.toBeNull();
    expect(second.job, JSON.stringify(second)).toBeTruthy();
    expect(second.job.id).not.toBe(first.job.id);
    expect((await w.claim()).job).toBeNull();
    await w.release(first);
    expect((await w.claim()).job).not.toBeNull(); // the freed slot is usable again
  });

  it('is one job at a time when nothing was said, as before', async () => {
    const build = await nativeBuild();
    await start_(await experiment(build, { positions: [START, E4] }));
    const w = await worker(build);
    expect((await w.claim()).job).not.toBeNull();
    expect((await w.claim()).job).toBeNull();
  });

  it('never gives one worker two copies of the same input, even in different slots', async () => {
    const build = await nativeBuild();
    await start_(await experiment(build, { positions: [START], replicas: 2 }));
    const greedy = await worker(build, { slots: 4 });
    expect((await greedy.claim()).job).not.toBeNull();
    expect((await greedy.claim()).job).toBeNull(); // the other replica must go to a different worker
    const other = await worker(build);
    expect((await other.claim()).job).not.toBeNull();
  });

  it('is also enforced by the database, so a coordinator bug cannot hand out more', async () => {
    const build = await nativeBuild();
    await start_(await experiment(build, { positions: [START, E4, D4, C4, W1, W2] }));
    const freeJob = () => sql(dir, `SELECT id FROM jobs WHERE state='available' AND build_id='${build}' AND current_lease_id IS NULL AND id NOT IN (SELECT job_id FROM job_leases) LIMIT 1`)[0].results[0].id as string;
    const lease = (workerId: string, n: string) => sql(dir, `INSERT INTO job_leases(id,job_id,worker_id,attempt,token_hash,leased_at,expires_at) VALUES('lse_${n}','${freeJob()}','${workerId}',1,'h',1,2)`);
    const one = await worker(build);
    expect((await one.claim()).job).toBeTruthy();
    expect(() => lease(one.id, 'extra1')).toThrow(); // one slot, already used
    const two = await worker(build, { slots: 2 });
    expect((await two.claim()).job).toBeTruthy();
    expect(() => lease(two.id, 'second')).not.toThrow(); // its second slot
    expect(() => lease(two.id, 'third')).toThrow(); // there is no third
  }, 60_000);

  it('is limited to 8, and the other registration fields are checked', async () => {
    const build = await nativeBuild();
    expect((await worker(build, { slots: 9 })).reg.status).toBe(422);
    expect((await worker(build, { slots: 0 })).reg.status).toBe(422);
    expect((await worker(build, { maxThreads: 9 })).reg.status).toBe(422);
    expect((await worker(build, { maxHashMb: 4 })).reg.status).toBe(422);
    expect((await worker(build, { maxHashMb: 4096 })).reg.status).toBe(422);
    expect((await worker(build, { slots: 8, maxThreads: 8, maxHashMb: 1024 })).reg.status).toBe(201);
  });
});

describe('UciEngine.configure', () => {
  /** An engine over a transport that answers at once. `options` are the "option name ..." lines it advertises. */
  async function engine(options: string[]) {
    const sent: string[] = [];
    let onLine: (l: string) => void = () => {};
    const t: Transport = {
      post(c) { sent.push(c); if (c === 'uci') { options.forEach(o => onLine(o)); onLine('id name Test'); onLine('uciok'); } else if (c === 'isready') onLine('readyok'); },
      listen(l) { onLine = l; }, terminate() {},
    };
    const e = new UciEngine(t);
    await e.init();
    sent.length = 0;
    return { e, sent };
  }
  const both = ['option name Threads type spin default 1 min 1 max 4', 'option name Hash type spin default 16 min 1 max 1024'];

  it('sends what changed, once, and waits until the engine is ready', async () => {
    const { e, sent } = await engine(both);
    await e.configure([['Threads', 2, 1], ['Hash', 64, 16]]);
    expect(sent).toEqual(['isready', 'setoption name Threads value 2', 'setoption name Hash value 64', 'isready']);
    sent.length = 0;
    await e.configure([['Threads', 2, 1], ['Hash', 64, 16]]);
    expect(sent).toEqual([]);
    await e.configure([['Threads', 1, 1], ['Hash', 64, 16]]);
    expect(sent).toEqual(['isready', 'setoption name Threads value 1', 'isready']);
  });

  it('refuses a value outside what the build allows, rather than searching with something else', async () => {
    const { e } = await engine(both);
    await expect(e.configure([['Threads', 5, 1]])).rejects.toThrow(/above this build's maximum of 4/);
    await expect(e.configure([['Hash', 0, 16]])).rejects.toThrow(/below this build's minimum of 1/);
  });

  it('refuses an option the build lacks, unless that is the normal value anyway', async () => {
    const { e, sent } = await engine(['option name Threads type spin default 1 min 1 max 4']);
    await e.configure([['Hash', 16, 16]]); // nothing to set, and nothing different was asked
    expect(sent).toEqual([]);
    await expect(e.configure([['Hash', 64, 16]])).rejects.toThrow(/no Hash option/);
  });

  it('refuses an option that is not a number', async () => {
    const { e } = await engine(['option name Threads type string default x']);
    await expect(e.configure([['Threads', 2, 1]])).rejects.toThrow(/not a number option/);
  });
});

describe('the command-line worker', () => {
  function engineFile(name: string): string {
    const path = join(tmp, name);
    writeFileSync(path, `#!${process.execPath}\n${fake}\n// ${name}\n`);
    chmodSync(path, 0o755);
    return path;
  }
  const cli = (args: string[]) => new Promise<{ code: number | null; out: string }>(resolve => {
    const child = spawn(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, ...args]);
    let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
    const t = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('close', code => { clearTimeout(t); resolve({ code, out }); });
  });

  it('checks the new options', async () => {
    for (const bad of [['--slots', '0'], ['--slots', '9'], ['--slots', 'two'], ['--max-threads', '9'], ['--max-hash', '8'], ['--max-hash', '2048']]) {
      const r = await cli(bad);
      expect(r.code, bad.join(' ')).toBe(1);
      expect(r.out).toMatch(/must be a whole number from/);
    }
  });

  it('runs jobs in two engine processes at once, with the threads and hash the experiment asked for', async () => {
    const path = engineFile('lanes');
    const bin = await readBinary(path);
    const build = await nativeBuild(['Threads', 'Hash', 'MultiPV'], bin);
    // Four searches of about three seconds each.
    const id = await experiment(build, { positions: [START, W1, W2, W3], resources: { threads: 2, hashMb: 64 } }, 3_000_000);
    expect((await start_(id)).status).toBe(200);
    writeFileSync(TRACE, '');
    const r = await cli(['--native', path, '--no-confine', '--slots', '2', '--max-threads', '2', '--max-hash', '64', '--drain']); // the stand-in logs a trace file, which confinement rightly forbids
    expect(r.code).toBe(0);
    expect(r.out).toContain('2 jobs at once');
    expect(r.out).toMatch(/Done\. 4 accepted, 0 rejected/);

    // Every search ran with 2 threads and 64 MB: the stand-in adds 1000 for a thread count and 2000 for a hash other than the defaults.
    const results = (await a.results(id)).items as any[];
    expect(results).toHaveLength(4);
    for (const x of results) {
      expect(x.status).toBe('accepted');
      expect(x.lines[0].fromWhite.score).toEqual({ type: 'cp', value: 3000 });
      expect(x.environment.threads).toBe(2);
    }

    // Two processes, and at least one pair of their searches overlapped in time.
    const spans = new Map<string, { start: number; end: number }[]>();
    const open = new Map<string, number>();
    for (const line of readFileSync(TRACE, 'utf8').trim().split('\n')) {
      const [what, pid, at] = line.split(' ') as [string, string, string];
      if (what === 'start') open.set(pid, Number(at));
      else spans.set(pid, [...(spans.get(pid) ?? []), { start: open.get(pid)!, end: Number(at) }]);
    }
    expect(spans.size).toBe(2);
    const [p, q] = [...spans.values()] as [{ start: number; end: number }[], { start: number; end: number }[]];
    const overlap = Math.max(0, ...p.flatMap(x => q.map(y => Math.min(x.end, y.end) - Math.max(x.start, y.start))));
    expect(overlap).toBeGreaterThan(500);
    expect([...spans.values()].flat()).toHaveLength(4);
  }, 120_000);

  it('does not take a job that asks for more than it allowed', async () => {
    const path = engineFile('modest');
    const build = await nativeBuild(['Threads', 'Hash', 'MultiPV'], await readBinary(path));
    const id = await experiment(build, { positions: [START], resources: { threads: 4, hashMb: 16 } });
    await start_(id);
    writeFileSync(TRACE, '');
    const r = await cli(['--native', path, '--max-threads', '2', '--drain']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Done\. 0 accepted/);
    expect(existsSync(TRACE) ? readFileSync(TRACE, 'utf8').includes('start') : false).toBe(false);
    expect(((await a.results(id)).items as any[]).length).toBe(0);
  }, 60_000);
});
