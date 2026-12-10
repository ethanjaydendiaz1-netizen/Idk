import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { analysisOutput, canonicalJson, claimInput, DEFAULT_RESOURCES, gameOutput, progressInput, registerInput, releaseInput, resourcePayload, submitInput } from '../shared/schemas.ts';
import { fingerprint, validateAnalysis, type AnalysisOutput } from '../shared/validate.ts';
import { checkGame, GameState, MAX_PLIES } from '../shared/game.ts';
import { disagreement, MIN_CROSS_NODES, PV_PLIES, SCORER_VERSION, smallerBudgets, WEIGHTS, type Fact, type Side } from '../shared/disagreement.ts';
import { matchPackage } from '../shared/release.ts';
import { extendOpening, openingOrder } from '../shared/openings.ts';
import { matchStats, pairTotals, type GameRow } from '../shared/stats.ts';
import { countPairs, sprtState, type SprtConfig } from '../shared/sprt.ts';
import { fromWhite, parseOption, replay, summarise } from '../shared/uci.ts';
import { isAdmin } from './auth.ts';
import { afterDecision } from './breakthroughs.ts';
import { patchFailed } from './proposals.ts';
import { accountFor } from './rewards.ts';
import { ApiError, json, newId, rateLimit, readBody, sha256, type Env } from './http.ts';

type Row = Record<string, any>;
const TOKEN_MS = 3_600_000;
const LEASE_SECONDS = 90;
const LEASE_TOTAL_MS = 600_000;
const GAME_LEASE_TOTAL_MS = 1_800_000; // a whole game is one job
const MAX_JOBS = 500;
/** A match with a sequential test may run longer, so a strict test can reach a decision (schemas.ts allows such games). */
const MAX_GAMES = 2000;
// Each result is parsed and replayed on the way out: 50 measured about 10 ms of CPU, the free plan's whole allowance.
const PAGE = 20;
const MAX_ACTIVE_WORKERS = 500;
const BLOCK_AFTER_REJECTIONS = 5;
const FINAL = "('completed','failed','cancelled')";

const dev = (env: Env) => env.ENVIRONMENT === 'development';
const leaseMs = (env: Env) => (dev(env) && env.LEASE_SECONDS ? Math.min(600, Math.max(1, Number(env.LEASE_SECONDS))) : LEASE_SECONDS) * 1000;
const secret = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
const log = (event: string, detail: object) => console.log(JSON.stringify({ event, ...detail }));
const experimentLog = (env: Env, experimentId: string, event: string, detail: string, level = 'info') =>
  env.DB.prepare('INSERT INTO experiment_logs(experiment_id,at,level,event,detail) VALUES(?,?,?,?,?)').bind(experimentId, Date.now(), level, event, detail);

/** A safety stop for a stuck engine. Node limits allow for a device as slow as 100,000 nodes a second, within the lease cap. */
const wallTimeout = (l: { type: string; value: number }) =>
  l.type === 'movetime' ? l.value + 10_000 : l.type === 'nodes' ? Math.min(540_000, Math.max(120_000, Math.ceil(l.value / 100))) : 120_000;

// Comparisons: the restricted searches wait as "queued" until both engines have chosen a move.
const SETTLE_STEPS = 3;
const WAITING = "state='queued' AND json_extract(payload,'$.role') IN ('own','other')";
const MAINS = `FROM jobs m LEFT JOIN analyses a ON a.job_id=m.id WHERE m.experiment_id=jobs.experiment_id AND json_extract(m.payload,'$.role')='main'
  AND json_extract(m.payload,'$.pos')=json_extract(jobs.payload,'$.pos')`;
const BOTH_DONE = `(SELECT COUNT(*) ${MAINS} AND m.state='completed')=2`;
const MOVES_DIFFER = `(SELECT COUNT(DISTINCT a.best_move) ${MAINS})=2`;

/**
 * Everything that follows from jobs changing state, run inside the same transaction as the change:
 * release or drop restricted searches, then close finished experiments.
 */
const settle = (env: Env, now: number) => [
  env.DB.prepare(`UPDATE jobs SET state='available', payload=json_set(payload,'$.move', (SELECT a.best_move ${MAINS} AND json_extract(m.payload,'$.side') =
      CASE json_extract(jobs.payload,'$.role') WHEN 'own' THEN json_extract(jobs.payload,'$.side') ELSE 1-json_extract(jobs.payload,'$.side') END))
    WHERE ${WAITING} AND ${BOTH_DONE} AND ${MOVES_DIFFER}`),
  // Not needed when the engines agree; impossible when a first search failed or was cancelled.
  env.DB.prepare(`DELETE FROM jobs WHERE ${WAITING} AND ((${BOTH_DONE} AND NOT ${MOVES_DIFFER}) OR EXISTS (SELECT 1 ${MAINS} AND m.state IN ('failed','cancelled')))`),
  finaliseExperiments(env, now),
];

/** Marks running experiments finished once no job can still change. */
const finaliseExperiments = (env: Env, now: number) => env.DB.prepare(
  `UPDATE experiments SET completed_at=?1,
     status = CASE WHEN EXISTS (SELECT 1 FROM jobs j WHERE j.experiment_id=experiments.id AND j.state='completed') THEN 'completed' ELSE 'failed' END
   WHERE status='running' AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.experiment_id=experiments.id AND j.state NOT IN ${FINAL})`).bind(now);

/** Returns expired leases' jobs to the queue, or fails them when out of attempts. */
export async function reclaimExpired(env: Env): Promise<void> {
  const now = Date.now();
  const [jobs] = await env.DB.batch([
    env.DB.prepare(`UPDATE jobs SET failure_count=failure_count+1, current_lease_id=NULL,
        state = CASE WHEN failure_count+1 >= max_attempts THEN 'failed' ELSE 'available' END
      WHERE state IN ('leased','running') AND current_lease_id IN (SELECT id FROM job_leases WHERE ended_at IS NULL AND expires_at <= ?)`).bind(now),
    env.DB.prepare("UPDATE job_leases SET ended_at=?1, outcome='expired' WHERE ended_at IS NULL AND expires_at <= ?1").bind(now),
    ...settle(env, now),
  ]);
  if (jobs!.meta.changes) log('lease.expired', { jobs: jobs!.meta.changes });
}

export async function scheduled(env: Env): Promise<void> {
  await reclaimExpired(env);
  // Retention: forget idle anonymous workers that never took a job.
  await env.DB.prepare('DELETE FROM workers WHERE last_seen_at < ? AND NOT EXISTS (SELECT 1 FROM job_leases l WHERE l.worker_id=workers.id)').bind(Date.now() - 7 * 86_400_000).run();
}

