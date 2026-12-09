// The protocol loop against a scripted server, for conditions a real server is slow to produce.
import { describe, expect, it } from 'vitest';
import { PauseControl, runContributor, TemporaryLoadError, trimOutput, type Identity, type WorkerEvent } from '../src/engine/contributor.ts';
import { canonicalJson, sha256Hex } from '../src/shared/canonical.ts';

const job = { id: 'job_1', type: 'analysis', build: { id: 'bld_1', files: [] }, payload: { fen: 'x', multipv: 1 }, limits: { type: 'nodes', value: 10, wallTimeoutMs: 1000 }, payloadHash: 'h' };
const lease = { id: 'lse_1', token: 't', expiresAt: Date.now() + 90_000 };
const engine = () => ({ dead: '', dispose() {}, configure: async () => {}, analyse: async () => ({ bestMove: 'e2e4', completion: 'complete', rawLines: ['bestmove e2e4'], wallMs: 1 }) }) as any;

function scripted(replies: Record<string, [number, unknown][]>) {
  const calls: { path: string; body: any; auth: string }[] = [];
  const fetch = (async (url: string, init: any) => {
    const path = url.replace(/.*\/api\/workers\//, '').replace(/^wkr_\d\//, '');
    calls.push({ path, body: JSON.parse(init.body), auth: init.headers.authorization ?? '' });
    const [status, body] = replies[path]?.shift() ?? [200, { job: null }];
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}
async function run(replies: Record<string, [number, unknown][]>, o: Partial<Parameters<typeof runContributor>[0]> = {}) {
  const s = scripted(replies), events: WorkerEvent[] = [];
  const totals = await runContributor({ server: 'http://x/', kind: 'desktop', buildIds: ['bld_1'], loadEngine: async () => engine(), drain: true,
    environment: { userAgentFamily: 't', threads: 1, crossOriginIsolated: false }, signal: new AbortController().signal, onEvent: e => events.push(e), fetch: s.fetch, ...o });
  return { ...s, events, totals };
}
const reg = (n: number, ms = 3_600_000): [number, unknown] => [201, { workerId: `wkr_${n}`, token: `tok${n}`, expiresAt: Date.now() + ms }];
const failure = (status: number, code: string): [number, unknown] => [status, { error: { code, message: code } }];

describe('contributor loop', () => {
  it('resends an identical result after a server failure', async () => {
    const r = await run({ register: [reg(1)], claim: [[200, { job, lease }]], submit: [failure(503, 'storage_unavailable'), [200, { status: 'accepted' }]] });
    const sent = r.calls.filter(c => c.path === 'submit');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toEqual(sent[0]!.body);
    expect(sent[0]!.body.outputHash).toBe(await sha256Hex(canonicalJson(sent[0]!.body.output)));
    expect(r.totals).toEqual({ accepted: 1, rejected: 0 });
  }, 15_000);
  it('does not resend a result the server refused for good', async () => {
    const r = await run({ register: [reg(1)], claim: [[200, { job, lease }]], submit: [failure(410, 'lease_expired')] });
    expect(r.calls.filter(c => c.path === 'submit')).toHaveLength(1);
    expect(r.events).toContainEqual({ type: 'abandoned', jobId: 'job_1', why: 'lease_expired' });
  }, 15_000);
  it('registers again when its token has expired, and renews one that is close to expiry', async () => {
    const expired = await run({ register: [reg(1), reg(2)], claim: [failure(401, 'token_expired')] });
    expect(expired.calls.map(c => c.path)).toEqual(['register', 'claim', 'register', 'claim']);
    expect(expired.calls[2]!.auth).toBe('');
    const old = await run({ register: [reg(1, 60_000)], claim: [[200, { job, lease }]], submit: [[200, { status: 'accepted' }]], renew: [[200, { workerId: 'wkr_1', token: 'new', expiresAt: Date.now() + 3_600_000 }]] });
    expect(old.calls.map(c => c.path)).toEqual(['register', 'claim', 'submit', 'renew', 'claim']);
    expect(old.calls.at(-1)!.auth).toBe('Bearer new');
  }, 15_000);
  it('stops when blocked', async () => {
    await expect(run({ register: [reg(1)], claim: [failure(403, 'forbidden')] })).rejects.toThrow('forbidden');
  });
  it('returns a job it cannot run and stops offering that build', async () => {
    const r = await run({ register: [reg(1)], claim: [[200, { job, lease }]], release: [[200, {}]] }, { loadEngine: async () => { throw new Error('bad\nhash'); } });
    expect(r.calls.find(c => c.path === 'release')!.body).toMatchObject({ reason: 'unsupported', detail: 'bad hash' });
    expect(r.calls.filter(c => c.path === 'claim')).toHaveLength(1);
  });
  it('reuses a stored identity instead of registering a second worker', async () => {
    let stored: Identity | null = { workerId: 'wkr_9', token: 'kept', expiresAt: Date.now() + 3_600_000 };
    const identity = { load: () => stored, save: (v: Identity | null) => { stored = v; } };
    const r = await run({}, { identity });
    expect(r.calls.map(c => c.path)).toEqual(['claim']);
    expect(r.calls[0]!.auth).toBe('Bearer kept');
    const forgotten = await run({ register: [reg(1)], claim: [failure(401, 'unauthorized')] }, { identity });
    expect(forgotten.calls.map(c => c.path)).toEqual(['claim', 'register', 'claim']);
    expect(stored!.workerId).toBe('wkr_1');
  });
  it('returns the current job when paused, claims nothing while paused, and carries on when resumed', async () => {
    const control = new PauseControl();
    const slow = () => ({ dead: '', dispose() {}, configure: async () => {}, analyse: (_: unknown, o: { signal: AbortSignal }) => new Promise(resolve => {
      o.signal.addEventListener('abort', () => resolve({ bestMove: 'e2e4', completion: 'stopped', rawLines: [], wallMs: 1 }));
      setTimeout(() => control.set('user', true), 10);
    }) }) as any;
    const s = scripted({ register: [reg(1)], claim: [[200, { job, lease }]], release: [[200, {}]] });
    const done = runContributor({ server: 'http://x', kind: 'browser', buildIds: ['bld_1'], loadEngine: async () => slow(), control, drain: true, fetch: s.fetch,
      environment: { userAgentFamily: 't', threads: 1, crossOriginIsolated: true }, signal: new AbortController().signal });
    await new Promise(r => setTimeout(r, 1500));
    expect(s.calls.map(c => c.path)).toEqual(['register', 'claim', 'release']);
    expect(s.calls[2]!.body.reason).toBe('stopped');
    control.set('user', false);
    await done;
    expect(s.calls.map(c => c.path)).toEqual(['register', 'claim', 'release', 'claim']);
  }, 15_000);
  it('returns the job without a penalty when the engine cannot be downloaded', async () => {
    const stop = new AbortController();
    const r = await run({ register: [reg(1)], claim: [[200, { job, lease }]], release: [[200, {}]] },
      { signal: stop.signal, loadEngine: async () => { throw new TemporaryLoadError('offline'); }, onEvent: e => { if (e.type === 'problem') stop.abort(); } });
    expect(r.calls.find(c => c.path === 'release')!.body).toEqual({ jobId: 'job_1', leaseId: 'lse_1', reason: 'stopped' });
  });
  it('rests between jobs in proportion to the time spent searching', async () => {
    const events: WorkerEvent[] = [];
    const busy = () => ({ ...engine(), analyse: async () => { await new Promise(r => setTimeout(r, 200)); return { bestMove: 'e2e4', completion: 'complete', rawLines: ['bestmove e2e4'], wallMs: 200 }; } });
    await run({ register: [reg(1)], claim: [[200, { job, lease }]], submit: [[200, { status: 'accepted' }]] }, { loadEngine: async () => busy(), duty: () => 0.25, onEvent: e => events.push(e) });
    const rest = events.find(e => e.type === 'resting') as { waitMs: number };
    expect(rest.waitMs).toBeGreaterThan(500);
    expect(rest.waitMs).toBeLessThan(1500);
  }, 15_000);
  it('keeps the newest engine lines within the size limit', () => {
    const lines = Array.from({ length: 500 }, (_, i) => `info depth ${i} ${'a'.repeat(900)}`).concat('bestmove e2e4', 'info ' + 'b'.repeat(3000));
    const kept = trimOutput(lines);
    expect(JSON.stringify(kept).length).toBeLessThan(220_000);
    expect(kept.at(-1)).toBe('bestmove e2e4');
  });
});
