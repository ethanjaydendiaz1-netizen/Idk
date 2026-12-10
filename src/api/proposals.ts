// Engine patches from forks: the last part of the breakthrough pipeline.
//
// 1. An author forks the engine, changes it, commits with the bench node count, and submits the fork address, commit and bench.
//    The server stores text only; it never fetches or builds anything.
// 2. If a reviewer has approved that fork owner before, the test starts at once; otherwise a reviewer reads the change first,
//    and approving it trusts the owner for later commits (only an owner can push to their repository).
// 3. The test is automatic and strict (PatchPolicy): candidate against the main line, time per move, a sequential test, then a
//    confirmation at a longer time. Opted-in desktop workers fetch the source, check that only C++ files under src/ differ from the
//    main line, build it in a sandbox, check the bench, and play. Two workers that cannot build or verify it fail the proposal.
// 4. Passed: the author is rewarded and told to open a pull request to the engine's own project, which tests it again its own way
//    (for Stockfish, fishtest). This site never submits anything there itself.
// 5. The author links the pull request; the server watches it. Merged: accepted, rewarded again, and the main line moves to the
//    merge commit when its message gives a bench. Closed without merging: declined. A reviewer can record an acceptance by hand.
import { canonicalJson, experimentInput, mainlineInput, ownerInput, patchPolicy, proposalAcceptInput, proposalInput, proposalRejectInput,
  repoOwner, reviewerInput, upstreamInput, type PatchPolicy } from '../shared/schemas.ts';
import { checkOrigin, requireReviewer } from './auth.ts';
import { ApiError, json, newId, rateLimit, readBody, sha256, type Env } from './http.ts';
import { audit, checkEngines, experimentHash } from './registry.ts';
import { accountFor, award, badges } from './rewards.ts';

type Row = Record<string, any>;
type Start = (env: Env, id: string) => Promise<Response>;
/** Submitted proposals waiting for a reviewer, at most; a bound on what an anonymous flood can store. */
const MAX_WAITING = 300;
/** Workers, each a different one, that must fail to build or verify a patch before it is failed. */
const FAILURES_TO_FAIL = 2;
const UPSTREAM_CHECK_MS = 30 * 60_000;

