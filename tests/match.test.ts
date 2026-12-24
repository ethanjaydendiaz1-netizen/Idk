// Engine matches: the protocol with hand-written games, then real Stockfish through the reference worker.
import { spawn } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkGame, GameState } from '../src/shared/game.ts';
import { admin, goodOutput, protocolWorker, START } from './client.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, build = '', other = '';
let made: string[] = [];

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8830, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
  build = await a.approvedBuild('first');
  other = await a.approvedBuild('second');
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });
afterEach(async () => { for (const id of made.splice(0)) await a.call(`/experiments/${id}/cancel`, undefined, 'POST'); });

async function match(o: { games?: number; builds?: [string, string]; nodes?: [number, number]; positions?: string[]; seed?: number; start?: boolean; randomPlies?: number } = {}) {
  const builds = o.builds ?? [build, build], nodes = o.nodes ?? [1000, 2000];
  const r = await a.call('/experiments', { kind: 'match', name: 'm', games: o.games ?? 2, seed: o.seed ?? 3, positions: o.positions ?? [], ...(o.randomPlies ? { randomPlies: o.randomPlies } : {}),
    engines: builds.map((buildId, i) => ({ buildId, limit: { type: 'nodes', value: nodes[i] } })) });
  const id = r.body.id as string;
  made.push(id);
  if (o.start !== false) { const s = await a.call(`/experiments/${id}/start`, undefined, 'POST'); if (s.status !== 200) throw new Error(JSON.stringify(s.body)); }
  return id;
}
const games = async (id: string) => (await a.call(`/experiments/${id}/games`)).body;
async function player(supports = [build]) {
  const w = await protocolWorker(srv.url, supports[0]!);
  const claim = async (jobTypes: string[] | undefined = ['analysis', 'game']) => (await w.post('claim', { buildsSupported: supports, jobTypes })).body;
  return { ...w, claim };
}
const output = (moves: string) => ({ completion: 'complete' as const, moves: moves.split(' ').filter(Boolean) });
/** A legal finished game from any opening, found by search: repeat knight moves until threefold. */
function drawn(payload: any) {
  const shuffles = [['g1f3', 'g8f6', 'f3g1', 'f6g8'], ['b1c3', 'b8c6', 'c3b1', 'c6b8']];
  for (const s of shuffles) {
    const turn = payload.openingMoves.length % 2;
    const four = turn ? [s[1]!, s[0]!, s[3]!, s[2]!] : s;
    const moves = [...four, ...four, ...four];
    for (let n = 4; n <= moves.length; n++) if (checkGame(payload, moves.slice(0, n)).ok) return output(moves.slice(0, n).join(' '));
  }
  throw new Error(`no shuffle works after ${payload.openingName}`);
}
/** A legal finished game from any start: the first legal move every time, until the game ends (at the latest at the ply limit). */
function anyFinished(payload: any) {
  const g = new GameState(payload.startFen, payload.maxPlies);
  for (const m of payload.openingMoves) g.play(m);
  const moves: string[] = [];
  while (!g.ending()) moves.push(g.play(g.legalMoves()[0]!)!);
  return output(moves.join(' '));
}
const CUSTOM = '4k1n1/7r/8/8/8/8/7R/4K1N1 w - - 0 1';