// ---------------------------------------------------------------- experiments

interface NewJob { id: string; type: 'analysis' | 'game'; buildId: string; build2Id: string | null; payload: string; limits: string; hash: string; replica: number }
/**
 * Jobs for a comparison. Per position and engine: the full search, searches at smaller node budgets,
 * and (waiting) searches restricted to its own move and to the other engine's move.
 */
async function comparisonJobs(config: Row, engines: Row[]): Promise<NewJob[]> {
  if (engines.length !== 2) throw new ApiError(409, 'not_supported', 'A comparison needs exactly two engine entries.');
  const positions = [...new Set(config.positions as string[])];
  const over = positions.find(fen => new GameState(fen).ending()?.termination === 'checkmate' || new GameState(fen).ending()?.termination === 'stalemate');
  if (over) throw new ApiError(422, 'validation_failed', `There is no move to compare in ${over}.`);
  const res = resourcePayload(config.resources);
  const plan: { buildId: string; limits: string; payload: Record<string, unknown> }[] = [];
  positions.forEach((fen, pos) => engines.forEach((e, side) => {
    const limit = JSON.parse(e.search_limit) as { type: string; value: number };
    const add = (role: string, multipv: number, l = limit) => plan.push({ buildId: e.build_id, limits: canonicalJson(l), payload: { fen, multipv, pos, side, role, ...res } });
    add('main', config.multipv ?? 1);
    if (limit.type === 'nodes') for (const value of smallerBudgets(limit.value)) add('budget', 1, { type: 'nodes', value });
    if (JSON.parse(e.capabilities).searchmoves === true && !(limit.type === 'nodes' && limit.value < MIN_CROSS_NODES)) { add('own', 1); add('other', 1); }
  }));
  tooMany(plan.length);
  return Promise.all(plan.map(async j => {
    const payload = canonicalJson(j.payload);
    return { id: newId('job'), type: 'analysis' as const, buildId: j.buildId, build2Id: null, payload, limits: j.limits, replica: 0, hash: await sha256(canonicalJson([j.buildId, j.limits, payload])) };
  }));
}

const tooMany = (n: number) => { if (n > MAX_JOBS) throw new ApiError(422, 'validation_failed', `This would create ${n} jobs; the limit is ${MAX_JOBS} per experiment.`); };

async function analysisJobs(config: Row, engines: Row[]): Promise<NewJob[]> {
  const replicas: number = config.replicas ?? 1;
  const multipv: number = config.multipv ?? 1;
  const res = resourcePayload(config.resources);
  const unique = new Map<string, { buildId: string; payload: string; limits: string }>();
  for (const e of engines) for (const fen of config.positions as string[]) {
    const limits = e.search_limit as string;
    unique.set(canonicalJson([e.build_id, fen, multipv, JSON.parse(limits), ...(Object.keys(res).length ? [res] : [])]), { buildId: e.build_id, payload: canonicalJson({ fen, multipv, ...res }), limits });
  }
  tooMany(unique.size * replicas);
  const rows: NewJob[] = [];
  for (const [key, job] of unique) {
    const hash = await sha256(key);
    for (let replica = 0; replica < replicas; replica++) rows.push({ id: newId('job'), type: 'analysis', build2Id: null, hash, replica, ...job });
  }
  return rows;
}

/** One job per game. Games come in pairs: the same opening with the colours swapped. */
async function gameJobs(config: Row, engines: Row[]): Promise<NewJob[]> {
  if (engines.length !== 2) throw new ApiError(409, 'not_supported', 'A match needs exactly two engine entries.');
  if (config.games > (config.sprt ? MAX_GAMES : MAX_JOBS)) throw new ApiError(422, 'validation_failed', `This would create ${config.games} games; the limit is ${MAX_JOBS}, or ${MAX_GAMES} with a sequential test.`);
  const openings = openingOrder(config.positions, config.seed ?? 0);
  if (openings.some(o => !o.moves.length && new GameState(o.startFen).ending())) throw new ApiError(422, 'validation_failed', 'A starting position is already a finished game.');
  const [a, b] = engines as [Row, Row];
  const limits = canonicalJson({ a: JSON.parse(a.search_limit), b: JSON.parse(b.search_limit) });
  const res = resourcePayload(config.resources);
  const rows: NewJob[] = [];
  for (let gameNo = 0; gameNo < config.games; gameNo++) {
    const pairNo = Math.floor(gameNo / 2);
    const opening = extendOpening(openings[pairNo % openings.length]!, config.seed ?? 0, pairNo, config.randomPlies ?? 0);
    const payload = canonicalJson({ gameNo, pairNo, whiteSlot: gameNo % 2, openingName: opening.name, startFen: opening.startFen, openingMoves: opening.moves, maxPlies: MAX_PLIES, ...res });
    rows.push({ id: newId('job'), type: 'game', buildId: a.build_id, build2Id: b.build_id, payload, limits, replica: 0,
      hash: await sha256(canonicalJson([a.build_id, b.build_id, limits, payload])) });
  }
  return rows;
}

/**
 * A build must offer the options an experiment asks for, or its jobs could only fail one by one. A self-test records
 * option names, not their ranges, so the range is checked by the worker when a job arrives.
 */
function checkResources(resources: { threads: number; hashMb: number } | undefined, engines: Row[]) {
  const wanted = resourcePayload(resources) as { threads?: number; hashMb?: number };
  for (const e of engines) {
    if (!Object.keys(wanted).length) continue;
    if (e.environment === 'browser_wasm') throw new ApiError(409, 'resources_not_supported', `${e.build_label} runs in a browser, which offers one thread and ${DEFAULT_RESOURCES.hashMb} MB. Use a native build, or leave the resources at their defaults.`);
    const names = new Set((JSON.parse(e.uci_options ?? '[]') as string[]).map(o => parseOption(o)?.name ?? o));
    for (const [name, value] of [['Threads', wanted.threads], ['Hash', wanted.hashMb]] as const) {
      if (value !== undefined && !names.has(name)) throw new ApiError(409, 'resources_not_supported', `${e.build_label} has no ${name} option, so it cannot search with ${name} ${value}.`);
    }
  }
}