export function policy(env: Env): PatchPolicy {
  let raw: unknown = {};
  try { raw = env.PATCH_POLICY ? JSON.parse(env.PATCH_POLICY) : {}; } catch { throw new ApiError(500, 'bad_policy', 'PATCH_POLICY is not valid JSON.'); }
  const p = patchPolicy.safeParse(raw);
  if (!p.success) throw new ApiError(500, 'bad_policy', `PATCH_POLICY: ${p.error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  return p.data;
}

const log = (env: Env, experimentId: string, event: string, detail: string, level: 'info' | 'warn' = 'info') =>
  env.DB.prepare('INSERT INTO experiment_logs(experiment_id,at,level,event,detail) VALUES(?,?,?,?,?)').bind(experimentId, Date.now(), level, event, detail);
const auditBy = (env: Env, actor: string, action: string, target: string, detail: string | null = null) =>
  env.DB.prepare('INSERT INTO audit_events(at,actor,action,target,detail) VALUES(?,?,?,?,?)').bind(Date.now(), actor, action, target, detail);
const setStatus = (env: Env, id: string, from: string[], to: string, note: string) =>
  env.DB.prepare(`UPDATE proposals SET status=?, note=?, updated_at=? WHERE id=? AND status IN (${from.map(() => '?').join(',')})`).bind(to, note, Date.now(), id, ...from);

const currentMainline = (env: Env, engineId: string) =>
  env.DB.prepare('SELECT * FROM mainline WHERE engine_id=? ORDER BY seq DESC LIMIT 1').bind(engineId).first<Row>();
const buildName = (col: string) => `(SELECT e.name || ' ' || b.build_label FROM engine_builds b JOIN engine_versions v ON v.id=b.version_id
  JOIN engines e ON e.id=v.engine_id WHERE b.id=${col})`;

/**
 * The statements that create a build made from source by workers. Approved at once: a main line build is set by the
 * administrator, and a patch build exists only after a reviewer approved its owner, and runs only in the workers' sandbox.
 */
async function sourceBuild(env: Env, engineId: string, s: { repoUrl: string; commit: string; bench: number; baseBuildId: string | null }, label: string) {
  let version = await env.DB.prepare("SELECT id FROM engine_versions WHERE engine_id=? AND version='source'").bind(engineId).first<{ id: string }>();
  if (!version) {
    await env.DB.prepare("INSERT OR IGNORE INTO engine_versions(id,engine_id,version,created_at) VALUES(?,?,'source',?)").bind(newId('ver'), engineId, Date.now()).run();
    version = await env.DB.prepare("SELECT id FROM engine_versions WHERE engine_id=? AND version='source'").bind(engineId).first<{ id: string }>();
  }
  const id = newId('bld');
  const capabilities = { multipv: true, searchmoves: true, wdl: true, limits: ['nodes', 'depth', 'movetime'], repeatable: 'no', idName: 'built from source', source: true };
  return { id, statements: [
    env.DB.prepare(`INSERT INTO engine_builds(id,version_id,build_label,environment,platforms,requirements,capabilities,provenance,status,uci_options,last_tested_at)
      VALUES(?,?,?,'native','linux',?,?,?,'approved',?,?)`).bind(id, version!.id, label.slice(0, 100),
      'Built from source by desktop workers that opted in to community patches, in a sandbox with no network and no access to their files.',
      JSON.stringify(capabilities), `Source ${s.repoUrl} at ${s.commit}, bench ${s.bench}. Every worker builds it and checks the bench before playing.`,
      JSON.stringify(['Threads', 'Hash', 'MultiPV']), Date.now()),
    env.DB.prepare('INSERT INTO source_builds(build_id,repo_url,commit_sha,bench,base_build_id) VALUES(?,?,?,?,?)').bind(id, s.repoUrl, s.commit, s.bench, s.baseBuildId),
  ] };
}

// ---- main line ----

/** Public: each engine's current main line (the code to fork and test against) and the recent history. */
export async function listMainline(env: Env) {
  const rows = (await env.DB.prepare(`SELECT m.*, e.name engine, ${buildName('m.build_id')} build, p.title, p.author
    FROM mainline m JOIN engines e ON e.id=m.engine_id LEFT JOIN proposals p ON p.id=m.proposal_id ORDER BY m.seq DESC LIMIT 100`).all<Row>()).results;
  const seen = new Set<string>();
  const shape = (r: Row) => ({ engineId: r.engine_id, engine: r.engine, buildId: r.build_id, build: r.build, repoUrl: r.repo_url, commit: r.commit_sha,
    bench: r.bench, upstreamUrl: r.upstream_url, proposalId: r.proposal_id, title: r.title ?? null, author: r.author ?? null, note: r.note, setAt: r.set_at });
  let test: Omit<PatchPolicy, 'positions'> | null = null;
  try { const { positions: _, ...rest } = policy(env); test = rest; } catch { /* shown as unknown; starting a test reports the error */ }
  return json({ current: rows.filter(r => !seen.has(r.engine_id) && seen.add(r.engine_id)).map(shape), history: rows.map(shape), policy: test });
}

/** Admin: start or move an engine's main line to a commit (for Stockfish, normally a commit of official master). */
export async function setMainline(req: Request, env: Env) {
  const input = await readBody(req, mainlineInput);
  if (!(await env.DB.prepare('SELECT 1 FROM engines WHERE id=?').bind(input.engineId).first())) throw new ApiError(404, 'not_found', 'There is no such engine.');
  const b = await sourceBuild(env, input.engineId, { repoUrl: input.repoUrl, commit: input.commit, bench: input.bench, baseBuildId: null }, `main line ${input.commit.slice(0, 12)}`);
  await env.DB.batch([
    ...b.statements,
    env.DB.prepare('INSERT INTO mainline(engine_id,build_id,repo_url,commit_sha,bench,upstream_url,note,set_at) VALUES(?,?,?,?,?,?,?,?)')
      .bind(input.engineId, b.id, input.repoUrl, input.commit, input.bench, input.upstreamUrl, input.note, Date.now()),
    audit(env, 'mainline.set', b.id),
  ]);
  return json({ engineId: input.engineId, buildId: b.id }, 201);
}

// ---- proposals ----

/** Public, from this site's own pages: record a proposal; start its test at once if its fork owner is trusted. Stores text only. */
export async function submitProposal(req: Request, env: Env, start: Start) {
  checkOrigin(req);
  const perMinute = env.ENVIRONMENT === 'development' && env.PROPOSALS_PER_MINUTE ? Number(env.PROPOSALS_PER_MINUTE) : 5;
  rateLimit(`proposal:${req.headers.get('cf-connecting-ip') ?? 'local'}`, perMinute);
  const input = await readBody(req, proposalInput);
  const pol = policy(env);
  if (pol.paused) throw new ApiError(503, 'submissions_paused', 'Submissions are paused by the site owner. Try again later.');
  if (!(await env.DB.prepare('SELECT 1 FROM engines WHERE id=?').bind(input.engineId).first())) throw new ApiError(404, 'not_found', 'There is no such engine.');
  const main = await currentMainline(env, input.engineId);
  if (!main) throw new ApiError(409, 'no_mainline', 'This engine has no main line yet, so there is nothing to test a change against.');
  if (input.commit === main.commit_sha) throw new ApiError(422, 'validation_failed', 'commit: that is the main line itself, not a change to it.');
  const waiting = await env.DB.prepare("SELECT COUNT(*) n FROM proposals WHERE status='submitted'").first<{ n: number }>();
  if ((waiting?.n ?? 0) >= MAX_WAITING) throw new ApiError(503, 'queue_full', 'Too many proposals are waiting for review. Try again later.');
  const { host, owner } = repoOwner(input.repoUrl);
  const open = await env.DB.prepare("SELECT COUNT(*) n FROM proposals WHERE repo_host=? AND repo_owner=? AND status IN ('submitted','testing')").bind(host, owner).first<{ n: number }>();
  if ((open?.n ?? 0) >= pol.perOwnerOpen) throw new ApiError(429, 'owner_busy', `This fork already has ${open!.n} changes waiting or under test; the limit is ${pol.perOwnerOpen}. Submit again when one finishes.`);
  const dup = await env.DB.prepare("SELECT 1 FROM proposals WHERE repo_host=? AND repo_owner=? AND commit_sha=? AND status NOT IN ('rejected','failed','declined')").bind(host, owner, input.commit).first();
  if (dup) throw new ApiError(409, 'duplicate', 'This commit from this fork was already submitted.');
  const account = input.rewardKey ? await accountFor(env, input.rewardKey) : null;
  const id = newId('prp'), now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO proposals(id,engine_id,title,description,author,repo_url,repo_host,repo_owner,commit_sha,bench,account_id,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,'submitted',?,?)`).bind(id, input.engineId, input.title, input.description, input.author ?? null, input.repoUrl, host, owner,
      input.commit, input.bench, account, now, now),
    auditBy(env, 'anonymous', 'proposal.submit', id),
  ]);
  const trusted = await env.DB.prepare('SELECT 1 FROM trusted_owners WHERE host=? AND owner=? AND revoked_at IS NULL').bind(host, owner).first();
  if (trusted) await startPatchTest(env, id, 'trusted owner', start);
  const after = await env.DB.prepare('SELECT status FROM proposals WHERE id=?').bind(id).first<{ status: string }>();
  return json({ id, status: after!.status }, 201);
}