describe('random opening moves', () => {
  it('make every pair start differently, keep both games of a pair on one opening, and the server accepts games from them', async () => {
    // 60 games over 28 built-in openings: without random moves pairs 28 and up repeat earlier openings.
    const plain = await match({ games: 60 });
    const extended = await match({ games: 60, randomPlies: 4 });
    const openings = (id: string) => sql(dir, `SELECT payload FROM jobs WHERE experiment_id='${id}'`)[0].results.map((r: any) => JSON.parse(r.payload));
    const distinct = (p: any[]) => new Set(p.map(x => `${x.startFen} ${x.openingMoves.join(' ')}`)).size;
    expect(distinct(openings(plain))).toBe(28);
    const e = openings(extended);
    expect(distinct(e)).toBe(30);
    for (let pair = 0; pair < 30; pair++) {
      const both = e.filter(x => x.pairNo === pair);
      expect(both[0].openingMoves).toEqual(both[1].openingMoves);
    }
    expect(e.every(x => x.openingName.endsWith(' +4'))).toBe(true);
    // A game played from an extended opening is checked and stored like any other.
    await a.call(`/experiments/${plain}/cancel`, undefined, 'POST');
    const w = await player();
    const c = await w.claim();
    expect(c.job.experimentId).toBe(extended);
    expect((await w.submit(c, anyFinished(c.job.payload))).body.status).toBe('accepted');
  });
  it('leave the configuration hash and stored configuration of a match without them unchanged', async () => {
    const without = await a.call('/experiments', { kind: 'match', name: 'h', games: 2, seed: 5, engines: [build, build].map(buildId => ({ buildId, limit: { type: 'nodes', value: 1000 } })) });
    const x = (await a.call(`/experiments/${without.body.id}`)).body;
    made.push(without.body.id);
    expect(x.config.randomPlies).toBeUndefined();
    const withPlies = await a.call('/experiments', { kind: 'match', name: 'h', games: 2, seed: 5, randomPlies: 2, engines: [build, build].map(buildId => ({ buildId, limit: { type: 'nodes', value: 1000 } })) });
    made.push(withPlies.body.id);
    expect((await a.call(`/experiments/${withPlies.body.id}`)).body.configHash).not.toBe(x.configHash);
    const analysis = await a.call('/experiments', { kind: 'analysis', name: 'h', positions: [START], randomPlies: 2, engines: [{ buildId: build, limit: { type: 'nodes', value: 1000 } }] });
    made.push(analysis.body.id);
    expect(analysis.body.missing.join(' ')).toMatch(/random opening moves/);
  });
});

describe('starting a match', () => {
  it('makes one job per game: pairs share an opening and swap colours', async () => {
    const id = await match({ games: 6 });
    const rows = sql(dir, `SELECT type, build_id, build2_id, payload, limits, replica FROM jobs WHERE experiment_id='${id}'`)[0].results;
    const p = rows.map((r: any) => JSON.parse(r.payload)).sort((x: any, y: any) => x.gameNo - y.gameNo);
    expect(p.map((x: any) => [x.gameNo, x.pairNo, x.whiteSlot])).toEqual([[0, 0, 0], [1, 0, 1], [2, 1, 0], [3, 1, 1], [4, 2, 0], [5, 2, 1]]);
    expect(p[0].openingName).toBe(p[1].openingName);
    expect(new Set(p.map((x: any) => x.openingName)).size).toBe(3);
    expect(rows[0]).toMatchObject({ type: 'game', build_id: build, build2_id: build, replica: 0 });
    expect(JSON.parse(rows[0].limits)).toEqual({ a: { type: 'nodes', value: 1000 }, b: { type: 'nodes', value: 2000 } });
  });
  it('needs exactly two engine entries and an even number of games', async () => {
    const entry = { buildId: build, limit: { type: 'nodes', value: 1 } };
    const three = await a.call('/experiments', { kind: 'match', name: 'x', games: 2, engines: [entry, entry, entry] });
    expect(three.body).toMatchObject({ status: 'draft', missing: ['exactly two engine entries'] });
    expect((await a.call('/experiments', { kind: 'match', name: 'x', games: 2001, engines: [entry, entry] })).status).toBe(422);
    // Over 500 games only as a sequential test (up to 2,000): without one it stays a draft that says why.
    const long = await a.call('/experiments', { kind: 'match', name: 'x', games: 502, engines: [entry, entry] });
    expect(long.body.status).toBe('draft');
    expect(long.body.missing.join(' ')).toMatch(/at most 500 games, or a sequential test for up to 2,000/);
    const odd = await a.call('/experiments', { kind: 'match', name: 'x', games: 3, engines: [entry, entry] });
    expect(odd.body.status).not.toBe('configured');
  });
  it('refuses a starting position that is already over', async () => {
    const id = await match({ positions: ['8/8/8/8/8/8/8/K6k w - - 0 1'], start: false });
    expect((await a.call(`/experiments/${id}/start`, undefined, 'POST')).status).toBe(422);
  });
});