export async function startExperiment(env: Env, id: string) {
  const x = await env.DB.prepare('SELECT * FROM experiments WHERE id=?').bind(id).first<Row>();
  if (!x) throw new ApiError(404, 'not_found', 'No experiment with that id.');
  if (x.status === 'running') return json({ id, status: 'running', alreadyStarted: true });
  if (x.status !== 'configured') throw new ApiError(409, 'illegal_transition', `A ${x.status} experiment cannot be started.`);
  if (x.kind === 'selfplay') throw new ApiError(409, 'not_supported', 'Self-play is not built yet. Position analysis and engine matches can run.');
  const config = JSON.parse(x.config);
  const engines = (await env.DB.prepare(`SELECT e.build_id, e.search_limit, b.status, b.capabilities, b.uci_options, b.build_label, b.environment FROM experiment_engines e JOIN engine_builds b ON b.id=e.build_id WHERE e.experiment_id=? ORDER BY e.slot`).bind(id).all<Row>()).results;
  if (engines.some(e => e.status !== 'approved')) throw new ApiError(409, 'build_not_approved', 'Every engine build must be approved before the experiment can start.');
  checkResources(config.resources, engines);
  const rows = x.kind === 'match' ? await gameJobs(config, engines) : config.compare ? await comparisonJobs(config, engines) : await analysisJobs(config, engines);
  const now = Date.now();
  // One statement inserts every job, so the whole start is a single transaction within the query limit.
  // The status guard makes a concurrent second start insert nothing.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO jobs(id,experiment_id,type,build_id,payload,payload_hash,limits,replica,state,created_at,build2_id)
      SELECT value->>'id', ?1, value->>'type', value->>'buildId', value->>'payload', value->>'hash', value->>'limits', value->>'replica', 'created', ?2, value->>'build2Id'
      FROM json_each(?3) WHERE EXISTS (SELECT 1 FROM experiments WHERE id=?1 AND status='configured')`).bind(id, now, JSON.stringify(rows)),
    env.DB.prepare("UPDATE jobs SET state='queued' WHERE experiment_id=? AND state='created'").bind(id),
    env.DB.prepare("UPDATE jobs SET state='available' WHERE experiment_id=? AND state='queued' AND COALESCE(json_extract(payload,'$.role'),'') NOT IN ('own','other')").bind(id),
    env.DB.prepare("UPDATE experiments SET status='running', started_at=? WHERE id=? AND status='configured'").bind(now, id),
    experimentLog(env, id, 'experiment.started', `${rows.length} jobs created`),
    env.DB.prepare("INSERT INTO audit_events(at,actor,action,target) VALUES(?,'admin','experiment.start',?)").bind(now, id),
  ]);
  // A cancel may have landed between the check above and the batch, in which case nothing was inserted.
  const after = await env.DB.prepare('SELECT status FROM experiments WHERE id=?').bind(id).first<Row>();
  if (after!.status !== 'running') throw new ApiError(409, 'illegal_transition', `The experiment is now ${after!.status}, so it was not started.`);
  log('job.created', { experimentId: id, count: rows.length });
  return json({ id, status: 'running', jobs: rows.length });
}

/** `by` says who cancelled, in the log and the audit trail: the administrator unless a rule did it. */
export async function cancelExperiment(env: Env, id: string, by = 'administrator') {
  const x = await env.DB.prepare('SELECT status FROM experiments WHERE id=?').bind(id).first<Row>();
  if (!x) throw new ApiError(404, 'not_found', 'No experiment with that id.');
  if (x.status === 'cancelled') return json({ id, status: 'cancelled' });
  if (!['draft', 'configured', 'running'].includes(x.status)) throw new ApiError(409, 'illegal_transition', `A ${x.status} experiment cannot be cancelled.`);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE job_leases SET ended_at=?, outcome='cancelled' WHERE ended_at IS NULL AND job_id IN (SELECT id FROM jobs WHERE experiment_id=?)`).bind(now, id),
    env.DB.prepare(`UPDATE jobs SET state='cancelled', current_lease_id=NULL, completed_at=? WHERE experiment_id=? AND state NOT IN ${FINAL}`).bind(now, id),
    env.DB.prepare("UPDATE experiments SET status='cancelled', completed_at=? WHERE id=? AND status IN ('draft','configured','running')").bind(now, id),
    experimentLog(env, id, 'experiment.cancelled', `by ${by}`),
    env.DB.prepare("INSERT INTO audit_events(at,actor,action,target) VALUES(?,?,'experiment.cancel',?)").bind(now, by === 'administrator' ? 'admin' : 'auto', id),
  ]);
  return json({ id, status: 'cancelled' });
}

export async function cancelJob(env: Env, id: string) {
  const job = await env.DB.prepare('SELECT state, experiment_id FROM jobs WHERE id=?').bind(id).first<Row>();
  if (!job) throw new ApiError(404, 'not_found', 'No job with that id.');
  if (job.state === 'cancelled') return json({ id, state: 'cancelled' });
  if (['completed', 'failed'].includes(job.state)) throw new ApiError(409, 'illegal_transition', `A ${job.state} job cannot be cancelled.`);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE job_leases SET ended_at=?, outcome='cancelled' WHERE job_id=? AND ended_at IS NULL").bind(now, id),
    env.DB.prepare(`UPDATE jobs SET state='cancelled', current_lease_id=NULL, completed_at=? WHERE id=? AND state NOT IN ${FINAL}`).bind(now, id),
    ...settle(env, now),
    experimentLog(env, job.experiment_id, 'job.cancelled', id),
    env.DB.prepare("INSERT INTO audit_events(at,actor,action,target) VALUES(?,'admin','job.cancel',?)").bind(now, id),
  ]);
  return json({ id, state: 'cancelled' });
}

export async function getJob(env: Env, id: string) {
  const j = await env.DB.prepare('SELECT id, experiment_id, type, build_id, state, replica, attempt_count, failure_count, max_attempts, created_at, completed_at FROM jobs WHERE id=?').bind(id).first<Row>();
  if (!j) throw new ApiError(404, 'not_found', 'No job with that id.');
  return json({ id: j.id, experimentId: j.experiment_id, type: j.type, buildId: j.build_id, state: j.state, replica: j.replica,
    attempts: j.attempt_count, failures: j.failure_count, maxAttempts: j.max_attempts, createdAt: j.created_at, completedAt: j.completed_at });
}

