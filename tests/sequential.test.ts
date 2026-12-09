// Stopping a match early with a sequential test, through the real server. The games are scripted (see tests/forced-games.ts): the
// protocol, the replay of every game and the stopping are real; no chess engine plays. The test's arithmetic is in tests/sprt.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { admin, protocolWorker } from './client.ts';
import { forcedGames } from './forced-games.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, build = '';
const made: string[] = [];
const forced = forcedGames(24);
const byFen = new Map(forced.map(f => [f.fen, f]));

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8935, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
  build = await a.approvedBuild('first');
}, 90_000);
afterAll(() => { srv?.stop(); remove(dir); });
afterEach(async () => { for (const id of made.splice(0)) await a.call(`/experiments/${id}/cancel`, undefined, 'POST'); });

const SPRT = { elo0: 0, elo1: 100, alpha: 0.05, beta: 0.05 };
async function match(o: { games: number; sprt?: object | null; positions?: string[] }) {
  const engines = [1000, 2000].map(value => ({ buildId: build, limit: { type: 'nodes', value } }));
  const r = await a.call('/experiments', { kind: 'match', name: 'sprt', games: o.games, seed: 5, positions: o.positions ?? forced.slice(0, o.games / 2).map(f => f.fen), engines, ...(o.sprt === null ? {} : { sprt: o.sprt ?? SPRT }) });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  made.push(r.body.id);
  return r.body.id as string;
}
const startIt = async (id: string) => { const s = await a.call(`/experiments/${id}/start`, undefined, 'POST'); expect(s.status, JSON.stringify(s.body)).toBe(200); };
const games = async (id: string) => (await a.call(`/experiments/${id}/games`)).body;

/** The moves that make engine A win or lose this game, whichever colour it has. */
function scripted(payload: any, aWinsPair: boolean) {
  const f = byFen.get(payload.startFen)!;
  const whiteWins = payload.whiteSlot === 0 ? aWinsPair : !aWinsPair;
  return { completion: 'complete' as const, moves: whiteWins ? [f.mate] : [...f.blunder] };
}
/** Plays claimed games until none is left, deciding each pair's result with `aWins(pairNo)`. Returns how many it played. */
async function playAll(aWins: (pairNo: number) => boolean) {
  const w = await protocolWorker(srv.url, build);
  let played = 0;
  for (;;) {
    const c = (await w.post('claim', { buildsSupported: [build], jobTypes: ['game'] })).body;
    if (!c.job) return { played, worker: w };
    const r = await w.submit(c, scripted(c.job.payload, aWins(c.job.payload.pairNo)));
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: 'accepted' });
    played++;
  }
}

describe('configuring a sequential test', () => {
  it('belongs to a match, with elo0 below elo1, error rates in range, and enough games to decide anything', async () => {
    const entry = { buildId: build, limit: { type: 'nodes', value: 100 } };
    const onAnalysis = await a.call('/experiments', { kind: 'analysis', name: 'x', positions: [forced[0]!.fen], engines: [entry], sprt: SPRT });
    expect(onAnalysis.body.status).toBe('draft');
    expect(onAnalysis.body.missing.join(' ')).toMatch(/engine match, because only a match can be stopped/);
    const common = { kind: 'match', name: 'x', games: 40, engines: [entry, entry] };
    expect((await a.call('/experiments', { ...common, sprt: { ...SPRT, elo0: 50, elo1: 50 } })).status).toBe(422);
    expect((await a.call('/experiments', { ...common, sprt: { ...SPRT, elo0: 60, elo1: 10 } })).status).toBe(422);
    expect((await a.call('/experiments', { ...common, sprt: { ...SPRT, alpha: 0.3 } })).status).toBe(422);
    expect((await a.call('/experiments', { ...common, sprt: { ...SPRT, beta: 0 } })).status).toBe(422);
    expect((await a.call('/experiments', { ...common, sprt: { ...SPRT, extra: 1 } })).status).toBe(422);
    const few = await a.call('/experiments', { ...common, games: 14, sprt: SPRT });
    expect(few.body.status).toBe('draft');
    expect(few.body.missing.join(' ')).toMatch(/at least 16 games/);
    made.push(onAnalysis.body.id, few.body.id);
  });
  it('is part of what the experiment is, so its settings change the configuration hash and absent ones do not', async () => {
    const entries = [1000, 2000].map(value => ({ buildId: build, limit: { type: 'nodes', value } }));
    const body = { kind: 'match', name: 'x', games: 40, seed: 5, positions: [], engines: entries };
    const plain = await a.call('/experiments', body), withIt = await a.call('/experiments', { ...body, sprt: SPRT }), other = await a.call('/experiments', { ...body, sprt: { ...SPRT, elo1: 20 } });
    made.push(plain.body.id, withIt.body.id, other.body.id);
    const hash = async (id: string) => (await a.call(`/experiments/${id}`)).body.configHash;
    const [h0, h1, h2] = [await hash(plain.body.id), await hash(withIt.body.id), await hash(other.body.id)];
    expect(new Set([h0, h1, h2]).size).toBe(3);
    // A match made without it is configured exactly as before this feature existed.
    expect((await a.call('/experiments', body)).body.status).toBe('configured');
  });
});