/** Public: recent proposals and where each stands. Reward accounts are never shown, only their badges. */
export async function listProposals(env: Env) {
  const rows = (await env.DB.prepare(`SELECT p.*, e.name engine, ${buildName('p.base_build_id')} base, ${buildName('p.candidate_build_id')} candidate,
    (SELECT confirmation_id FROM breakthroughs WHERE id=p.breakthrough_id) confirmation_id,
    (SELECT detail FROM experiment_logs WHERE experiment_id=p.screening_id AND event='confirmation.created' LIMIT 1) confirmation_started,
    (SELECT upstream_url FROM mainline m WHERE m.engine_id=p.engine_id ORDER BY seq DESC LIMIT 1) upstream_url
    FROM proposals p JOIN engines e ON e.id=p.engine_id ORDER BY p.created_at DESC LIMIT 100`).all<Row>()).results;
  const marks = await badges(env, rows.map(r => r.account_id).filter(Boolean));
  return json({ items: rows.map(r => ({
    id: r.id, engineId: r.engine_id, engine: r.engine, title: r.title, description: r.description, author: r.author, badges: r.account_id ? marks.get(r.account_id) ?? [] : [],
    repoUrl: r.repo_url, owner: r.repo_owner, commit: r.commit_sha, bench: r.bench, base: r.base, candidate: r.candidate,
    screeningId: r.screening_id, confirmationId: r.confirmation_id ?? r.confirmation_started ?? null, breakthroughId: r.breakthrough_id,
    status: r.status, note: r.note, upstreamUrl: r.upstream_url, upstreamPr: r.upstream_pr, createdAt: r.created_at, updatedAt: r.updated_at,
  })) });
}

