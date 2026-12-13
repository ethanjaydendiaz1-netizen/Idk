// Two-stage testing through the real server: a screening match that accepts H1 starts its own confirmation at a larger budget,
// and a confirmation that accepts H1 is recorded as a breakthrough with credit to the workers who played the games. The games are
// scripted (tests/forced-games.ts): the protocol, the replay of every game, the sequential tests and the follow-up are real.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, protocolWorker } from './client.ts';
import { forcedGames } from './forced-games.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, build = '';
const forced = forcedGames(24);
const byFen = new Map(forced.map(f => [f.fen, f]));
const SPRT = { elo0: 0, elo1: 100, alpha: 0.05, beta: 0.05 };

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8955, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
  build = await a.approvedBuild('first');
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

async function screening(extra: object = {}) {
  const engines = [1000, 2000].map(value => ({ buildId: build, limit: { type: 'nodes', value } }));
  const r = await a.call('/experiments', { kind: 'match', name: 'Patch X', games: 40, seed: 5, positions: forced.slice(0, 20).map(f => f.fen), engines, sprt: SPRT, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const s = await a.call(`/experiments/${r.body.id}/start`, undefined, 'POST');
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return r.body.id as string;
}
function scripted(payload: any, aWinsPair: boolean) {
  const f = byFen.get(payload.startFen)!;
  const whiteWins = payload.whiteSlot === 0 ? aWinsPair : !aWinsPair;
  return { completion: 'complete' as const, moves: whiteWins ? [f.mate] : [...f.blunder] };
}
/**
 * One worker plays the games of one experiment (the only running one if none is named), A winning or losing every pair. It stops
 * at the first job of another experiment and hands it back, so each stage's credit belongs to the worker that played that stage.
 */
async function playAll(aWins: boolean, creditName?: string, experimentId?: string) {
  const w = await protocolWorker(srv.url, build, creditName ? { creditName } : {});
  let played = 0, only = experimentId;
  for (;;) {
    const c = (await w.post('claim', { buildsSupported: [build], jobTypes: ['game'] })).body;
    if (!c.job) return { played, w };
    only ??= c.job.experimentId;
    if (c.job.experimentId !== only) { await w.release(c, 'stopped'); return { played, w }; }
    const r = await w.submit(c, scripted(c.job.payload, aWins));
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: 'accepted' });
    played++;
  }
}
const logs = (id: string, event: string) => sql(dir, `SELECT detail FROM experiment_logs WHERE experiment_id='${id}' AND event='${event}'`)[0].results as { detail: string }[];