describe('stopping early', () => {
  it('stops and calls it for A when A keeps winning, cancelling the games not yet played and recording why', async () => {
    const id = await match({ games: 40 });
    await startIt(id);
    // A second worker holds a game while the first finishes the test.
    const holder = await protocolWorker(srv.url, build);
    const held = (await holder.post('claim', { buildsSupported: [build], jobTypes: ['game'] })).body;
    expect(held.job).not.toBeNull();
    const { played } = await playAll(() => true);
    const g = await games(id);
    expect(await a.status(id)).toBe('completed');
    expect(g.sprt).toMatchObject({ ...SPRT, verdict: 'h1', stoppedEarly: true });
    expect(g.sprt.llr).toBeGreaterThanOrEqual(g.sprt.upper);
    expect(g.sprt.pairs).toBeGreaterThanOrEqual(8);
    expect(played).toBeLessThan(39); // one game is still held
    expect(g.items.length).toBeLessThan(40);
    expect(g.jobs.cancelled).toBeGreaterThan(0);
    expect(g.stats.all.wins).toBe(g.items.length);
    // Nothing more is handed out, and the game that was in flight cannot be submitted into a finished experiment.
    const none = await protocolWorker(srv.url, build);
    expect((await none.post('claim', { buildsSupported: [build], jobTypes: ['game'] })).body.job).toBeNull();
    const late = await holder.submit(held, scripted(held.job.payload, true));
    expect(late.status).toBe(409);
    expect((await games(id)).items.length).toBe(g.items.length);
    // One decision, written once.
    const logged = sql(dir, `SELECT detail FROM experiment_logs WHERE experiment_id='${id}' AND event='sprt.decided'`)[0].results;
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0].detail)).toMatchObject({ verdict: 'h1', pairs: g.sprt.pairs });
  }, 120_000);

  it('stops and calls it against A when A keeps losing', async () => {
    const id = await match({ games: 40 });
    await startIt(id);
    await playAll(() => false);
    const g = await games(id);
    expect(g.sprt).toMatchObject({ verdict: 'h0', stoppedEarly: true });
    expect(g.sprt.llr).toBeLessThanOrEqual(g.sprt.lower);
    expect(g.stats.all.losses).toBe(g.items.length);
    expect(await a.status(id)).toBe('completed');
  }, 120_000);

  it('plays every game when the evidence stays in between, and says no decision was reached', async () => {
    const id = await match({ games: 40 });
    await startIt(id);
    const { played } = await playAll(pair => pair % 2 === 0);
    const g = await games(id);
    expect(played).toBe(40);
    expect(await a.status(id)).toBe('completed');
    expect(g.sprt).toMatchObject({ pairs: 20, verdict: 'continue', stoppedEarly: false });
    expect(g.sprt.llr).toBeGreaterThan(g.sprt.lower);
    expect(g.sprt.llr).toBeLessThan(g.sprt.upper);
    expect(g.jobs.cancelled ?? 0).toBe(0);
    expect(sql(dir, `SELECT 1 FROM experiment_logs WHERE experiment_id='${id}' AND event='sprt.decided'`)[0].results).toHaveLength(0);
  }, 120_000);

  it('shows its state while the match is still running, and has none for a match without it', async () => {
    const id = await match({ games: 40 });
    await startIt(id);
    expect((await games(id)).sprt).toMatchObject({ pairs: 0, verdict: 'continue', stoppedEarly: false, llr: 0 });
    const w = await protocolWorker(srv.url, build);
    // Games are handed out in any order, so play until one whole pair (both colours of one opening) is in.
    let seen = (await games(id)).sprt.pairs;
    for (let i = 0; i < 40 && seen === 0; i++) { const c = (await w.post('claim', { buildsSupported: [build], jobTypes: ['game'] })).body; await w.submit(c, scripted(c.job.payload, true)); seen = (await games(id)).sprt.pairs; }
    expect((await games(id)).sprt).toMatchObject({ pairs: 1, counts: [0, 0, 0, 0, 1], verdict: 'continue' });
    const plain = await match({ games: 4, sprt: null });
    expect((await games(plain)).sprt).toBeNull();
  });
});