/**
 * Creates and starts the strict two-stage test of a proposal against the current main line. Any problem fails the proposal
 * with the reason, rather than leaving it waiting.
 */
async function startPatchTest(env: Env, id: string, by: string, start: Start) {
  const p = await env.DB.prepare('SELECT * FROM proposals WHERE id=?').bind(id).first<Row>();
  if (!p || p.status !== 'submitted') return;
  const fail = (why: string) => setStatus(env, id, ['submitted'], 'failed', why).run();
  const main = await currentMainline(env, p.engine_id);
  if (!main) return fail('The engine has no main line to test against.');
  let pol: PatchPolicy;
  try { pol = policy(env); } catch (e) { return fail((e as Error).message); }
  const cand = await sourceBuild(env, p.engine_id, { repoUrl: p.repo_url, commit: p.commit_sha, bench: p.bench, baseBuildId: main.build_id }, `patch ${p.commit_sha.slice(0, 12)} (${id.slice(-8)})`);
  const seed = parseInt((await sha256(`patch:${id}`)).slice(0, 7), 16);
  const parsed = experimentInput.safeParse({
    kind: 'match', name: `Patch: ${p.title}`.slice(0, 120), seed, games: pol.games, positions: pol.positions, ...(pol.randomPlies ? { randomPlies: pol.randomPlies } : {}),
    description: `Automatic test of proposal ${id}: ${p.repo_url} at ${p.commit_sha} against the main line ${main.commit_sha}.`,
    researchQuestion: 'Does this change make the engine stronger at this time per move?',
    engines: [cand.id, main.build_id].map(buildId => ({ buildId, limit: { type: 'movetime', value: pol.movetimeMs } })),
    sprt: { elo0: pol.elo0, elo1: pol.elo1, alpha: pol.alpha, beta: pol.beta }, confirm: { factor: pol.confirmFactor },
    ...(pol.maxWorkerShare < 1 ? { maxWorkerShare: pol.maxWorkerShare } : {}),
    ...(p.author ? { author: p.author } : {}),
  });
  if (!parsed.success) return fail(`The test could not be configured: ${parsed.error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  const input = parsed.data;
  const xid = newId('exp'), now = Date.now();
  await env.DB.batch([
    ...cand.statements,
    env.DB.prepare(`INSERT INTO experiments(id,kind,name,description,research_question,config,config_hash,seed,status,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,'configured','auto',?)`).bind(xid, input.kind, input.name, input.description, input.researchQuestion,
      canonicalJson({ ...input, proposalId: id }), await experimentHash(input), input.seed, now),
    ...input.engines.map((e, i) => env.DB.prepare('INSERT INTO experiment_engines(experiment_id,slot,build_id,search_limit) VALUES(?,?,?,?)').bind(xid, i, e.buildId, JSON.stringify(e.limit))),
    log(env, xid, 'experiment.created', `test of proposal ${id}`),
    env.DB.prepare("UPDATE proposals SET status='testing', note=?, reviewed_by=?, base_build_id=?, candidate_build_id=?, screening_id=?, updated_at=? WHERE id=? AND status='submitted'")
      .bind(`Testing at ${pol.movetimeMs} ms a move, then ${pol.movetimeMs * pol.confirmFactor} ms.`, by, main.build_id, cand.id, xid, now, id),
    auditBy(env, 'auto', 'proposal.test', id, xid),
  ]);
  try { await checkEngines(env, input.engines); await start(env, xid); }
  catch (e) {
    await env.DB.batch([setStatus(env, id, ['testing'], 'failed', `The test could not start: ${e instanceof ApiError ? e.message : String(e)}`),
      log(env, xid, 'experiment.not_started', String(e), 'warn')]);
  }
}

/** Reviewer: the change is fine to run; its fork owner is trusted from now on, and the test starts. */
export async function approveProposal(req: Request, env: Env, id: string, start: Start) {
  const by = await requireReviewer(req, env);
  const p = await env.DB.prepare('SELECT repo_host, repo_owner, status FROM proposals WHERE id=?').bind(id).first<Row>();
  if (!p) throw new ApiError(404, 'not_found', 'There is no such proposal.');
  if (p.status !== 'submitted') throw new ApiError(409, 'illegal_transition', 'Only a proposal waiting for review can be approved.');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO trusted_owners(host,owner,approved_by,approved_at) VALUES(?,?,?,?)
      ON CONFLICT(host,owner) DO UPDATE SET approved_by=excluded.approved_by, approved_at=excluded.approved_at, revoked_at=NULL`).bind(p.repo_host, p.repo_owner, by, Date.now()),
    auditBy(env, by, 'proposal.approve', id, `${p.repo_host}/${p.repo_owner}`),
  ]);
  await startPatchTest(env, id, by, start);
  return json((await env.DB.prepare('SELECT id, status, note FROM proposals WHERE id=?').bind(id).first())!);
}