describe('two-stage test', () => {
  it('confirms a screening win automatically at a larger budget, records a breakthrough and credits the workers', async () => {
    const parent = await screening({ confirm: { factor: 4 }, author: 'Ada' });
    const first = await playAll(true, 'alice');
    expect(await a.status(parent)).toBe('completed');
    // The screening accepted H1, so a confirmation exists and is already running, with every limit ×4 and a new seed.
    const created = logs(parent, 'confirmation.created');
    expect(created).toHaveLength(1);
    const child = created[0]!.detail;
    const c = (await a.call(`/experiments/${child}`)).body;
    expect(c.status).toBe('running');
    expect(c.engines.map((e: any) => e.limit.value)).toEqual([4000, 8000]);
    expect(c.config.confirmationOf).toBe(parent);
    expect(c.config.confirm).toBeUndefined(); // no third stage
    expect(c.config.author).toBe('Ada');
    expect(c.seed).not.toBe(5);
    expect(sql(dir, `SELECT created_by FROM experiments WHERE id='${child}'`)[0].results).toEqual([{ created_by: 'auto' }]);
    expect((await a.call('/breakthroughs')).body.items).toHaveLength(0); // not before the confirmation decides

    const second = await playAll(true, 'bob');
    expect(await a.status(child)).toBe('completed');
    const list = (await a.call('/breakthroughs')).body;
    expect(list.items).toHaveLength(1);
    const b = list.items[0];
    expect(b).toMatchObject({ screeningId: parent, confirmationId: child, author: 'Ada', contributors: 2, anonymousGames: 0 });
    expect(b.games).toBe(second.played);
    // Credit is exactly the accepted games each worker played, in either stage.
    expect(b.credited).toEqual(expect.arrayContaining([{ name: 'alice', games: first.played }, { name: 'bob', games: second.played }]));
    expect(b.elo === null || b.elo.value > 0).toBe(true);
    expect(logs(parent, 'breakthrough.recorded')).toEqual([{ detail: b.id }]);
    // A worker sees its own credit with its token; the leaderboard adds up results by public name.
    const mine = (await second.w.post('credit', {})).body;
    expect(mine).toMatchObject({ creditName: 'bob', acceptedGames: second.played });
    expect(mine.breakthroughs).toEqual([expect.objectContaining({ id: b.id, games: second.played })]);
    const board = (await a.call('/contributors')).body;
    expect(board.items).toEqual(expect.arrayContaining([{ name: 'alice', results: first.played, breakthroughs: 1 }, { name: 'bob', results: second.played, breakthroughs: 1 }]));
  }, 180_000);

  it('records nothing when the confirmation does not confirm', async () => {
    const before = (await a.call('/breakthroughs')).body.items.length;
    const parent = await screening({ confirm: { factor: 2 } });
    await playAll(true);
    const child = logs(parent, 'confirmation.created')[0]!.detail;
    await playAll(false); // the candidate loses at the larger budget
    expect(await a.status(child)).toBe('completed');
    expect(logs(child, 'confirmation.failed')).toHaveLength(1);
    expect(logs(parent, 'confirmation.failed')).toHaveLength(1);
    expect((await a.call('/breakthroughs')).body.items.length).toBe(before);
  }, 180_000);

  it('starts no confirmation without the option, or when the screening rejects', async () => {
    const plain = await screening();
    await playAll(true);
    expect(logs(plain, 'confirmation.created')).toHaveLength(0);
    const losing = await screening({ confirm: { factor: 2 } });
    await playAll(false);
    expect(await a.status(losing)).toBe('completed');
    expect(logs(losing, 'confirmation.created')).toHaveLength(0);
  }, 180_000);

  it('logs instead of starting when the larger budget is above what is allowed', async () => {
    const engines = [1000, 2000].map(value => ({ buildId: build, limit: { type: 'depth', value: value / 1000 * 30 } }));
    const r = await a.call('/experiments', { kind: 'match', name: 'deep', games: 40, seed: 5, positions: forced.slice(0, 20).map(f => f.fen), engines, sprt: SPRT, confirm: { factor: 16 } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await a.call(`/experiments/${r.body.id}/start`, undefined, 'POST')).status).toBe(200);
    await playAll(true);
    expect(logs(r.body.id, 'confirmation.created')).toHaveLength(0);
    expect(logs(r.body.id, 'confirmation.not_started')).toHaveLength(1);
  }, 180_000);
});

describe('configuration', () => {
  it('needs a match with a sequential test, and does not change the configuration hash', async () => {
    const engines = [1000, 2000].map(value => ({ buildId: build, limit: { type: 'nodes', value } }));
    const body = { kind: 'match', name: 'h', games: 40, seed: 9, positions: [], engines, sprt: SPRT };
    const withIt = await a.call('/experiments', { ...body, confirm: { factor: 4 }, author: 'Someone' });
    const without = await a.call('/experiments', body);
    const hash = async (id: string) => (await a.call(`/experiments/${id}`)).body.configHash;
    expect(await hash(withIt.body.id)).toBe(await hash(without.body.id));
    const noTest = await a.call('/experiments', { ...body, sprt: undefined, confirm: { factor: 4 } });
    expect(noTest.body.status).toBe('draft');
    expect(noTest.body.missing.join(' ')).toMatch(/sequential test, because only that can be confirmed/);
    expect((await a.call('/experiments', { ...body, confirm: { factor: 1 } })).status).toBe(422);
    expect((await a.call('/experiments', { ...body, author: '<b>x</b>' })).status).toBe(422);
    for (const id of [withIt.body.id, without.body.id, noTest.body.id]) await a.call(`/experiments/${id}/cancel`, undefined, 'POST');
  });
  it('accepts a plain public credit name and refuses markup or a name that is too long', async () => {
    const reg = (body: object) => fetch(`${srv.url}/api/workers/register`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'desktop', buildsSupported: [build], crossOriginIsolated: false, threads: 1, ...body }) }).then(r => r.status);
    expect(await reg({ creditName: 'Ana María_2' })).toBe(201);
    expect(await reg({ creditName: '<script>' })).toBe(422);
    expect(await reg({ creditName: 'x'.repeat(33) })).toBe(422);
    expect(await reg({})).toBe(201); // anonymous, as before
  });
});