export async function experimentResults(req: Request, env: Env, url: URL, id: string) {
  if (!(await env.DB.prepare('SELECT 1 FROM experiments WHERE id=?').bind(id).first())) throw new ApiError(404, 'not_found', 'No experiment with that id.');
  const admin = await isAdmin(req, env);
  const offset = Number(url.searchParams.get('offset') ?? 0);
  if (!Number.isInteger(offset) || offset < 0) throw new ApiError(400, 'invalid_request', 'offset is not valid.');
  const [counts, results] = await env.DB.batch<Row>([
    env.DB.prepare('SELECT state, COUNT(*) n FROM jobs WHERE experiment_id=? GROUP BY state').bind(id),
    env.DB.prepare(`SELECT r.id, r.job_id, r.status, r.verification, r.rejection_reason, r.raw_output, r.environment, r.submitted_at, j.payload, j.limits, j.replica,
        e.name, v.version, b.build_label FROM results r JOIN jobs j ON j.id=r.job_id JOIN engine_builds b ON b.id=j.build_id
        JOIN engine_versions v ON v.id=b.version_id JOIN engines e ON e.id=v.engine_id
      WHERE j.experiment_id=? AND j.type='analysis' ${admin ? '' : "AND r.status='accepted'"} ORDER BY r.submitted_at, r.id LIMIT ${PAGE + 1} OFFSET ?`).bind(id, offset),
  ]);
  const items = results!.results.slice(0, PAGE).map(r => {
    const { fen, multipv, role, move } = JSON.parse(r.payload);
    const base = { id: r.id, jobId: r.job_id, status: r.status, verification: r.verification, rejectionReason: r.rejection_reason,
      engine: `${r.name} ${r.version}, ${r.build_label}`, fen, multipv, role: role ?? null, restrictedTo: move ?? null, limit: JSON.parse(r.limits), replica: r.replica,
      environment: JSON.parse(r.environment ?? 'null'), submittedAt: r.submitted_at };
    // Rejected output failed validation, so it is never parsed or replayed.
    if (r.status !== 'accepted') return { ...base, bestMove: null, lines: [] };
    const output = JSON.parse(r.raw_output);
    const side = fen.split(' ')[1] as 'w' | 'b';
    return { ...base, bestMove: output.bestMove && { uci: output.bestMove, san: replay(fen, [output.bestMove]).plies[0]?.san ?? output.bestMove },
      lines: summarise(output.rawLines).map(l => ({ multipv: l.multipv, depth: l.depth, nodes: l.nodes, fromWhite: fromWhite(l, side), pv: l.pv, deeperBound: l.deeperBound })) };
  });
  return json({ jobs: Object.fromEntries(counts!.results.map(c => [c.state, c.n])), items, nextOffset: results!.results.length > PAGE ? offset + PAGE : null });
}

/** The comparison, worked out from stored facts each time it is asked for. Nothing here is cached or edited. */
export const experimentDisagreements = async (env: Env, id: string) => json(await disagreementData(env, id));

/** The ranked comparison of a disagreement-lab experiment, computed from stored analyses. */
export async function disagreementData(env: Env, id: string) {
  const x = await env.DB.prepare('SELECT config FROM experiments WHERE id=?').bind(id).first<Row>();
  if (!x) throw new ApiError(404, 'not_found', 'No experiment with that id.');
  if (!JSON.parse(x.config).compare) throw new ApiError(404, 'not_found', 'That experiment does not compare engines.');
  const [counts, engines, files, rows] = await env.DB.batch<Row>([
    env.DB.prepare('SELECT state, COUNT(*) n FROM jobs WHERE experiment_id=? GROUP BY state').bind(id),
    env.DB.prepare(`SELECT e.slot, e.build_id, e.search_limit, b.build_label, v.version, n.name FROM experiment_engines e JOIN engine_builds b ON b.id=e.build_id
      JOIN engine_versions v ON v.id=b.version_id JOIN engines n ON n.id=v.engine_id WHERE e.experiment_id=? ORDER BY e.slot`).bind(id),
    env.DB.prepare('SELECT build_id, path, sha256, size_bytes sizeBytes FROM build_files WHERE build_id IN (SELECT build_id FROM experiment_engines WHERE experiment_id=?)').bind(id),
    env.DB.prepare(`SELECT j.id job_id, j.state, j.payload, j.limits, a.result_id, a.best_move, a.score_type, a.score_value, a.bound, a.wdl, a.depth, a.nodes, a.pv
      FROM jobs j LEFT JOIN analyses a ON a.job_id=j.id WHERE j.experiment_id=?`).bind(id),
  ]);
  const positions = new Map<number, { fen: string; sides: { main?: Fact; budgets: Side['budgets']; own: Fact | null; other: Fact | null; failed: boolean; open: boolean }[] }>();
  for (const r of rows!.results) {
    const p = JSON.parse(r.payload);
    let at = positions.get(p.pos);
    if (!at) positions.set(p.pos, at = { fen: p.fen, sides: [0, 1].map(() => ({ budgets: [], own: null, other: null, failed: false, open: false })) });
    const side = at.sides[p.side]!;
    if (r.state === 'failed' || r.state === 'cancelled') side.failed = true;
    else if (r.state !== 'completed') side.open = true;
    if (!r.result_id) continue;
    const fact: Fact = { jobId: r.job_id, resultId: r.result_id, bestMove: r.best_move, score: r.score_type ? { type: r.score_type, value: r.score_value } : null,
      wdl: r.wdl ? JSON.parse(r.wdl) : null, bound: r.bound, depth: r.depth, nodes: r.nodes, pv: r.pv ? r.pv.split(' ') : [] };
    if (p.role === 'main') side.main = fact;
    else if (p.role === 'budget') side.budgets.push({ nodes: JSON.parse(r.limits).value, fact });
    else side[p.role as 'own' | 'other'] = fact;
  }
  const items = [...positions].map(([pos, { fen, sides }]) => {
    for (const s of sides) s.budgets.sort((a, b) => a.nodes - b.nodes);
    const [a, b] = sides as [typeof sides[number], typeof sides[number]];
    // A score is given only when nothing about this position is still being computed.
    const waiting = a.open || b.open;
    const result = !waiting && a.main && b.main ? disagreement(a as Side, b as Side) : null;
    return { position: pos + 1, fen, status: result ? 'compared' : waiting ? 'waiting' : 'incomplete', result,
      sides: sides.map(s => ({ main: s.main ?? null, budgets: s.budgets, own: s.own, other: s.other })) };
  }).sort((p, q) => (q.result?.score ?? -1) - (p.result?.score ?? -1) || p.position - q.position);
  return {
    scorer: { version: SCORER_VERSION, weights: WEIGHTS },
    jobs: Object.fromEntries(counts!.results.map(c => [c.state, c.n])),
    engines: engines!.results.map(e => {
      const pkg = matchPackage(files!.results.filter(f => f.build_id === e.build_id) as { path: string; sha256: string; sizeBytes: number }[]);
      return { name: `${e.name} ${e.version}, ${e.build_label}`, limit: JSON.parse(e.search_limit), humanModel: pkg?.humanModel === true };
    }),
    items,
  };
}