/** Reviewer: decline a proposal that has not finished testing. */
export async function rejectProposal(req: Request, env: Env, id: string) {
  const by = await requireReviewer(req, env);
  const { note } = await readBody(req, proposalRejectInput);
  const r = await setStatus(env, id, ['submitted', 'testing'], 'rejected', note).run();
  if (r.meta.changes !== 1) throw new ApiError(409, 'illegal_transition', 'Only a proposal that is waiting or being tested can be rejected.');
  await auditBy(env, by, 'proposal.reject', id).run();
  return json({ id, status: 'rejected' });
}

/** Reviewer: record that the engine's project took the change, when that cannot be seen from a merged pull request. */
export async function acceptProposal(req: Request, env: Env, id: string) {
  const by = await requireReviewer(req, env);
  const { note } = await readBody(req, proposalAcceptInput);
  const p = await env.DB.prepare('SELECT account_id FROM proposals WHERE id=?').bind(id).first<Row>();
  if (!p) throw new ApiError(404, 'not_found', 'There is no such proposal.');
  const r = await setStatus(env, id, ['passed', 'upstream', 'declined'], 'accepted', `Accepted upstream (recorded by a reviewer): ${note}`).run();
  if (r.meta.changes !== 1) throw new ApiError(409, 'illegal_transition', 'Only a change that passed the test can be recorded as accepted upstream.');
  await env.DB.batch([award(env, p.account_id, 'upstream_accepted', id), auditBy(env, by, 'proposal.accept', id, note)]);
  return json({ id, status: 'accepted' });
}

/** Public: fork owners whose commits are tested without review. */
export async function listTrusted(env: Env) {
  const rows = (await env.DB.prepare('SELECT host, owner, approved_at FROM trusted_owners WHERE revoked_at IS NULL ORDER BY approved_at DESC LIMIT 500').all<Row>()).results;
  return json({ items: rows.map(r => ({ host: r.host, owner: r.owner, approvedAt: r.approved_at })) });
}

/** Reviewer: stop trusting a fork owner. Tests already running continue; a reviewer can reject them. */
export async function revokeOwner(req: Request, env: Env) {
  const by = await requireReviewer(req, env);
  const { host, owner } = await readBody(req, ownerInput);
  await env.DB.batch([
    env.DB.prepare('UPDATE trusted_owners SET revoked_at=? WHERE host=? AND owner=? AND revoked_at IS NULL').bind(Date.now(), host, owner),
    auditBy(env, by, 'owner.revoke', `${host}/${owner}`),
  ]);
  return json({ host, owner, trusted: false });
}

// ---- reviewers ----

