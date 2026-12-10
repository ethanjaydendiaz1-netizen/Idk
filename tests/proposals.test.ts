// Proposals through the real server: a change submitted as a fork commit, tested by a two-stage match against the main line, and
// shipped as the new main line when both stages accept H1. Games are scripted (tests/forced-games.ts); the protocol, replay,
// sequential tests, confirmation and shipping are real.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, protocolWorker } from './client.ts';
import { forcedGames } from './forced-games.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>;
let first = '', second = '', third = '', engineId = '';
const forced = forcedGames(24);
const byFen = new Map(forced.map(f => [f.fen, f]));
const SPRT = { elo0: 0, elo1: 100, alpha: 0.05, beta: 0.05 };
const SF = 'https://github.com/official-stockfish/Stockfish';
const sha = (c: string) => c.repeat(40);

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8975, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000', PROPOSALS_PER_MINUTE: '1000' });
  a = await admin(srv.url);
  first = await a.approvedBuild('first');
  second = await a.approvedBuild('second');
  third = await a.approvedBuild('third');
  engineId = (await a.call('/engines?limit=100')).body.items[0].id;
}, 90_000);
afterAll(() => { srv?.stop(); remove(dir); });

/** A public, anonymous submission from this site's own page (Origin set, no admin cookie). */
async function submit(body: object, origin = srv.url) {
  const res = await fetch(`${srv.url}/api/proposals`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin } });
  return { status: res.status, body: (await res.json()) as any };
}
const proposal = (o: object = {}) => ({ engineId, title: 'Tune futility margin', repoUrl: 'https://github.com/ada/Stockfish', commit: sha('a'), author: 'Ada', ...o });
const status = async (id: string) => (await a.call('/proposals')).body.items.find((p: any) => p.id === id);
const current = async () => (await a.call('/mainline')).body.current.find((m: any) => m.engineId === engineId);

/** A configured (not started) screening match: candidate in slot A, base in slot B. */
async function screening(candidate: string, base: string, extra: object = { confirm: { factor: 2 } }) {
  const engines = [candidate, base].map(buildId => ({ buildId, limit: { type: 'nodes', value: 1000 } }));
  const r = await a.call('/experiments', { kind: 'match', name: 'Proposal test', games: 40, seed: 5, positions: forced.slice(0, 20).map(f => f.fen), engines, sprt: SPRT, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}
async function run(id: string) {
  const s = await a.call(`/experiments/${id}/start`, undefined, 'POST');
  expect(s.status, JSON.stringify(s.body)).toBe(200);
}
/** Plays every job of whatever is running, slot A winning (or losing) every pair, until nothing is left. */
async function playAll(aWins: boolean) {
  const w = await protocolWorker(srv.url, first, { buildsSupported: [first, second, third] });
  for (;;) {
    const c = (await w.post('claim', { buildsSupported: [first, second, third], jobTypes: ['game'] })).body;
    if (!c.job) return;
    const f = byFen.get(c.job.payload.startFen)!;
    const whiteWins = c.job.payload.whiteSlot === 0 ? aWins : !aWins;
    const r = await w.submit(c, { completion: 'complete', moves: whiteWins ? [f.mate] : [...f.blunder] });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: 'accepted' });
  }
}

