// Engine patches through the real server: submission, review of a new fork owner, the automatic strict two-stage test (played
// here by scripted protocol workers, tests/forced-games.ts, so no engine is built), failure reports from workers, the hand-off to
// the engine's own project and rewards. GitHub is a local stand-in serving the two API answers the server reads (a pull request
// and a commit); the real GitHub API is not reached from these tests.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, protocolWorker } from './client.ts';
import { forcedGames } from './forced-games.ts';
import { newRewardKey } from '../src/shared/rewards.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>, engineId = '', gh: Server;
const forced = forcedGames(24);
const byFen = new Map(forced.map(f => [f.fen, f]));
const SF = 'https://github.com/official-stockfish/Stockfish';
const hex = (c: string) => c.repeat(40);
const POLICY = { movetimeMs: 100, games: 40, elo0: 0, elo1: 100, alpha: 0.05, confirmFactor: 2, randomPlies: 0, maxWorkerShare: 0.25, perOwnerOpen: 3, positions: forced.slice(0, 20).map(f => f.fen) };
/** What the stand-in GitHub answers, by path. */
const github = new Map<string, unknown>();

beforeAll(async () => {
  gh = createServer((req, res) => {
    const body = github.get(req.url ?? '');
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { message: 'Not Found' }));
  }).listen(8979, '127.0.0.1');
  dir = newState(); migrate(dir);
  srv = await start(dir, 8975, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000', PROPOSALS_PER_MINUTE: '1000',
    PATCH_POLICY: JSON.stringify(POLICY), GITHUB_API: 'http://127.0.0.1:8979', UPSTREAM_CHECK_MS: '1' }, ['--test-scheduled']);
  a = await admin(srv.url);
  await a.approvedBuild('shipped'); // creates the Stockfish engine
  engineId = (await a.call('/engines?limit=100')).body.items[0].id;
}, 90_000);
afterAll(async () => { await srv?.stop(); gh?.close(); remove(dir); });