export async function createReviewer(req: Request, env: Env) {
  const { name } = await readBody(req, reviewerInput);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = 'ucrn_rv_' + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const id = newId('rev');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO reviewers(id,name,token_hash,created_at) VALUES(?,?,?,?)').bind(id, name, await sha256(token), Date.now()),
    audit(env, 'reviewer.create', id),
  ]);
  return json({ id, name, token }, 201);
}
export async function listReviewers(env: Env) {
  const rows = (await env.DB.prepare('SELECT id, name, created_at, revoked_at FROM reviewers ORDER BY created_at DESC LIMIT 200').all<Row>()).results;
  return json({ items: rows.map(r => ({ id: r.id, name: r.name, createdAt: r.created_at, revokedAt: r.revoked_at })) });
}
export async function revokeReviewer(env: Env, id: string) {
  const r = await env.DB.prepare('UPDATE reviewers SET revoked_at=? WHERE id=? AND revoked_at IS NULL').bind(Date.now(), id).run();
  if (r.meta.changes !== 1) throw new ApiError(404, 'not_found', 'No active reviewer with that id.');
  await audit(env, 'reviewer.revoke', id).run();
  return json({ id, revoked: true });
}
/** Who a reviewer token belongs to, so the page can show it is signed in. */
export async function reviewerMe(req: Request, env: Env) {
  const by = await requireReviewer(req, env);
  if (by === 'admin') return json({ admin: true, name: 'Administrator' });
  const r = await env.DB.prepare('SELECT id, name FROM reviewers WHERE id=?').bind(by.slice('reviewer:'.length)).first<Row>();
  return json({ admin: false, id: r!.id, name: r!.name });
}

// ---- results of the test ----

/**
 * Called once a stage of a proposal's two-stage test is decided (breakthroughs.ts). Does nothing for tests of no proposal.
 * `passed` comes only after the confirmation accepted H1 and its breakthrough was recorded.
 */
export async function proposalDecided(env: Env, screeningId: string, outcome: 'passed' | 'failed', note: string) {
  const p = await env.DB.prepare("SELECT * FROM proposals WHERE screening_id=? AND status='testing'").bind(screeningId).first<Row>();
  if (!p) return;
  if (outcome === 'failed') { await setStatus(env, p.id, ['testing'], 'failed', note).run(); return; }
  const brk = await env.DB.prepare('SELECT id FROM breakthroughs WHERE screening_id=?').bind(screeningId).first<{ id: string }>();
  await env.DB.batch([
    env.DB.prepare("UPDATE proposals SET status='passed', breakthrough_id=?, note=?, updated_at=? WHERE id=? AND status='testing'").bind(brk?.id ?? null,
      `Passed both stages (${note}) Next: open a pull request to the engine's own project, test it there (for Stockfish, on fishtest), and link the pull request here.`, Date.now(), p.id),
    award(env, p.account_id, 'patch_passed', p.id),
    auditBy(env, 'auto', 'proposal.pass', p.id, brk?.id ?? null),
  ]);
}

/**
 * A worker could not fetch, check, build or verify a source build (worker release detail "patch check failed (bld_…): …").
 * Recorded once per worker; when enough different workers agree about a patch build, its proposal fails and its tests stop.
 */
export async function patchFailed(env: Env, buildId: string, workerId: string, detail: string, cancel: (id: string) => Promise<unknown>) {
  await env.DB.prepare('INSERT OR IGNORE INTO patch_reports(build_id,worker_id,detail,at) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM source_builds WHERE build_id=?)')
    .bind(buildId, workerId, detail.slice(0, 300), Date.now(), buildId).run();
  const n = await env.DB.prepare('SELECT COUNT(*) n FROM patch_reports WHERE build_id=?').bind(buildId).first<{ n: number }>();
  if ((n?.n ?? 0) < FAILURES_TO_FAIL) return;
  const p = await env.DB.prepare("SELECT id, screening_id FROM proposals WHERE candidate_build_id=? AND status='testing'").bind(buildId).first<Row>();
  if (!p) return;
  const r = await setStatus(env, p.id, ['testing'], 'failed', `${FAILURES_TO_FAIL} workers could not use this commit. One said: ${detail.replace(/^patch check failed \([^)]*\):\s*/, '')}`).run();
  if (r.meta.changes !== 1) return;
  const confirmation = await env.DB.prepare("SELECT detail FROM experiment_logs WHERE experiment_id=? AND event='confirmation.created'").bind(p.screening_id).first<{ detail: string }>();
  for (const x of [p.screening_id, confirmation?.detail]) if (x) await cancel(x).catch(() => {});
}

