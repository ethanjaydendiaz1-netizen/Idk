// Code proposals and the main line: the last step of the breakthrough pipeline.
//
// 1. Anyone submits a proposal: the address of their fork and the commit with their change. Only text is stored; the server never
//    fetches, builds or runs it, and no contributor's device ever receives it.
// 2. An administrator reads the change, builds it, registers and approves the build like any other engine build, creates a match
//    with a sequential test and automatic confirmation (candidate in slot A, the current main line in slot B), and links it here.
// 3. The two-stage test decides (breakthroughs.ts). Both stages accept H1 and the main line is still the build it was tested
//    against: the candidate becomes the new main line, "shipped", with no further step. Otherwise the proposal failed, or, when the
//    main line moved on during the test, it needs rebasing and a new test, because it was never tested against what is current.
//
// "Shipped" means shipped inside this site: later proposals are tested against it. Nothing is sent to the engine's own project.
import { mainlineInput, proposalInput, proposalRejectInput, proposalTestInput } from '../shared/schemas.ts';
import { checkOrigin } from './auth.ts';
import { ApiError, json, newId, rateLimit, readBody, type Env } from './http.ts';
import { audit } from './registry.ts';

type Row = Record<string, any>;
/** Submitted proposals waiting for an administrator, at most; a bound on what an anonymous flood can store. */
const MAX_WAITING = 300;

const currentMainline = (env: Env, engineId: string) =>
  env.DB.prepare('SELECT * FROM mainline WHERE engine_id=? ORDER BY seq DESC LIMIT 1').bind(engineId).first<Row>();
const buildName = (col: string) => `(SELECT e.name || ' ' || v.version || ' (' || b.build_label || ')' FROM engine_builds b
  JOIN engine_versions v ON v.id=b.version_id JOIN engines e ON e.id=v.engine_id WHERE b.id=${col})`;
const buildEngine = (env: Env, buildId: string) => env.DB.prepare(`SELECT v.engine_id engineId, b.status FROM engine_builds b
  JOIN engine_versions v ON v.id=b.version_id WHERE b.id=?`).bind(buildId).first<{ engineId: string; status: string }>();

/** Public: the current main line of every engine that has one, where to fork it from, and the recent history. */
export async function listMainline(env: Env) {
  const rows = (await env.DB.prepare(`SELECT m.*, e.name engine, ${buildName('m.build_id')} build, p.title, p.author
    FROM mainline m JOIN engines e ON e.id=m.engine_id LEFT JOIN proposals p ON p.id=m.proposal_id ORDER BY m.seq DESC LIMIT 100`).all<Row>()).results;
  const seen = new Set<string>();
  const shape = (r: Row) => ({ engineId: r.engine_id, engine: r.engine, buildId: r.build_id, build: r.build, repoUrl: r.repo_url, sourceRef: r.source_ref,
    proposalId: r.proposal_id, title: r.title ?? null, author: r.author ?? null, breakthroughId: r.breakthrough_id, shippedAt: r.shipped_at });
  return json({
    current: rows.filter(r => !seen.has(r.engine_id) && seen.add(r.engine_id)).map(shape),
    history: rows.map(shape),
  });
}

/** Admin: start (or reset) an engine's main line at an approved build and the source it was built from. */
export async function setMainline(req: Request, env: Env) {
  const input = await readBody(req, mainlineInput);
  const b = await buildEngine(env, input.buildId);
  if (!b) throw new ApiError(404, 'not_found', 'There is no such build.');
  if (b.status !== 'approved') throw new ApiError(409, 'not_approved', 'Only an approved build can be the main line.');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO mainline(engine_id,build_id,repo_url,source_ref,shipped_at) VALUES(?,?,?,?,?)').bind(b.engineId, input.buildId, input.repoUrl, input.sourceRef, Date.now()),
    audit(env, 'mainline.set', input.buildId),
  ]);
  return json({ engineId: b.engineId, buildId: input.buildId }, 201);
}