async function post(path: string, body: object, headers: Record<string, string> = {}, origin = srv.url) {
  const res = await fetch(`${srv.url}/api${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin, ...headers } });
  return { status: res.status, body: (await res.json()) as any };
}
const submit = (o: object = {}, origin?: string) => post('/proposals', { engineId, title: 'Tune futility margin', repoUrl: 'https://github.com/Ada/Stockfish', commit: hex('b'), bench: 2345678, author: 'Ada', ...o }, {}, origin);
const proposal = async (id: string) => (await a.call('/proposals')).body.items.find((p: any) => p.id === id);
const rewards = async (key: string) => (await post('/rewards/me', {}, { authorization: `Bearer ${key}` })).body;
/** Runs the scheduled handler once (this wrangler's local endpoint for it; the server was started with --test-scheduled). */
const tick = async () => { const r = await fetch(`${srv.url}/cdn-cgi/local/explorer/api/local/scheduled?worker=ucrn`, { method: 'POST', body: JSON.stringify({ cron: '* * * * *' }), headers: { 'content-type': 'application/json' } }); expect(r.status, await r.text()).toBe(200); };
const screeningOf = async (id: string) => (await proposal(id)).screeningId as string;

/** Plays every available game, slot A (the candidate) winning or losing every pair. */
async function playAll(aWins: boolean, rewardKey?: string) {
  const builds = (await a.call('/builds')).body.items.filter((b: any) => b.source).map((b: any) => b.id).slice(0, 20);
  // No worker may take more than a quarter of one experiment's 40 games (maxWorkerShare 0.25 → 10), so new workers join until none
  // finds work: the games of each stage are spread over at least four of them.
  let played = 0;
  for (;;) {
    const w = await protocolWorker(srv.url, builds[0], { buildsSupported: builds, ...(rewardKey ? { rewardKey } : {}) });
    const mine = new Map<string, number>();
    for (;;) {
      const c = (await w.post('claim', { buildsSupported: builds, jobTypes: ['game'] })).body;
      if (!c.job) break;
      mine.set(c.job.experimentId, (mine.get(c.job.experimentId) ?? 0) + 1);
      const f = byFen.get(c.job.payload.startFen)!;
      const whiteWins = c.job.payload.whiteSlot === 0 ? aWins : !aWins;
      const r = await w.submit(c, { completion: 'complete', moves: whiteWins ? [f.mate] : [...f.blunder] });
      expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: 'accepted' });
      played++;
    }
    for (const n of mine.values()) expect(n).toBeLessThanOrEqual(10);
    if (mine.size === 0) return played;
  }
}

describe('engine patches', () => {
  let reviewer = '', first = '';
  const author = newRewardKey(), contributor = newRewardKey();

  it('takes proposals only against a main line, and only well-formed ones from this site', async () => {
    expect((await submit()).body.error.code).toBe('no_mainline');
    const m = await a.call('/mainline', { engineId, repoUrl: SF, commit: hex('a'), bench: 1234567, upstreamUrl: SF, note: 'official master' });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    expect((await a.call('/mainline')).body.current[0]).toMatchObject({ repoUrl: SF, commit: hex('a'), bench: 1234567, upstreamUrl: SF });
    const main = (await a.call('/builds')).body.items.find((b: any) => b.id === m.body.buildId);
    expect(main.source).toEqual({ repoUrl: SF, commit: hex('a'), bench: 1234567, base: null });

    expect((await submit({ bench: undefined })).status).toBe(422);
    expect((await submit({ repoUrl: 'https://github.com/../Stockfish' })).status).toBe(422);
    expect((await submit({ repoUrl: 'https://evil.example/ada/Stockfish' })).status).toBe(422);
    expect((await submit({ commit: 'abc123' })).status).toBe(422);
    expect((await submit({ commit: hex('a') })).body.error.message).toMatch(/main line itself/);
    expect((await submit({ rewardKey: 'not-a-key' })).status).toBe(422);
    expect((await submit({}, 'https://evil.example')).status).toBe(403);
  });

  it('waits for a reviewer the first time a fork owner submits, then tests automatically and strictly', async () => {
    const p = await submit({ rewardKey: author });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(p.body.status).toBe('submitted');
    first = p.body.id;
    // Nobody but a reviewer (or the administrator) can approve.
    expect((await post(`/proposals/${first}/approve`, {})).status).toBe(401);
    expect((await post(`/proposals/${first}/approve`, {}, { authorization: 'Bearer ucrn_rv_' + 'x'.repeat(43) })).status).toBe(401);
    const made = await a.call('/reviewers', { name: 'Bea' });
    expect(made.status).toBe(201);
    reviewer = made.body.token;
    expect((await post('/reviewers/me', {}, { authorization: `Bearer ${reviewer}` })).body).toMatchObject({ admin: false, name: 'Bea' });
    const ok = await post(`/proposals/${first}/approve`, {}, { authorization: `Bearer ${reviewer}` });
    expect(ok.body, JSON.stringify(ok.body)).toMatchObject({ status: 'testing' });
    expect((await a.call('/trusted-owners')).body.items).toEqual([expect.objectContaining({ host: 'github.com', owner: 'ada' })]);

    // The test is configured by the policy: time per move, a sequential test and a confirmation, candidate against the main line.
    const x = (await a.call(`/experiments/${await screeningOf(first)}`)).body;
    expect(x).toMatchObject({ status: 'running', createdBy: 'auto' });
    expect(x.engines.map((e: any) => e.limit)).toEqual([{ type: 'movetime', value: 100 }, { type: 'movetime', value: 100 }]);
    expect(x.config).toMatchObject({ sprt: { elo0: 0, elo1: 100 }, confirm: { factor: 2 }, games: 40, proposalId: first, author: 'Ada' });
    const cand = (await a.call('/builds')).body.items.find((b: any) => b.id === x.engines[0].buildId);
    expect(cand.source).toEqual({ repoUrl: 'https://github.com/Ada/Stockfish', commit: hex('b'), bench: 2345678, base: { repoUrl: SF, commit: hex('a') } });
  });

  it('marks a change that wins both stages as passed and rewards its author and contributors', async () => {
    await playAll(true, contributor);
    const p = await proposal(first);
    expect(p.status, JSON.stringify(p)).toBe('passed');
    expect(p.note).toMatch(/pull request/);
    expect(p.confirmationId).toMatch(/^exp_/);
    expect(p.badges).toEqual(['patch-author']);
    const mine = await rewards(author);
    expect(mine).toMatchObject({ balance: 2500, earnedFromChanges: 2500, badges: ['patch-author'] });
    expect(mine.proposals).toEqual([expect.objectContaining({ id: first, status: 'passed' })]);
    const helper = await rewards(contributor);
    expect(helper.earnedFromResults).toBeGreaterThan(0); // one point per accepted game
    expect(helper.balance).toBe(helper.earnedFromResults);
    expect(helper.badges).toEqual(['contributor']);
  });

  it('tests a trusted owner’s next commit without review, and fails a change that loses', async () => {
    const p = (await submit({ title: 'Worse idea', commit: hex('c') })).body;
    expect(p.status).toBe('testing');
    await playAll(false);
    expect((await proposal(p.id)).status).toBe('failed');
  });

  it('fails a patch that two different workers cannot build or verify, and stops its test', async () => {
    const p = (await submit({ title: 'Broken bench', commit: hex('d') })).body;
    const x = await screeningOf(p.id);
    const cand = (await a.call(`/experiments/${x}`)).body.engines[0].buildId;
    const builds = (await a.call('/builds')).body.items.filter((b: any) => b.source).map((b: any) => b.id).slice(0, 20);
    for (let i = 0; i < 2; i++) {
      const w = await protocolWorker(srv.url, builds[0], { buildsSupported: builds });
      const c = (await w.post('claim', { buildsSupported: builds, jobTypes: ['game'] })).body;
      expect(c.job.experimentId).toBe(x);
      const r = await w.release(c, 'engine_error' as any);
      expect(r.status).toBe(200);
      // The release above has no patch detail and counts for nothing; the report must name the build.
      const c2 = (await w.post('claim', { buildsSupported: builds, jobTypes: ['game'] })).body;
      await w.post(`${w.id}/release`, { jobId: c2.job.id, leaseId: c2.lease.id, reason: 'unsupported', detail: `patch check failed (${cand}): bench is 99, the submission says 2345678` }, { 'x-lease-token': c2.lease.token });
      if (i === 0) expect((await proposal(p.id)).status).toBe('testing'); // one worker is not enough
    }
    const done = await proposal(p.id);
    expect(done).toMatchObject({ status: 'failed', note: expect.stringMatching(/2 workers could not use this commit.*bench is 99/) });
    expect((await a.call(`/experiments/${x}`)).body.status).toBe('cancelled');
  });

  it('fails a test that ends without a decision, when the minute job runs', async () => {
    const p = (await submit({ title: 'Undecided', commit: hex('e') })).body;
    const x = await screeningOf(p.id);
    const cancelled = await a.call(`/experiments/${x}/cancel`, undefined, 'POST');
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    sql(dir, `UPDATE experiments SET completed_at = completed_at - 120000 WHERE id='${x}'`);
    await tick();
    expect(await proposal(p.id)).toMatchObject({ status: 'failed', note: expect.stringMatching(/without the sequential test accepting/) });
  });

  it('follows the pull request upstream: only from the tested fork, then accepted and rewarded when merged', async () => {
    expect((await post(`/proposals/${first}/upstream`, { url: 'https://github.com/someone/Stockfish/pull/1' })).status).toBe(422);
    expect((await post(`/proposals/${first}/upstream`, { url: `${SF}/pull/77` })).status).toBe(404); // GitHub has no #77
    github.set('/repos/official-stockfish/Stockfish/pulls/76', { state: 'open', merged: false, head: { repo: { owner: { login: 'mallory' } } } });
    expect((await post(`/proposals/${first}/upstream`, { url: `${SF}/pull/76` })).body.error.code).toBe('not_your_pull_request');

    github.set('/repos/official-stockfish/Stockfish/pulls/75', { state: 'open', merged: false, head: { repo: { owner: { login: 'Ada' } } } });
    const linked = await post(`/proposals/${first}/upstream`, { url: `${SF}/pull/75` });
    expect(linked.body, JSON.stringify(linked.body)).toMatchObject({ status: 'upstream', upstreamPr: 75 });

    github.set('/repos/official-stockfish/Stockfish/pulls/75', { state: 'closed', merged: true, merge_commit_sha: hex('f'), head: { repo: { owner: { login: 'Ada' } } } });
    github.set(`/repos/official-stockfish/Stockfish/commits/${hex('f')}`, { commit: { message: 'Tune futility margin\n\nPassed STC and LTC.\n\nBench: 2345999' } });
    await tick();
    expect(await proposal(first)).toMatchObject({ status: 'accepted', upstreamPr: 75 });
    expect(await rewards(author)).toMatchObject({ balance: 17500, badges: ['patch-author', 'upstream'] });
    // The main line follows the engine's project to the merge commit, with the bench its message gives.
    expect((await a.call('/mainline')).body.current[0]).toMatchObject({ repoUrl: SF, commit: hex('f'), bench: 2345999, proposalId: first });
  });

  it('lets a reviewer reject a proposal and record an acceptance by hand, and nobody else', async () => {
    const p = (await submit({ title: 'Spam', repoUrl: 'https://github.com/eve/Stockfish', commit: hex('1') })).body;
    expect(p.status).toBe('submitted');
    expect((await post(`/proposals/${p.id}/reject`, { note: 'x' })).status).toBe(401);
    expect((await post(`/proposals/${p.id}/reject`, { note: 'Not a chess change.' }, { authorization: `Bearer ${reviewer}` })).status).toBe(200);
    expect((await post(`/proposals/${p.id}/reject`, { note: 'again' }, { authorization: `Bearer ${reviewer}` })).status).toBe(409);
    expect((await post(`/proposals/${p.id}/accept`, { note: 'merged by hand' }, { authorization: `Bearer ${reviewer}` })).status).toBe(409);
    // A revoked reviewer can do nothing more.
    const list = (await a.call('/reviewers')).body.items;
    await a.call(`/reviewers/${list[0].id}/revoke`, undefined, 'POST');
    expect((await post('/reviewers/me', {}, { authorization: `Bearer ${reviewer}` })).status).toBe(401);
  });
});

describe('rewards shop', () => {
  it('sells looks for points, once, only with enough points, and equips only what you own', async () => {
    const key = newRewardKey();
    const auth = { authorization: `Bearer ${key}` };
    expect((await post('/rewards/me', {})).status).toBe(401);
    expect(await rewards(key)).toMatchObject({ balance: 0, owned: expect.arrayContaining(['board-classic', 'pieces-classic']), equipped: { board: 'board-classic', pieces: 'pieces-classic', mods: [] } });
    expect((await post('/rewards/buy', { itemId: 'board-walnut' }, auth)).body.error.code).toBe('not_enough_points');
    expect((await post('/rewards/equip', { board: 'board-walnut', pieces: 'pieces-classic', mods: [] }, auth)).body.error.code).toBe('not_owned');

    // Earn 260 points by contributing results (1 each), then spend them.
    const builds = (await a.call('/builds')).body.items.filter((b: any) => !b.source && b.status === 'approved').map((b: any) => b.id);
    const x = await a.experiment(builds[0]); // the start position, where the stand-in output e2e4 is legal
    const w = await protocolWorker(srv.url, builds[0], { rewardKey: key });
    const c = await w.claim();
    expect((await w.submit(c)).body.status).toBe('accepted');
    sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) SELECT reward_account_id,'patch_passed',259,'test-grant',0 FROM workers WHERE id='${w.id}'`);
    expect((await rewards(key)).balance).toBe(260);
    expect(x).toMatch(/^exp_/);

    // 260 points earned in all is Bronze rank: 5% off, rounded up (150 -> 143, 75 -> 72).
    const bought = await post('/rewards/buy', { itemId: 'board-walnut' }, auth);
    expect(bought.body).toMatchObject({ balance: 117, rank: { id: 'bronze', discount: 5 }, owned: expect.arrayContaining(['board-walnut']) });
    expect((await post('/rewards/buy', { itemId: 'board-walnut' }, auth)).body.balance).toBe(117); // owned already: no second charge
    expect((await post('/rewards/buy', { itemId: 'mod-coordinates' }, auth)).body.balance).toBe(45);
    expect((await post('/rewards/buy', { itemId: 'pieces-gold' }, auth)).status).toBe(409);
    expect((await post('/rewards/buy', { itemId: 'nope' }, auth)).status).toBe(404);
    const eq = await post('/rewards/equip', { board: 'board-walnut', pieces: 'pieces-classic', mods: ['mod-coordinates'] }, auth);
    expect(eq.body.equipped).toEqual({ board: 'board-walnut', pieces: 'pieces-classic', finish: null, mods: ['mod-coordinates'], title: null, colors: null, finishWhite: null, finishBlack: null });
    expect((await rewards(key)).equipped.board).toBe('board-walnut');
    expect((await post('/rewards/equip', { board: 'pieces-classic', pieces: 'pieces-classic', mods: [] }, auth)).status).toBe(422);
    const items = (await a.call('/rewards/catalog')).body.items as any[];
    // Tens of boards and a separate kind for piece finishes, every item filed under a category.
    expect(items.filter(i => i.kind === 'board').length).toBeGreaterThanOrEqual(50);
    expect(items.filter(i => i.kind === 'finish').length).toBeGreaterThanOrEqual(25);
    expect(items.every(i => typeof i.category === 'string' && i.category.length > 0)).toBe(true);
  });

  it('ranks rise with every point earned, never fall with spending, and unlock items that cannot be bought', async () => {
    const key = newRewardKey(), auth = { authorization: `Bearer ${key}` };
    const fresh = await rewards(key);
    expect(fresh).toMatchObject({ lifetime: 0, rank: { id: 'apprentice', discount: 0 }, next: { id: 'bronze', at: 250 } });
    expect(fresh.owned).not.toContain('mod-finish-silver');
    expect((await post('/rewards/buy', { itemId: 'mod-finish-silver' }, auth)).body.error.code).toBe('earned_only');
    const acct = sql(dir, 'SELECT id FROM reward_accounts ORDER BY created_at DESC LIMIT 1')[0].results[0].id;
    const grant = (points: number, ref: string) => sql(dir, `INSERT INTO reward_ledger(account_id,kind,points,ref,at) VALUES('${acct}','patch_passed',${points},'${ref}',0)`);

    grant(1000, 'rank-1');
    const silver = await rewards(key);
    expect(silver).toMatchObject({ lifetime: 1000, rank: { id: 'silver', discount: 10 }, next: { id: 'gold', at: 5000 } });
    // Bronze and Silver items, and the Ruby finish from the Patch author badge; not yet the Gold board.
    expect(silver.owned).toEqual(expect.arrayContaining(['mod-finish-silver', 'mod-finish-gilded', 'mod-finish-ruby']));
    expect(silver.owned).not.toContain('board-lux-gold');
    const lapis = await post('/rewards/buy', { itemId: 'board-lux-lapis' }, auth); // 1100 at 10% off
    expect(lapis.body).toMatchObject({ balance: 10, lifetime: 1000, rank: { id: 'silver' } });

    expect((await post('/rewards/equip', { board: 'board-lux-lapis', pieces: 'pieces-classic', mods: ['mod-finish-silver', 'mod-finish-gilded'] }, auth)).status).toBe(422);
    const worn = await post('/rewards/equip', { board: 'board-lux-lapis', pieces: 'pieces-classic', mods: ['mod-finish-gilded'] }, auth);
    // Finishes used to be sent among the mods; that still works, and they come back as the finish.
    expect(worn.body.equipped).toEqual({ board: 'board-lux-lapis', pieces: 'pieces-classic', finish: 'mod-finish-gilded', mods: [], title: null, colors: null, finishWhite: null, finishBlack: null });
    const now = await post('/rewards/equip', { board: 'board-lux-lapis', pieces: 'pieces-classic', finish: 'mod-finish-ruby', mods: [] }, auth);
    expect(now.body.equipped).toMatchObject({ finish: 'mod-finish-ruby', mods: [] });
    expect((await post('/rewards/equip', { board: 'board-lux-lapis', pieces: 'pieces-classic', finish: 'mod-coordinates', mods: [] }, auth)).status).toBe(422);
    expect((await post('/rewards/equip', { board: 'board-lux-lapis', pieces: 'pieces-classic', finish: 'mod-finish-bronze', mods: [] }, auth)).body.error.code).toBe('not_owned');

    grant(74_000, 'rank-2');
    const gm = await rewards(key);
    expect(gm).toMatchObject({ lifetime: 75_000, balance: 74_010, rank: { id: 'grandmaster', discount: 25 }, next: null });
    expect(gm.owned).toEqual(expect.arrayContaining(['board-lux-gold', 'mod-aura', 'board-lux-grandmaster']));
    expect((await post('/rewards/buy', { itemId: 'board-lux-grandmaster' }, auth)).body.error.code).toBe('earned_only');
    expect((await a.call('/rewards/catalog')).body.ranks.map((r: any) => r.id)).toEqual(['apprentice', 'bronze', 'silver', 'gold', 'platinum', 'grandmaster']);
  });

  it('holds back floods: the same commit twice, and more than three open changes from one fork', async () => {
    const repoUrl = 'https://github.com/flood/Stockfish';
    for (const c of ['1', '2', '3']) expect((await submit({ repoUrl, commit: hex(c), title: `Change ${c}` })).status).toBe(201);
    expect((await submit({ repoUrl, commit: hex('1'), title: 'Again' })).body.error.code).toBe('owner_busy');
    const busy = await submit({ repoUrl, commit: hex('4'), title: 'Change 4' });
    expect(busy.status).toBe(429);
    expect(busy.body.error.message).toMatch(/limit is 3/);
    const one = (await a.call('/proposals')).body.items.find((p: any) => p.owner === 'flood' && p.commit === hex('1'));
    expect((await a.call(`/proposals/${one.id}/reject`, { note: "Spam" })).status).toBe(200);
    expect((await submit({ repoUrl, commit: hex('2'), title: 'Again' })).body.error.code).toBe('duplicate');
    expect((await submit({ repoUrl, commit: hex('5'), title: 'Change 5' })).status).toBe(201);
  });
});