// ---- upstream ----

async function github(env: Env, path: string): Promise<any | null> {
  const base = env.ENVIRONMENT === 'development' && env.GITHUB_API ? env.GITHUB_API : 'https://api.github.com';
  const res = await fetch(base + path, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'ucrn-proposals', ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}) } });
  if (res.status === 404) return null;
  if (!res.ok) throw new ApiError(502, 'upstream_unavailable', `GitHub answered ${res.status}. Try again later.`);
  return res.json();
}

/** Looks at the linked pull request once and moves the proposal on if it was merged or closed. */
async function checkUpstream(env: Env, p: Row): Promise<string> {
  const up = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(p.upstream_url ?? '');
  if (!up) return p.status;
  const pr = await github(env, `/repos/${up[1]}/${up[2]}/pulls/${p.upstream_pr}`);
  const now = Date.now();
  if (!pr) { await setStatus(env, p.id, ['upstream'], 'passed', 'The linked pull request was not found. Link it again.').run(); return 'passed'; }
  if (pr.merged === true) {
    const stmts = [setStatus(env, p.id, ['upstream'], 'accepted', `Merged upstream in pull request #${p.upstream_pr}.`), award(env, p.account_id, 'upstream_accepted', p.id, now),
      auditBy(env, 'auto', 'proposal.upstream_merged', p.id, String(p.upstream_pr))];
    // The main line follows the engine's project: move it to the merge commit, when that commit says its bench.
    const sha = typeof pr.merge_commit_sha === 'string' && /^[0-9a-f]{40}$/.test(pr.merge_commit_sha) ? pr.merge_commit_sha : null;
    const commit = sha ? await github(env, `/repos/${up[1]}/${up[2]}/commits/${sha}`).catch(() => null) : null;
    const bench = /\bBench:\s*(\d{1,12})\b/i.exec(commit?.commit?.message ?? '')?.[1];
    if (sha && bench) {
      const b = await sourceBuild(env, p.engine_id, { repoUrl: p.upstream_url, commit: sha, bench: Number(bench), baseBuildId: null }, `main line ${sha.slice(0, 12)}`);
      stmts.push(...b.statements, env.DB.prepare('INSERT INTO mainline(engine_id,build_id,repo_url,commit_sha,bench,upstream_url,proposal_id,note,set_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .bind(p.engine_id, b.id, p.upstream_url, sha, Number(bench), p.upstream_url, p.id, `After pull request #${p.upstream_pr} was merged.`, now));
    }
    await env.DB.batch(stmts);
    return 'accepted';
  }
  if (pr.state === 'closed') {
    await env.DB.batch([setStatus(env, p.id, ['upstream'], 'declined', `Pull request #${p.upstream_pr} was closed without merging. A reviewer can still record an acceptance if the change went in another way.`),
      auditBy(env, 'auto', 'proposal.upstream_closed', p.id, String(p.upstream_pr))]);
    return 'declined';
  }
  await env.DB.prepare('UPDATE proposals SET upstream_checked_at=? WHERE id=?').bind(now, p.id).run();
  return 'upstream';
}

/**
 * Public, from this site's pages: link the pull request of a passed change. Accepted only if the pull request is on the engine's
 * own repository and comes from the proposal's fork owner, so nobody can claim another person's merged work.
 */
export async function linkUpstream(req: Request, env: Env, id: string) {
  checkOrigin(req);
  rateLimit(`upstream:${req.headers.get('cf-connecting-ip') ?? 'local'}`, 10);
  const { url } = await readBody(req, upstreamInput);
  const p = await env.DB.prepare(`SELECT p.*, (SELECT upstream_url FROM mainline m WHERE m.engine_id=p.engine_id ORDER BY seq DESC LIMIT 1) upstream_url
    FROM proposals p WHERE p.id=?`).bind(id).first<Row>();
  if (!p) throw new ApiError(404, 'not_found', 'There is no such proposal.');
  if (p.status !== 'passed') throw new ApiError(409, 'illegal_transition', 'Only a change that passed the test can be linked to a pull request.');
  if (!/^https:\/\/github\.com\//.test(p.upstream_url ?? '')) throw new ApiError(409, 'not_supported', 'Pull requests are checked automatically only on GitHub. Ask a reviewer to record the result.');
  const m = new RegExp(`^${p.upstream_url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/pull/(\\d{1,9})/?$`).exec(url);
  if (!m) throw new ApiError(422, 'validation_failed', `url: must be a pull request on ${p.upstream_url}, like ${p.upstream_url}/pull/1234.`);
  const [, o, r] = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(p.upstream_url)!;
  const pr = await github(env, `/repos/${o}/${r}/pulls/${m[1]}`);
  if (!pr) throw new ApiError(404, 'not_found', 'GitHub has no such pull request.');
  if (p.repo_host !== 'github.com' || String(pr.head?.repo?.owner?.login ?? '').toLowerCase() !== p.repo_owner)
    throw new ApiError(409, 'not_your_pull_request', `That pull request does not come from ${p.repo_host}/${p.repo_owner}, the fork this change was tested from.`);
  const now = Date.now();
  const linked = await env.DB.prepare("UPDATE proposals SET status='upstream', upstream_pr=?, upstream_checked_at=NULL, note=?, updated_at=? WHERE id=? AND status='passed'")
    .bind(Number(m[1]), `Waiting for the engine's project to decide pull request #${m[1]}. Checked every ${UPSTREAM_CHECK_MS / 60_000} minutes.`, now, id).run();
  if (linked.meta.changes !== 1) throw new ApiError(409, 'illegal_transition', 'The proposal changed meanwhile; reload and try again.');
  await auditBy(env, 'anonymous', 'proposal.upstream_link', id, String(m[1])).run();
  const status = await checkUpstream(env, { ...p, status: 'upstream', upstream_pr: Number(m[1]) });
  return json({ id, status, upstreamPr: Number(m[1]) });
}

/**
 * Every minute (worker.ts scheduled): fail tests that ended without a decision, and look at a few linked pull requests.
 * Errors are logged, not thrown, so one bad row cannot stop the rest.
 */
export async function sweep(env: Env) {
  const now = Date.now();
  const testing = (await env.DB.prepare(`SELECT p.id, COALESCE((SELECT detail FROM experiment_logs WHERE experiment_id=p.screening_id AND event='confirmation.created' LIMIT 1), p.screening_id) stage
    FROM proposals p WHERE p.status='testing' AND p.screening_id IS NOT NULL LIMIT 50`).all<Row>()).results;
  for (const t of testing) {
    const x = await env.DB.prepare('SELECT status, completed_at FROM experiments WHERE id=?').bind(t.stage).first<Row>();
    // A minute's grace: a screening that just accepted H1 creates its confirmation in the same request that completes it.
    if (x && ['completed', 'cancelled', 'failed'].includes(x.status) && (x.completed_at ?? 0) < now - 60_000)
      await setStatus(env, t.id, ['testing'], 'failed', `The test ended (${x.status}) without the sequential test accepting the change.`).run();
  }
  const every = env.ENVIRONMENT === 'development' && env.UPSTREAM_CHECK_MS ? Number(env.UPSTREAM_CHECK_MS) : UPSTREAM_CHECK_MS;
  const due = (await env.DB.prepare(`SELECT p.*, (SELECT upstream_url FROM mainline m WHERE m.engine_id=p.engine_id ORDER BY seq DESC LIMIT 1) upstream_url
    FROM proposals p WHERE p.status='upstream' AND COALESCE(p.upstream_checked_at, 0) < ? ORDER BY COALESCE(p.upstream_checked_at, 0) LIMIT 3`).bind(now - every).all<Row>()).results;
  for (const p of due) await checkUpstream(env, p).catch(e => console.error(JSON.stringify({ event: 'upstream.check_failed', proposal: p.id, error: String(e) })));
}