describe('proposals and the main line', () => {
  it('accepts proposals only once the engine has a main line, and only well-formed ones from this site', async () => {
    expect((await submit(proposal())).body.error.code).toBe('no_mainline');
    const m = await a.call('/mainline', { buildId: first, repoUrl: SF, sourceRef: 'sf_19' });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    expect(await current()).toMatchObject({ buildId: first, repoUrl: SF, sourceRef: 'sf_19', proposalId: null });

    expect((await submit(proposal({ repoUrl: 'http://github.com/ada/Stockfish' }))).status).toBe(422);
    expect((await submit(proposal({ repoUrl: 'https://evil.example/ada/Stockfish' }))).status).toBe(422);
    expect((await submit(proposal({ commit: 'abc123' }))).status).toBe(422);
    expect((await submit(proposal({ author: '<b>x</b>' }))).status).toBe(422);
    expect((await submit(proposal(), 'https://evil.example')).status).toBe(403);
    expect((await submit(proposal({ engineId: 'eng_0000' }))).status).toBe(404);
    expect((await a.call('/mainline', { buildId: first, repoUrl: SF, sourceRef: 'sf_19; rm' })).status).toBe(422);
  });

  it('ships a change that passes both stages: the candidate becomes the main line, credited to its author', async () => {
    const p = await submit(proposal({ commit: sha('B') }));
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(p.body).toMatchObject({ status: 'submitted', baseBuildId: first });
    expect((await status(p.body.id)).commit).toBe(sha('b')); // stored in lower case

    // The test must be a two-stage match of a different build of the engine against the current main line.
    const noConfirm = await screening(second, first, {});
    expect((await a.call(`/proposals/${p.body.id}/test`, { experimentId: noConfirm })).status).toBe(422);
    const wrongBase = await screening(first, second);
    expect((await a.call(`/proposals/${p.body.id}/test`, { experimentId: wrongBase })).body.error.message).toMatch(/current main line in slot B/);
    const same = await screening(first, first);
    expect((await a.call(`/proposals/${p.body.id}/test`, { experimentId: same })).body.error.message).toMatch(/different build/);

    const x = await screening(second, first);
    const linked = await a.call(`/proposals/${p.body.id}/test`, { experimentId: x });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect((await a.call(`/proposals/${p.body.id}/test`, { experimentId: x })).status).toBe(409); // once

    await run(x);
    await playAll(true); // screening, then the confirmation it starts
    const done = await status(p.body.id);
    expect(done).toMatchObject({ status: 'shipped', screeningId: x });
    expect(done.breakthroughId).toMatch(/^brk_/);
    expect(done.confirmationId).toMatch(/^exp_/);
    expect(await current()).toMatchObject({ buildId: second, repoUrl: 'https://github.com/ada/Stockfish', sourceRef: sha('b'), proposalId: p.body.id, author: 'Ada' });
    // The experiment named no author, so the breakthrough takes the proposal's.
    expect((await a.call('/breakthroughs')).body.items[0]).toMatchObject({ id: done.breakthroughId, author: 'Ada' });
    expect(sql(dir, "SELECT action FROM audit_events WHERE action='proposal.ship'")[0].results).toHaveLength(1);
  });

  it('marks a change that loses as failed and leaves the main line alone', async () => {
    const p = (await submit(proposal({ title: 'Worse idea', commit: sha('c') }))).body;
    const x = await screening(third, second);
    expect((await a.call(`/proposals/${p.id}/test`, { experimentId: x })).status).toBe(200);
    await run(x);
    await playAll(false);
    expect(await status(p.id)).toMatchObject({ status: 'failed', note: expect.stringMatching(/screening match did not pass/) });
    expect((await current()).buildId).toBe(second);
  });

  it('does not ship a change tested against a main line that moved on meanwhile: it needs rebasing', async () => {
    const p1 = (await submit(proposal({ title: 'Change one', commit: sha('d') }))).body;
    const p2 = (await submit(proposal({ title: 'Change two', commit: sha('e') }))).body;
    const x1 = await screening(third, second), x2 = await screening(first, second);
    expect((await a.call(`/proposals/${p1.id}/test`, { experimentId: x1 })).status).toBe(200);
    expect((await a.call(`/proposals/${p2.id}/test`, { experimentId: x2 })).status).toBe(200);
    await run(x1); await playAll(true);
    expect((await status(p1.id)).status).toBe('shipped');
    expect((await current()).buildId).toBe(third);
    await run(x2); await playAll(true);
    expect(await status(p2.id)).toMatchObject({ status: 'needs_rebase', note: expect.stringMatching(/main line changed/) });
    expect((await current()).buildId).toBe(third);
    const history = (await a.call('/mainline')).body.history.filter((m: any) => m.engineId === engineId).map((m: any) => m.buildId);
    expect(history).toEqual([third, second, first]);
  });

  it('lets an administrator reject a proposal, once, and nobody else', async () => {
    const p = (await submit(proposal({ title: 'Spam', commit: sha('f') }))).body;
    const anon = await fetch(`${srv.url}/api/proposals/${p.id}/reject`, { method: 'POST', body: JSON.stringify({ note: 'x' }), headers: { 'content-type': 'application/json', origin: srv.url } });
    expect(anon.status).toBe(401);
    expect((await a.call(`/proposals/${p.id}/reject`, { note: 'Not a chess change.' })).status).toBe(200);
    expect(await status(p.id)).toMatchObject({ status: 'rejected', note: 'Not a chess change.' });
    expect((await a.call(`/proposals/${p.id}/reject`, { note: 'again' })).status).toBe(409);
  });
});