describe('claiming games', () => {
  it('hands out the two colours of an opening one after the other, so a pair is finished together', async () => {
    await match({ games: 8, positions: [CUSTOM] });
    const w = await player();
    const got: number[][] = [];
    for (let i = 0; i < 8; i++) {
      const c = await w.claim();
      got.push([c.job.payload.gameNo, c.job.payload.pairNo, c.job.payload.whiteSlot]);
      expect((await w.submit(c, drawn(c.job.payload))).body.status).toBe('accepted');
    }
    expect(got).toEqual([[0, 0, 0], [1, 0, 1], [2, 1, 0], [3, 1, 1], [4, 2, 0], [5, 2, 1], [6, 3, 0], [7, 3, 1]]);
  });
  it('gives no games to a worker that did not ask for them', async () => {
    await match();
    const w = await player();
    expect((await w.post('claim', { buildsSupported: [build] })).body.job).toBeNull();
    expect((await w.claim(['analysis'])).job).toBeNull();
  });
  it('needs both builds to be supported', async () => {
    await match({ builds: [build, other] });
    expect((await (await player([build])).claim()).job).toBeNull();
    expect((await (await player([other])).claim()).job).toBeNull();
    const c = await (await player([build, other])).claim();
    expect([c.job.type, c.job.build.id, c.job.build2.id]).toEqual(['game', build, other]);
    expect(c.job.limits).toMatchObject({ a: { value: 1000 }, b: { value: 2000 } });
  });
});

describe('submitting games', () => {
  it('replays the moves, stores the game once and computes the result itself', async () => {
    const id = await match({ positions: [CUSTOM], games: 2 });
    const w = await player();
    const c = await w.claim();
    const out = drawn(c.job.payload);
    expect((await w.submit(c, out)).body).toMatchObject({ status: 'accepted', duplicate: false });
    expect((await w.submit(c, out)).body).toMatchObject({ status: 'accepted', duplicate: true });
    const g = await games(id);
    expect(g.items).toHaveLength(1);
    expect(g.items[0]).toMatchObject({ gameNo: c.job.payload.gameNo, result: '1/2-1/2', termination: 'threefold_repetition', plies: out.moves.length, moves: out.moves.join(' ') });
    expect(g.stats.all).toMatchObject({ games: 1, draws: 1 });
    const d = await w.claim();
    await w.submit(d, drawn(d.job.payload));
    expect((await games(id)).stats).toMatchObject({ played: 2, duplicates: 0, pairs: { complete: 1 } });
    expect(await a.status(id)).toBe('completed');
    expect((await a.results(id)).items).toEqual([]);
    expect((await a.call('/overview')).body.games).toBeGreaterThanOrEqual(2);
  });
  it('rejects an illegal, unfinished or over-long game and stores nothing', async () => {
    const id = await match({ positions: [CUSTOM] });
    for (const [moves, reason] of [['e1e8', 'not legal'], ['h2h3', 'not finished'], ['', 'not finished']] as const) {
      const w = await player();
      const c = await w.claim();
      const r = (await w.submit(c, output(moves))).body;
      expect(r.status).toBe('rejected');
      expect(r.reason).toContain(reason);
    }
    expect((await games(id)).items).toEqual([]);
  });
  it('does not take analysis output, or a claimed result, for a game', async () => {
    const id = await match({ positions: [CUSTOM] });
    const w = await player();
    const c = await w.claim();
    expect((await w.submit(c, goodOutput())).status).toBe(422);
    expect((await w.submit(c, { ...drawn(c.job.payload), result: '1-0' })).status).toBe(422);
    expect((await games(id)).items).toEqual([]);
  });
});