/** Every accepted game (at most 2,000 per experiment) with statistics computed from the same rows. */
export async function experimentGames(env: Env, id: string) {
  if (!(await env.DB.prepare('SELECT 1 FROM experiments WHERE id=?').bind(id).first())) throw new ApiError(404, 'not_found', 'No experiment with that id.');
  const [counts, games] = await env.DB.batch<Row>([
    env.DB.prepare('SELECT state, COUNT(*) n FROM jobs WHERE experiment_id=? GROUP BY state').bind(id),
    env.DB.prepare('SELECT * FROM games WHERE experiment_id=? ORDER BY game_no LIMIT ?').bind(id, MAX_GAMES),
  ]);
  const items = games!.results.map(g => ({ id: g.id, gameNo: g.game_no, pairNo: g.pair_no, whiteSlot: g.white_slot as 0 | 1, opening: g.opening_name, startFen: g.start_fen,
    openingPlies: g.opening_plies, moves: g.moves as string, result: g.result, termination: g.termination, plies: g.ply_count, movesHash: g.moves_hash as string, playedAt: g.created_at }));
  const test = await sprtOf(env, id);
  const decided = test ? await env.DB.prepare("SELECT detail FROM experiment_logs WHERE experiment_id=? AND event='sprt.decided' ORDER BY id LIMIT 1").bind(id).first<Row>() : null;
  const sprt = test && {
    ...test.config, pairs: test.state.pairs, counts: test.state.counts, llr: test.state.llr, lower: test.state.lower, upper: test.state.upper,
    // What stopped it: the decision recorded when it happened, which later games could not change.
    verdict: decided ? JSON.parse(decided.detail).verdict as string : 'continue', stoppedEarly: !!decided,
  };
  return json({ jobs: Object.fromEntries(counts!.results.map(c => [c.state, c.n])), items, stats: matchStats(items as GameRow[]), sprt });
}

// ---------------------------------------------------------------- workers

async function authWorker(req: Request, env: Env): Promise<Row> {
  const token = req.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) throw new ApiError(401, 'unauthorized', 'A worker token is required.');
  const w = await env.DB.prepare('SELECT * FROM workers WHERE token_hash=?').bind(await sha256(token)).first<Row>();
  if (!w) throw new ApiError(401, 'unauthorized', 'Unknown worker token.');
  if (w.token_expires_at <= Date.now()) throw new ApiError(401, 'token_expired', 'The worker token has expired. Register again.');
  if (w.status === 'blocked') throw new ApiError(403, 'forbidden', 'This worker is blocked.');
  return w;
}