/** Public, from this site's own pages: record a proposal. Stores text only. */
export async function submitProposal(req: Request, env: Env) {
  checkOrigin(req);
  const perMinute = env.ENVIRONMENT === 'development' && env.PROPOSALS_PER_MINUTE ? Number(env.PROPOSALS_PER_MINUTE) : 5;
  rateLimit(`proposal:${req.headers.get('cf-connecting-ip') ?? 'local'}`, perMinute);
  const input = await readBody(req, proposalInput);
  const engine = await env.DB.prepare('SELECT id FROM engines WHERE id=?').bind(input.engineId).first();
  if (!engine) throw new ApiError(404, 'not_found', 'There is no such engine.');
  const main = await currentMainline(env, input.engineId);
  if (!main) throw new ApiError(409, 'no_mainline', 'This engine has no main line yet, so there is nothing to test a change against.');
  const waiting = await env.DB.prepare("SELECT COUNT(*) n FROM proposals WHERE status='submitted'").first<{ n: number }>();
  if ((waiting?.n ?? 0) >= MAX_WAITING) throw new ApiError(503, 'queue_full', 'Too many proposals are waiting for review. Try again later.');
  const id = newId('prp'), now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO proposals(id,engine_id,title,description,author,repo_url,commit_sha,base_build_id,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'submitted',?,?)`).bind(id, input.engineId, input.title, input.description, input.author ?? null, input.repoUrl, input.commit, main.build_id, now, now),
    env.DB.prepare("INSERT INTO audit_events(at,actor,action,target) VALUES(?,'anonymous','proposal.submit',?)").bind(now, id),
  ]);
  return json({ id, status: 'submitted', baseBuildId: main.build_id }, 201);
}

/** Public: recent proposals and where each one stands. */
export async function listProposals(env: Env) {
  const rows = (await env.DB.prepare(`SELECT p.*, e.name engine, ${buildName('p.base_build_id')} base, ${buildName('p.candidate_build_id')} candidate,
    (SELECT confirmation_id FROM breakthroughs WHERE id=p.breakthrough_id) confirmation_id
    FROM proposals p JOIN engines e ON e.id=p.engine_id ORDER BY p.created_at DESC LIMIT 100`).all<Row>()).results;
  return json({ items: rows.map(r => ({
    id: r.id, engineId: r.engine_id, engine: r.engine, title: r.title, description: r.description, author: r.author, repoUrl: r.repo_url,
    commit: r.commit_sha, base: r.base, candidate: r.candidate, screeningId: r.screening_id, confirmationId: r.confirmation_id,
    breakthroughId: r.breakthrough_id, status: r.status, note: r.note, createdAt: r.created_at, updatedAt: r.updated_at,
  })) });
}

/** Admin: decline a proposal that is waiting, being tested or needs rebasing. */
export async function rejectProposal(req: Request, env: Env, id: string) {
  const { note } = await readBody(req, proposalRejectInput);
  const r = await env.DB.prepare("UPDATE proposals SET status='rejected', note=?, updated_at=? WHERE id=? AND status IN ('submitted','testing','needs_rebase')")
    .bind(note, Date.now(), id).run();
  if (r.meta.changes !== 1) throw new ApiError(409, 'illegal_transition', 'Only a proposal that is waiting, being tested or needs rebasing can be rejected.');
  await audit(env, 'proposal.reject', id).run();
  return json({ id, status: 'rejected' });
}

/**
 * Admin: link the two-stage test that decides a proposal. The experiment must be a match with a sequential test and automatic
 * confirmation that has not finished, with a build of the proposal's engine in slot A and the current main line in slot B.
 */
export async function linkTest(req: Request, env: Env, id: string) {
  const { experimentId } = await readBody(req, proposalTestInput);
  const p = await env.DB.prepare('SELECT * FROM proposals WHERE id=?').bind(id).first<Row>();
  if (!p) throw new ApiError(404, 'not_found', 'There is no such proposal.');
  if (p.status !== 'submitted') throw new ApiError(409, 'illegal_transition', 'Only a proposal waiting for review can be linked to a test.');
  const x = await env.DB.prepare('SELECT kind, status, config FROM experiments WHERE id=?').bind(experimentId).first<Row>();
  if (!x) throw new ApiError(404, 'not_found', 'There is no such experiment.');
  const config = JSON.parse(x.config);
  const problems: string[] = [];
  if (x.kind !== 'match' || !config.sprt || !config.confirm || config.confirmationOf) problems.push('a match with a sequential test and automatic confirmation');
  if (!['configured', 'validated', 'running'].includes(x.status)) problems.push('an experiment that has not finished');
  const slots = (await env.DB.prepare('SELECT slot, build_id FROM experiment_engines WHERE experiment_id=? ORDER BY slot').bind(experimentId).all<Row>()).results;
  const main = await currentMainline(env, p.engine_id);
  const candidate = slots[0] ? await buildEngine(env, slots[0].build_id) : null;
  if (!main) problems.push('a main line for this engine');
  else if (slots[1]?.build_id !== main.build_id) problems.push('the current main line in slot B');
  if (!candidate || candidate.engineId !== p.engine_id || slots[0]!.build_id === slots[1]?.build_id) problems.push('a different build of the same engine in slot A');
  if (problems.length) throw new ApiError(422, 'invalid_test', `The test needs ${problems.join('; ')}.`);
  const taken = await env.DB.prepare('SELECT id FROM proposals WHERE screening_id=?').bind(experimentId).first();
  if (taken) throw new ApiError(409, 'already_linked', 'That experiment already decides another proposal.');
  const r = await env.DB.prepare("UPDATE proposals SET status='testing', candidate_build_id=?, screening_id=?, base_build_id=?, updated_at=? WHERE id=? AND status='submitted'")
    .bind(slots[0]!.build_id, experimentId, main!.build_id, Date.now(), id).run();
  if (r.meta.changes !== 1) throw new ApiError(409, 'illegal_transition', 'The proposal changed meanwhile; reload and try again.');
  await audit(env, 'proposal.test', id).run();
  return json({ id, status: 'testing', screeningId: experimentId });
}

/**
 * Called once a stage of a two-stage test is decided (breakthroughs.ts). Does nothing for tests no proposal is linked to.
 * `passed` comes only after the confirmation accepted H1 and its breakthrough was recorded.
 */
export async function proposalDecided(env: Env, screeningId: string, outcome: 'passed' | 'failed', note: string) {
  const p = await env.DB.prepare("SELECT * FROM proposals WHERE screening_id=? AND status='testing'").bind(screeningId).first<Row>();
  if (!p) return;
  const now = Date.now();
  if (outcome === 'failed') {
    await env.DB.prepare("UPDATE proposals SET status='failed', note=?, updated_at=? WHERE id=? AND status='testing'").bind(note, now, p.id).run();
    return;
  }
  const brk = await env.DB.prepare('SELECT id FROM breakthroughs WHERE screening_id=?').bind(screeningId).first<{ id: string }>();
  // Ship only if the main line is still exactly what the candidate beat and the candidate is still approved; one statement, so two
  // proposals finishing together cannot both ship against the same base.
  const shipped = await env.DB.prepare(`INSERT INTO mainline(engine_id,build_id,repo_url,source_ref,proposal_id,breakthrough_id,shipped_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
    WHERE (SELECT build_id FROM mainline WHERE engine_id=?1 ORDER BY seq DESC LIMIT 1) = ?8
      AND EXISTS (SELECT 1 FROM engine_builds WHERE id=?2 AND status='approved')`)
    .bind(p.engine_id, p.candidate_build_id, p.repo_url, p.commit_sha, p.id, brk?.id ?? null, now, p.base_build_id).run();
  const ok = shipped.meta.changes === 1;
  const status = await buildEngine(env, p.candidate_build_id);
  await env.DB.batch([
    env.DB.prepare('UPDATE proposals SET status=?, note=?, breakthrough_id=?, updated_at=? WHERE id=?').bind(
      ok ? 'shipped' : status?.status !== 'approved' ? 'failed' : 'needs_rebase',
      ok ? `Passed both stages and is now the main line. ${note}`
        : status?.status !== 'approved' ? 'Passed both stages, but its build is no longer approved, so it was not shipped.'
        : 'Passed both stages, but the main line changed while it was being tested. Rebase the change onto the new main line and submit it again.',
      brk?.id ?? null, now, p.id),
    env.DB.prepare("INSERT INTO audit_events(at,actor,action,target,detail) VALUES(?,'auto',?,?,?)").bind(now, ok ? 'proposal.ship' : 'proposal.not_shipped', p.id, brk?.id ?? null),
  ]);
}
