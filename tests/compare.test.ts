// A comparison through the real server, with hand-written engine answers so each outcome is known in advance.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, goodOutput, protocolWorker, START } from './client.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, b1 = '', b2 = '';
beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8870, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
  b1 = await a.approvedBuild('one'); b2 = await a.approvedBuild('two');
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

const compare = async (limits = [1000, 1000], positions = [START]) => {
  const made = await a.call('/experiments', { kind: 'analysis', name: 'cmp', compare: true, positions, engines: [b1, b2].map((buildId, i) => ({ buildId, limit: { type: 'nodes', value: limits[i] } })) });
  expect(made.body.status).toBe('configured');
  expect((await a.call(`/experiments/${made.body.id}/start`, undefined, 'POST')).status).toBe(200);
  return made.body.id as string;
};
/** Answers every job a worker can claim. `choose(side)` is the move that engine picks in the first search. */
async function play(choose: (side: number) => string, types = ['analysis', 'game', 'restricted']) {
  const done: any[] = [];
  for (let i = 0; i < 60; i++) {
    const w = await protocolWorker(srv.url, b1);
    const c = (await w.post('claim', { buildsSupported: [b1, b2], jobTypes: types })).body;
    if (!c.job) break;
    const p = c.job.payload;
    done.push(p);
    const r = await w.submit(c, goodOutput(p.move ?? choose(p.side), 20));
    expect(r.body.status, JSON.stringify([p, r.body])).toBe('accepted');
  }
  return done;
}

describe('comparing two engines', () => {
  it('makes the restricted searches only after both engines have chosen, and for the moves they chose', async () => {
    const id = await compare();
    const jobs = (await a.results(id)).jobs;
    expect(jobs).toEqual({ available: 6, queued: 4 }); // per engine: main, two smaller budgets; waiting: own and other
    const done = await play(side => (side === 0 ? 'e2e4' : 'd2d4'));
    const restricted = done.filter(p => p.move).map(p => [p.side, p.role, p.move]).sort();
    expect(restricted).toEqual([[0, 'other', 'd2d4'], [0, 'own', 'e2e4'], [1, 'other', 'e2e4'], [1, 'own', 'd2d4']]);
    // restricted searches wait for both main searches; the smaller budgets may come before or after them
    expect(done.filter((p, i) => p.role === 'main' && i < done.findIndex(p => p.move)).length).toBe(2);
    expect(await a.status(id)).toBe('completed');
    const d = (await a.call(`/experiments/${id}/disagreements`)).body;
    expect(d.scorer).toMatchObject({ version: 'ds-1' });
    expect(d.items).toHaveLength(1);
    expect(d.items[0]).toMatchObject({ status: 'compared', result: { components: { move: 1, regret: 0 }, sharedPlies: 0 } });
    expect(d.items[0].result.regrets.map((r: any) => r.loss)).toEqual([0, 0]);
  });
  it('skips the restricted searches when the engines agree', async () => {
    const id = await compare();
    const done = await play(() => 'e2e4');
    expect(done.filter(p => p.move)).toEqual([]);
    expect(await a.status(id)).toBe('completed');
    expect((await a.results(id)).jobs).toEqual({ completed: 6 });
    const item = (await a.call(`/experiments/${id}/disagreements`)).body.items[0];
    expect(item.result.components).toMatchObject({ move: 0, regret: 0 });
  });
  it('gives restricted searches only to workers that ask for them, and rejects an answer that ignores the restriction', async () => {
    const id = await compare();
    await play(side => (side === 0 ? 'e2e4' : 'd2d4'), ['analysis']);
    expect((await a.results(id)).jobs).toEqual({ completed: 6, available: 4 });
    const w = await protocolWorker(srv.url, b1);
    const c = (await w.post('claim', { buildsSupported: [b1, b2], jobTypes: ['analysis', 'restricted'] })).body;
    const wrong = c.job.payload.move === 'e2e4' ? 'd2d4' : 'e2e4';
    expect((await w.submit(c, goodOutput(wrong))).body.status).toBe('rejected');
    await a.call(`/experiments/${id}/cancel`, undefined, 'POST');
  });
  it('shows a cancelled first search as incomplete instead of scoring it, and drops the waiting searches', async () => {
    const id = await compare();
    const main = (side: number) => sql(dir, `SELECT id FROM jobs WHERE experiment_id='${id}' AND json_extract(payload,'$.role')='main' AND json_extract(payload,'$.side')=${side}`)[0].results[0].id;
    expect((await a.call(`/jobs/${main(0)}/cancel`, undefined, 'POST')).status).toBe(200);
    await play(() => 'e2e4', ['analysis']);
    const jobs = (await a.results(id)).jobs;
    expect(jobs.queued).toBeUndefined(); // the four waiting searches were dropped, not left to hang
    expect(await a.status(id)).toBe('completed');
    const item = (await a.call(`/experiments/${id}/disagreements`)).body.items[0];
    expect(item).toMatchObject({ status: 'incomplete', result: null });
  });
  it('refuses what cannot be compared', async () => {
    const one = await a.call('/experiments', { kind: 'analysis', name: 'x', compare: true, positions: [START], engines: [{ buildId: b1, limit: { type: 'nodes', value: 100 } }] });
    expect(one.body.missing).toContain('exactly two engine entries');
    const same = await a.call('/experiments', { kind: 'analysis', name: 'x', compare: true, positions: [START], engines: [b1, b1].map(buildId => ({ buildId, limit: { type: 'nodes', value: 100 } })) });
    expect(same.body.missing).toContain('two engine entries that differ in build or limit');
    const match = await a.call('/experiments', { kind: 'match', name: 'x', compare: true, games: 2, engines: [b1, b2].map(buildId => ({ buildId, limit: { type: 'nodes', value: 100 } })) });
    expect(match.body.status).toBe('draft');
    const plain = await a.call('/experiments', { kind: 'analysis', name: 'plain', positions: [START], engines: [{ buildId: b1, limit: { type: 'nodes', value: 100 } }] });
    expect((await a.call(`/experiments/${plain.body.id}/disagreements`)).status).toBe(404);
    const mated = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    const bad = await a.call('/experiments', { kind: 'analysis', name: 'x', compare: true, positions: [mated], engines: [b1, b2].map(buildId => ({ buildId, limit: { type: 'nodes', value: 100 } })) });
    expect((await a.call(`/experiments/${bad.body.id}/start`, undefined, 'POST')).status).toBe(422);
  });
});