describe('an engine’s match results', () => {
  it('are counted from that engine’s side, once for each different game, and only for matches with games', async () => {
    const mineId = (await a.call('/engines?limit=100')).body.items[0].id;
    const rivalId = (await a.call('/engines', { name: 'Rival', category: 'alpha_beta', license: 'MIT' })).body.id;
    expect((await a.call(`/engines/${rivalId}/matches`)).body).toEqual({ items: [] });
    const made = await a.call(`/engines/${rivalId}/versions`, { version: '1', build: { label: 'b', environment: 'browser_wasm', platforms: 'web', provenance: 'test', status: 'registered', files: [{ path: 'rival.wasm', role: 'binary', sizeBytes: 9, sha256: 'ab'.repeat(32) }] } });
    const rival = made.body.buildId;
    // The hashes do not belong to a shipped package, so the approval is written straight to the database.
    sql(dir, `UPDATE engine_builds SET status='approved' WHERE id='${rival}'`);
    // White mates at once from here, so each engine wins the game it plays as White. The second pair repeats the first.
    const id = await match({ builds: [build, rival], positions: ['6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1'], games: 4, nodes: [1000, 3000] });
    expect((await a.call(`/engines/${rivalId}/matches`)).body).toEqual({ items: [] });
    const w = await player([build, rival]);
    for (let k = 0; k < 3; k++) expect((await w.submit(await w.claim(), output('a1a8'))).body.status).toBe('accepted');
    const mine = (await a.call(`/engines/${mineId}/matches`)).body.items.find((x: any) => x.id === id);
    const [theirs] = (await a.call(`/engines/${rivalId}/matches`)).body.items;
    expect(mine).toMatchObject({ games: 2, wins: 1, draws: 0, losses: 1, limit: { value: 1000 }, opponent: { id: rivalId, name: 'Rival', version: '1, b', limit: { value: 3000 } } });
    expect(theirs).toMatchObject({ id, games: 2, wins: 1, draws: 0, losses: 1, limit: { value: 3000 }, opponent: { id: mineId, limit: { value: 1000 } } });
    expect((await a.call('/engines/eng_00/matches')).status).toBe(404);
  });
});

function cli(...args: string[]) {
  const child = spawn(process.execPath, ['dist/reference-worker.mjs', '--server', srv.url, ...args]);
  let out = '';
  child.stdout.on('data', d => (out += d)); child.stderr.on('data', d => (out += d));
  return { exit: new Promise<number | null>(r => child.on('close', code => r(code))), output: () => out };
}

describe('real engine games', () => {
  it('plays a paired match with Stockfish, and a second run repeats it move for move', async () => {
    const first = await match({ games: 4, nodes: [2000, 40000], seed: 11 });
    const w = cli('--drain');
    expect(await w.exit, w.output()).toBe(0);
    expect(w.output()).toContain('4 accepted, 0 rejected');
    expect(await a.status(first)).toBe('completed');
    const x = await games(first);
    expect(x.items).toHaveLength(4);
    expect(x.stats.pairs.complete).toBe(2);
    console.log('match', x.stats.all, x.items.map((g: any) => `${g.result} ${g.termination} ${g.plies}`));

    const second = await match({ games: 4, nodes: [2000, 40000], seed: 11 });
    const again = cli('--drain');
    expect(await again.exit, again.output()).toBe(0);
    const y = await games(second);
    const moves = (g: any) => g.items.sort((p: any, q: any) => p.gameNo - q.gameNo).map((i: any) => i.moves);
    expect(moves(y)).toEqual(moves(x));
  }, 600_000);
});