export async function registerWorker(req: Request, env: Env) {
  const perMinute = dev(env) && env.REGISTER_PER_MINUTE ? Number(env.REGISTER_PER_MINUTE) : 5;
  rateLimit(`register:${req.headers.get('cf-connecting-ip') ?? 'local'}`, perMinute);
  const input = await readBody(req, registerInput);
  const now = Date.now();
  const active = await env.DB.prepare('SELECT COUNT(*) n FROM workers WHERE last_seen_at > ?').bind(now - 600_000).first<{ n: number }>();
  if (active!.n >= MAX_ACTIVE_WORKERS) throw new ApiError(429, 'rate_limited', 'The network is full right now.', { 'retry-after': '300' });
  const id = newId('wkr');
  const token = secret();
  const { kind, creditName, rewardKey, ...capabilities } = input;
  const account = rewardKey ? await accountFor(env, rewardKey) : null;
  await env.DB.prepare('INSERT INTO workers(id,kind,capabilities,token_hash,token_expires_at,created_at,last_seen_at,credit_name,reward_account_id) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(id, kind, JSON.stringify(capabilities), await sha256(token), now + TOKEN_MS, now, now, creditName ?? null, account).run();
  return json({ workerId: id, token, expiresAt: now + TOKEN_MS }, 201);
}

export async function renewWorker(req: Request, env: Env) {
  const w = await authWorker(req, env);
  rateLimit(`renew:${w.id}`, 5);
  const token = secret();
  const expiresAt = Date.now() + TOKEN_MS;
  await env.DB.prepare('UPDATE workers SET token_hash=?, token_expires_at=?, last_seen_at=? WHERE id=?').bind(await sha256(token), expiresAt, Date.now(), w.id).run();
  return json({ workerId: w.id, token, expiresAt });
}

export async function heartbeat(req: Request, env: Env) {
  const w = await authWorker(req, env);
  rateLimit(`beat:${w.id}`, 6);
  await env.DB.prepare('UPDATE workers SET last_seen_at=? WHERE id=?').bind(Date.now(), w.id).run();
  return json({ ok: true });
}

/** This worker's own credit: accepted games, and the breakthroughs it played games for. Only the token holder sees it this way. */
export async function myCredit(req: Request, env: Env) {
  const w = await authWorker(req, env);
  rateLimit(`credit:${w.id}`, 30);
  const rows = (await env.DB.prepare(`SELECT b.id, b.created_at createdAt, c.games FROM breakthrough_credits c JOIN breakthroughs b ON b.id=c.breakthrough_id
    WHERE c.worker_id=? ORDER BY b.created_at DESC LIMIT 50`).bind(w.id).all<Row>()).results;
  return json({ workerId: w.id, creditName: w.credit_name ?? null, acceptedGames: w.accepted_count, breakthroughs: rows });
}

export async function claim(req: Request, env: Env) {
  const w = await authWorker(req, env);
  // One claim a second per slot: a worker with several slots has several jobs to start.
  rateLimit(`claim:${w.id}`, 60 * Math.min(8, Math.max(1, Number(JSON.parse(w.capabilities ?? '{}').slots) || 1)));
  const { buildsSupported, jobTypes } = await readBody(req, claimInput);
  await reclaimExpired(env);
  const now = Date.now();
  const leaseId = newId('lse');
  const token = secret();
  const expiresAt = now + leaseMs(env);
  // Conditional update plus lease insert in one transaction: two claimers can never get the same job.
  // A worker never computes two replicas of one input, nor retries a job its own engine failed on, and holds at most as many
  // jobs at once as it registered slots for (one unless it said otherwise). It only gets jobs whose threads and hash it offers.
  await env.DB.batch([
    env.DB.prepare(`UPDATE jobs SET state='leased', current_lease_id=?1, attempt_count=attempt_count+1 WHERE id = (
        SELECT j.id FROM jobs j JOIN experiments x ON x.id=j.experiment_id JOIN engine_builds b ON b.id=j.build_id
        WHERE j.state='available' AND x.status='running' AND b.status='approved' AND j.build_id IN (SELECT value FROM json_each(?2))
          AND j.type IN (SELECT value FROM json_each(?4))
          AND (json_extract(j.payload,'$.move') IS NULL OR 'restricted' IN (SELECT value FROM json_each(?4)))
          AND (j.build2_id IS NULL OR (j.build2_id IN (SELECT value FROM json_each(?2))
            AND EXISTS (SELECT 1 FROM engine_builds c WHERE c.id=j.build2_id AND c.status='approved')))
          AND COALESCE(json_extract(j.payload,'$.threads'),1) <= COALESCE((SELECT json_extract(capabilities,'$.maxThreads') FROM workers WHERE id=?3),1)
          AND COALESCE(json_extract(j.payload,'$.hashMb'),16) <= COALESCE((SELECT json_extract(capabilities,'$.maxHashMb') FROM workers WHERE id=?3),16)
          AND NOT EXISTS (SELECT 1 FROM job_leases l JOIN jobs k ON k.id=l.job_id WHERE l.worker_id=?3
            AND k.experiment_id=j.experiment_id AND k.payload_hash=j.payload_hash AND (l.outcome IN ('submitted','error') OR l.ended_at IS NULL))
          AND (json_extract(x.config,'$.maxWorkerShare') IS NULL OR (SELECT COUNT(*) FROM job_leases l2 JOIN jobs k2 ON k2.id=l2.job_id
            WHERE l2.worker_id=?3 AND k2.experiment_id=j.experiment_id AND (l2.outcome='submitted' OR l2.ended_at IS NULL))
            < MAX(8, json_extract(x.config,'$.maxWorkerShare') * COALESCE(json_extract(x.config,'$.games'), 0)))
        ORDER BY j.priority DESC, j.created_at, COALESCE(json_extract(j.payload,'$.gameNo'), 0), j.id LIMIT 1)
      AND (SELECT COUNT(*) FROM job_leases WHERE worker_id=?3 AND ended_at IS NULL) < COALESCE((SELECT json_extract(capabilities,'$.slots') FROM workers WHERE id=?3),1)`).bind(leaseId, JSON.stringify(buildsSupported), w.id, JSON.stringify(jobTypes)),
    env.DB.prepare(`INSERT INTO job_leases(id,job_id,worker_id,attempt,token_hash,leased_at,expires_at)
      SELECT ?1, id, ?2, attempt_count, ?3, ?4, ?5 FROM jobs WHERE current_lease_id=?1`).bind(leaseId, w.id, await sha256(token), now, expiresAt),
    env.DB.prepare('UPDATE workers SET last_seen_at=? WHERE id=?').bind(now, w.id),
  ]);
  const job = await env.DB.prepare('SELECT * FROM jobs WHERE current_lease_id=?').bind(leaseId).first<Row>();
  if (!job) return json({ job: null, retryAfterMs: 10_000 });
  const buildOf = async (id: string) => ({ id, files: (await env.DB.prepare('SELECT path, role, sha256, size_bytes size FROM build_files WHERE build_id=?').bind(id).all()).results });
  const limits = JSON.parse(job.limits);
  const build = await buildOf(job.build_id);
  const game = job.type === 'game'
    ? { build2: job.build2_id === job.build_id ? build : await buildOf(job.build2_id), limits: { ...limits, wallTimeoutMs: Math.max(wallTimeout(limits.a), wallTimeout(limits.b)) } }
    : { limits: { ...limits, wallTimeoutMs: wallTimeout(limits) } };
  log('job.leased', { jobId: job.id });
  return json({
    job: { id: job.id, experimentId: job.experiment_id, type: job.type, build, payload: JSON.parse(job.payload), ...game, payloadHash: job.payload_hash,
      attempt: job.attempt_count, maxAttempts: job.max_attempts },
    lease: { id: leaseId, token, expiresAt },
  });
}

/** Checks that this worker, with this lease token, owns this lease on this job. */
async function authLease(req: Request, env: Env, workerId: string, w: Row, jobId: string, leaseId: string): Promise<Row> {
  if (w.id !== workerId) throw new ApiError(403, 'not_your_job', 'The worker in the address does not match the token.');
  const l = await env.DB.prepare(`SELECT l.*, j.type, j.build2_id, j.experiment_id, j.payload, j.payload_hash, j.state job_state, j.failure_count, j.max_attempts, j.build_id
    FROM job_leases l JOIN jobs j ON j.id=l.job_id WHERE l.id=?`).bind(leaseId).first<Row>();
  const token = req.headers.get('x-lease-token') ?? '';
  if (!l || l.worker_id !== w.id || l.job_id !== jobId || l.token_hash !== await sha256(token)) throw new ApiError(403, 'not_your_job', 'That lease does not belong to this worker and job.');
  return l;
}
function requireOpen(l: Row) {
  if (l.outcome === 'cancelled') throw new ApiError(409, 'cancelled', 'This job was cancelled.');
  if (l.outcome === 'expired' || (l.ended_at === null && l.expires_at <= Date.now())) throw new ApiError(410, 'lease_expired', 'The lease has expired.');
  if (l.ended_at !== null) throw new ApiError(409, 'conflict', 'This lease is already closed.');
}

export async function progress(req: Request, env: Env, workerId: string) {
  const w = await authWorker(req, env);
  rateLimit(`progress:${w.id}`, 12);
  const input = await readBody(req, progressInput);
  const l = await authLease(req, env, workerId, w, input.jobId, input.leaseId);
  if (l.outcome === 'cancelled') return json({ leaseExpiresAt: l.expires_at, cancel: true });
  requireOpen(l);
  const expiresAt = Math.min(Date.now() + leaseMs(env), l.leased_at + (l.type === 'game' ? GAME_LEASE_TOTAL_MS : LEASE_TOTAL_MS));
  await env.DB.batch([
    env.DB.prepare('UPDATE job_leases SET expires_at=? WHERE id=? AND ended_at IS NULL').bind(expiresAt, l.id),
    env.DB.prepare("UPDATE jobs SET state='running' WHERE id=? AND current_lease_id=? AND state='leased'").bind(l.job_id, l.id),
    env.DB.prepare('UPDATE workers SET last_seen_at=? WHERE id=?').bind(Date.now(), w.id),
  ]);
  return json({ leaseExpiresAt: expiresAt, cancel: false });
}

export async function release(req: Request, env: Env, workerId: string) {
  const w = await authWorker(req, env);
  rateLimit(`release:${w.id}`, 30);
  const input = await readBody(req, releaseInput);
  const l = await authLease(req, env, workerId, w, input.jobId, input.leaseId);
  requireOpen(l);
  const failed = input.reason === 'stopped' ? 0 : 1;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE jobs SET failure_count=failure_count+?1, current_lease_id=NULL,
        state = CASE WHEN failure_count+?1 >= max_attempts THEN 'failed' ELSE 'available' END
      WHERE id=?2 AND current_lease_id=?3 AND state IN ('leased','running')`).bind(failed, l.job_id, l.id),
    env.DB.prepare('UPDATE job_leases SET ended_at=?, outcome=? WHERE id=? AND ended_at IS NULL').bind(now, failed ? 'error' : 'released', l.id),
    ...(failed ? [experimentLog(env, l.experiment_id, 'job.engine_error', `${l.job_id}: ${input.detail ?? input.reason}`, 'warn')] : []),
    ...settle(env, now),
  ]);
  // A desktop worker that could not fetch, check, build or verify a patch built from source says which build, in this form.
  const patch = failed ? /^patch check failed \((bld_[a-f0-9]+)\)/.exec(input.detail ?? '') : null;
  if (patch && [l.build_id, l.build2_id].includes(patch[1]))
    await patchFailed(env, patch[1]!, w.id, input.detail!, x => cancelExperiment(env, x, 'the patch check')).catch(e => log('patch.report_failed', { error: String(e) }));
  return json({ released: true });
}

export async function submit(req: Request, env: Env, workerId: string) {
  const w = await authWorker(req, env);
  rateLimit(`submit:${w.id}`, 60);
  const input = await readBody(req, submitInput, 256 * 1024);
  const l = await authLease(req, env, workerId, w, input.jobId, input.leaseId);
  if (input.payloadHash !== l.payload_hash) throw new ApiError(403, 'not_your_job', 'The input hash does not match this job.');
  const raw = canonicalJson(input.output);
  if (await sha256(raw) !== input.outputHash) throw new ApiError(422, 'validation_failed', 'outputHash does not match the output.');

  const replayStored = async () => {
    const r = await env.DB.prepare('SELECT id, status, output_hash, rejection_reason FROM results WHERE lease_id=?').bind(l.id).first<Row>();
    if (!r) return null;
    if (r.output_hash !== input.outputHash) {
      await env.DB.prepare("INSERT INTO audit_events(at,actor,action,target) VALUES(?,?,'result.mismatched_resubmission',?)").bind(Date.now(), w.id, r.id).run();
      throw new ApiError(409, 'submission_mismatch', 'A different result was already submitted for this lease.');
    }
    log('result.duplicate', { resultId: r.id });
    return json({ resultId: r.id, status: r.status, duplicate: true, reason: r.rejection_reason ?? undefined });
  };
  const earlier = await replayStored();
  if (earlier) return earlier;
  requireOpen(l);

  const payload = JSON.parse(l.payload);
  const parsed = (l.type === 'game' ? gameOutput : analysisOutput).safeParse(input.output);
  if (!parsed.success) throw new ApiError(422, 'validation_failed', `That is not the output of ${l.type === 'game' ? 'a game' : 'an analysis'}.`);
  const checked = l.type === 'game' ? checkGame(payload, (parsed.data as { moves: string[] }).moves) : null;
  const reason = checked ? (checked.ok ? null : checked.reason) : validateAnalysis(parsed.data as AnalysisOutput, payload);
  const status = reason ? 'rejected' : 'accepted';
  const resultId = newId('res');
  const now = Date.now();
  const mine = 'id=?1 AND current_lease_id=?2 AND EXISTS (SELECT 1 FROM results WHERE id=?3)';
  const step = (set: string) => env.DB.prepare(`UPDATE jobs SET ${set} WHERE ${mine}`).bind(l.job_id, l.id, resultId);
  const statements: D1PreparedStatement[] = [
    // Inserting only while the lease is still open and unexpired is the real gate; everything after depends on it.
    env.DB.prepare(`INSERT INTO results(id,job_id,lease_id,output_hash,raw_output,environment,submitted_at,status,verification,rejection_reason)
      SELECT ?,job_id,id,?,?,?,?,?,?,? FROM job_leases WHERE id=? AND ended_at IS NULL AND expires_at > ?`)
      .bind(resultId, input.outputHash, raw, JSON.stringify(input.environment), now, status, reason ? 'none' : 'structural', reason, l.id, now),
    env.DB.prepare("UPDATE job_leases SET ended_at=?, outcome='submitted' WHERE id=? AND EXISTS (SELECT 1 FROM results WHERE id=?)").bind(now, l.id, resultId),
    step("state='submitted'"),
    step("state='validating'"),
    step(`state='${status}'`),
    reason
      ? step("failure_count=failure_count+1, state=CASE WHEN failure_count+1 >= max_attempts THEN 'failed' ELSE 'available' END")
      : step(`state='completed', completed_at=${now}`),
    env.DB.prepare(`UPDATE workers SET last_seen_at=?1, accepted_count=accepted_count+?2, rejected_count=rejected_count+?3,
        status=CASE WHEN rejected_count+?3 >= ${BLOCK_AFTER_REJECTIONS} THEN 'blocked' ELSE status END
      WHERE id=?4 AND EXISTS (SELECT 1 FROM results WHERE id=?5)`).bind(now, reason ? 0 : 1, reason ? 1 : 0, w.id, resultId),
    ...(reason ? [experimentLog(env, l.experiment_id, 'result.rejected', `${l.job_id}: ${reason}`, 'warn')] : []),
    ...settle(env, now),
  ];
  if (!reason && payload.role) {
    const output = parsed.data as AnalysisOutput;
    const line = summarise(output.rawLines).find(l => l.multipv === 1);
    statements.splice(statements.length - SETTLE_STEPS, 0, env.DB.prepare(`INSERT INTO analyses(result_id,job_id,experiment_id,best_move,score_type,score_value,bound,wdl,depth,nodes,pv)
      SELECT id,?,?,?,?,?,?,?,?,?,? FROM results WHERE id=?`).bind(l.job_id, l.experiment_id, output.bestMove, line?.score?.type ?? null, line?.score?.value ?? null, line?.bound ?? 'exact',
      line?.wdl ? JSON.stringify(line.wdl) : null, line?.depth ?? null, line?.nodes ?? null, (line?.pv ?? []).slice(0, PV_PLIES).join(' '), resultId));
  }
  if (checked?.ok) {
    // The game is stored in the same transaction as its result, and only if that result was inserted.
    statements.push(env.DB.prepare(`INSERT INTO games(id,experiment_id,job_id,result_id,game_no,pair_no,white_slot,opening_name,start_fen,opening_plies,moves,result,termination,ply_count,moves_hash,created_at)
      SELECT ?,?,?,id,?,?,?,?,?,?,?,?,?,?,?,? FROM results WHERE id=?`).bind(newId('gam'), l.experiment_id, l.job_id, payload.gameNo, payload.pairNo, payload.whiteSlot,
      payload.openingName, payload.startFen, payload.openingMoves.length, checked.all.join(' '), checked.ending.result, checked.ending.termination, checked.all.length,
      await sha256(`${payload.startFen} ${checked.all.join(' ')}`), now, resultId));
  }
  try { await env.DB.batch(statements); }
  catch (e) {
    const raced = await replayStored();
    if (raced) return raced;
    throw e;
  }
  const stored = await env.DB.prepare('SELECT 1 FROM results WHERE id=?').bind(resultId).first();
  if (!stored) {
    const raced = await replayStored();
    if (raced) return raced;
    throw new ApiError(410, 'lease_expired', 'The lease ended before the result arrived.');
  }
  if (reason) log('result.rejected', { jobId: l.job_id, reason });
  else if (l.type === 'analysis') await compareReplicas(env, l.job_id, l.experiment_id, l.payload_hash, l.build_id);
  else if (l.type === 'game') await stopIfDecided(env, l.experiment_id);
  return json({ resultId, status, duplicate: false, reason: reason ?? undefined });
}

/** The sequential test's state for a match, from the games stored so far. Null when the experiment has no such test. */
async function sprtOf(env: Env, experimentId: string): Promise<{ config: SprtConfig; state: ReturnType<typeof sprtState> } | null> {
  const x = await env.DB.prepare('SELECT config FROM experiments WHERE id=?').bind(experimentId).first<Row>();
  const config = x ? JSON.parse(x.config).sprt as SprtConfig | undefined : undefined;
  if (!config) return null;
  const games = (await env.DB.prepare('SELECT pair_no pairNo, white_slot whiteSlot, result, moves_hash movesHash, opening_name opening FROM games WHERE experiment_id=? LIMIT ?')
    .bind(experimentId, MAX_GAMES).all<GameRow>()).results;
  return { config, state: sprtState(countPairs(pairTotals(games)), config) };
}

/**
 * Runs after a game is committed. When the sequential test has reached a decision, the games not yet played are cancelled and the
 * experiment is completed with the decision in its log. Games already submitted keep their results; nothing is discarded.
 */
async function stopIfDecided(env: Env, experimentId: string) {
  const running = await env.DB.prepare("SELECT 1 FROM experiments WHERE id=? AND status='running'").bind(experimentId).first();
  if (!running) return;
  const test = await sprtOf(env, experimentId);
  if (!test || test.state.verdict === 'continue') return;
  const now = Date.now();
  const { verdict, llr, lower, upper, pairs } = test.state;
  const done = await env.DB.batch([
    // The log line goes in only while the experiment is still running, so two games finishing together record one decision.
    env.DB.prepare(`INSERT INTO experiment_logs(experiment_id,at,level,event,detail)
      SELECT ?1, ?2, 'info', 'sprt.decided', ?3 WHERE EXISTS (SELECT 1 FROM experiments WHERE id=?1 AND status='running')`)
      .bind(experimentId, now, JSON.stringify({ verdict, llr: Math.round(llr * 1000) / 1000, lower: Math.round(lower * 1000) / 1000, upper: Math.round(upper * 1000) / 1000, pairs })),
    env.DB.prepare(`UPDATE job_leases SET ended_at=?1, outcome='cancelled' WHERE ended_at IS NULL AND job_id IN (SELECT id FROM jobs WHERE experiment_id=?2 AND state NOT IN ${FINAL})
      AND EXISTS (SELECT 1 FROM experiments WHERE id=?2 AND status='running')`).bind(now, experimentId),
    env.DB.prepare(`UPDATE jobs SET state='cancelled', current_lease_id=NULL, completed_at=?1 WHERE experiment_id=?2 AND state NOT IN ${FINAL}
      AND EXISTS (SELECT 1 FROM experiments WHERE id=?2 AND status='running')`).bind(now, experimentId),
    env.DB.prepare("UPDATE experiments SET status='completed', completed_at=? WHERE id=? AND status='running'").bind(now, experimentId),
  ]);
  // Only the call that actually completed the experiment goes on, so a decision is acted on once.
  if (done[3]?.meta?.changes !== 1) return;
  log('sprt.decided', { experimentId, verdict, pairs });
  await afterDecision(env, experimentId, verdict, startExperiment);
}

/**
 * Runs after the result is committed, so of two replicas arriving together at least one sees both.
 * Only builds that repeated exactly in their self-test are compared; a mismatch is flagged, never rejected.
 */
async function compareReplicas(env: Env, jobId: string, experimentId: string, payloadHash: string, buildId: string) {
  const build = await env.DB.prepare('SELECT capabilities FROM engine_builds WHERE id=?').bind(buildId).first<Row>();
  if (JSON.parse(build?.capabilities ?? '{}').repeatable !== 'exact') return;
  // The self-test repeated exactly with one thread. A search with more threads is not expected to, so it is never called a mismatch.
  const job = await env.DB.prepare('SELECT payload FROM jobs WHERE id=?').bind(jobId).first<Row>();
  if ((JSON.parse(job?.payload ?? '{}').threads ?? 1) > 1) return;
  const rows = (await env.DB.prepare(`SELECT r.id, r.raw_output FROM results r JOIN jobs j ON j.id=r.job_id
    WHERE j.experiment_id=? AND j.payload_hash=? AND r.status='accepted' LIMIT 3`).bind(experimentId, payloadHash).all<Row>()).results;
  if (rows.length < 2) return;
  const match = new Set(rows.map(r => fingerprint(JSON.parse(r.raw_output)))).size === 1;
  await env.DB.batch([
    ...rows.map(r => env.DB.prepare("UPDATE results SET verification=? WHERE id=? AND verification <> 'admin_reproduced'").bind(match ? 'replicated_match' : 'replicated_mismatch', r.id)),
    ...(match ? [] : [experimentLog(env, experimentId, 'result.replica_mismatch', `${jobId}: independent runs differ`, 'warn')]),
  ]);
}
