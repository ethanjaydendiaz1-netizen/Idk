import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { OPENING_SET } from '../shared/openings.ts';
import { SCORER_VERSION } from '../shared/disagreement.ts';
import { matchPackage, RELEASE_PACKAGES } from '../shared/release.ts';
import { AVAILABLE_PACKAGES } from 'virtual:assets';
import { approvalInput, canonicalJson, engineInput, experimentInput, isNativeFiles, missingConfig, resourcePayload, versionInput, type ExperimentInput } from '../shared/schemas.ts';
import { ApiError, json, newId, readBody, sha256, type Env } from './http.ts';

type Row = Record<string, unknown>;
export const audit = (env: Env, action: string, target: string) =>
  env.DB.prepare('INSERT INTO audit_events(at,actor,action,target) VALUES(?,?,?,?)').bind(Date.now(), 'admin', action, target);

function paging(url: URL) {
  const limit = Number(url.searchParams.get('limit') ?? 25);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError(400, 'invalid_request', 'limit must be between 1 and 100.');
  const raw = url.searchParams.get('cursor');
  if (!raw) return { limit, after: null };
  const m = raw.match(/^(\d{1,15})\.([a-z]+_[a-f0-9]+)$/);
  if (!m) throw new ApiError(400, 'invalid_request', 'cursor is not valid.');
  return { limit, after: { at: Number(m[1]), id: m[2]! } };
}

async function page(env: Env, url: URL, table: 'engines' | 'experiments', shape: (r: Row) => unknown) {
  const { limit, after } = paging(url);
  const stmt = after
    ? env.DB.prepare(`SELECT * FROM ${table} WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?`).bind(after.at, after.id, limit + 1)
    : env.DB.prepare(`SELECT * FROM ${table} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(limit + 1);
  const rows = (await stmt.all<Row>()).results;
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return json({ items: items.map(shape), nextCursor: rows.length > limit && last ? `${last.created_at}.${last.id}` : null });
}

/**
 * Runs a create exactly once per Idempotency-Key. The key row is written in the same
 * transaction as the records, so a concurrent repeat fails as a whole and replays the first answer.
 */
export async function createOnce(req: Request, env: Env, route: string, input: unknown,
  build: () => Promise<{ body: unknown; statements: D1PreparedStatement[]; conflict: string }>): Promise<Response> {
  const key = req.headers.get('idempotency-key');
  if (!key || !/^[A-Za-z0-9-]{8,80}$/.test(key)) throw new ApiError(400, 'invalid_request', 'Send an Idempotency-Key header of 8-80 letters, digits or hyphens.');
  const requestHash = await sha256(canonicalJson(input));
  const replay = async () => {
    const prior = await env.DB.prepare('SELECT request_hash, response FROM idempotency_keys WHERE key=? AND route=?').bind(key, route).first<{ request_hash: string; response: string }>();
    if (!prior) return null;
    if (prior.request_hash !== requestHash) throw new ApiError(409, 'conflict', 'That Idempotency-Key was already used for a different request.');
    return json(JSON.parse(prior.response), 200, { 'idempotent-replay': 'true' });
  };
  const seen = await replay();
  if (seen) return seen;
  const { body, statements, conflict } = await build();
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO idempotency_keys(key,route,request_hash,response,created_at) VALUES(?,?,?,?,?)').bind(key, route, requestHash, JSON.stringify(body), Date.now()),
      ...statements,
    ]);
  } catch (e) {
    const raced = await replay();
    if (raced) return raced;
    if (String(e).includes('UNIQUE constraint failed')) throw new ApiError(409, 'conflict', conflict);
    throw e;
  }
  return json(body, 201);
}

const engine = (r: Row) => ({ id: r.id, name: r.name, description: r.description, developer: r.developer, category: r.category,
  protocols: JSON.parse(r.protocols as string), repositoryUrl: r.repository_url, license: r.license, createdAt: r.created_at });

export const listEngines = (env: Env, url: URL) => page(env, url, 'engines', engine);

async function findEngine(env: Env, id: string) {
  const r = await env.DB.prepare('SELECT * FROM engines WHERE id=?').bind(id).first<Row>();
  if (!r) throw new ApiError(404, 'not_found', 'No engine with that id.');
  return r;
}

async function versionsOf(env: Env, engineId: string) {
  const builds = (await env.DB.prepare(
    `SELECT v.id version_id, v.version, v.created_at, b.* FROM engine_versions v JOIN engine_builds b ON b.version_id=v.id
     WHERE v.engine_id=? ORDER BY v.created_at DESC, b.build_label LIMIT 100`).bind(engineId).all<Row>()).results;
  const files = (await env.DB.prepare(
    `SELECT f.* FROM build_files f JOIN engine_builds b ON b.id=f.build_id JOIN engine_versions v ON v.id=b.version_id
     WHERE v.engine_id=? ORDER BY f.path LIMIT 800`).bind(engineId).all<Row>()).results;
  return builds.map(b => ({
    versionId: b.version_id, version: b.version, createdAt: b.created_at,
    build: { id: b.id, label: b.build_label, environment: b.environment, platforms: b.platforms, requirements: b.requirements,
      capabilities: JSON.parse(b.capabilities as string), provenance: b.provenance, status: b.status, lastTestedAt: b.last_tested_at,
      files: files.filter(f => f.build_id === b.id).map(f => ({ path: f.path, role: f.role, sizeBytes: f.size_bytes, sha256: f.sha256 })) },
  }));
}

export async function getEngine(env: Env, id: string) {
  return json({ ...engine(await findEngine(env, id)), versions: await versionsOf(env, id) });
}
export async function getVersions(env: Env, id: string) {
  await findEngine(env, id);
  return json({ items: await versionsOf(env, id) });
}

/** An engine's match experiments with games, newest first, each scored from this engine's side. Repeated games count once. */
export async function engineMatches(env: Env, id: string) {
  await findEngine(env, id);
  const rows = (await env.DB.prepare(`SELECT x.id, x.name, x.status, x.created_at, me.slot, me.search_limit my_limit, mv.version my_version, mb.build_label my_label,
      ot.search_limit their_limit, oe.id opp_id, oe.name opp_name, ov.version opp_version, ob.build_label opp_label
    FROM experiments x
      JOIN experiment_engines me ON me.experiment_id=x.id JOIN engine_builds mb ON mb.id=me.build_id JOIN engine_versions mv ON mv.id=mb.version_id
      JOIN experiment_engines ot ON ot.experiment_id=x.id AND ot.slot<>me.slot JOIN engine_builds ob ON ob.id=ot.build_id JOIN engine_versions ov ON ov.id=ob.version_id JOIN engines oe ON oe.id=ov.engine_id
    WHERE x.kind='match' AND mv.engine_id=?1 AND (ov.engine_id<>?1 OR me.slot=0) AND EXISTS (SELECT 1 FROM games g WHERE g.experiment_id=x.id)
    ORDER BY x.created_at DESC, x.id DESC LIMIT 10`).bind(id).all<Row>()).results;
  if (!rows.length) return json({ items: [] });
  const tallies = (await env.DB.prepare(`SELECT experiment_id, COUNT(*) n, SUM(result='1/2-1/2') draws, SUM(result=CASE white_slot WHEN 0 THEN '1-0' ELSE '0-1' END) first
    FROM (SELECT DISTINCT experiment_id, white_slot, moves_hash, result FROM games WHERE experiment_id IN (${rows.map(() => '?').join(',')})) GROUP BY experiment_id`).bind(...rows.map(r => r.id)).all<{ experiment_id: string; n: number; draws: number; first: number }>()).results;
  return json({ items: rows.map(r => {
    const t = tallies.find(x => x.experiment_id === r.id)!, lost = t.n - t.draws - t.first;
    return { id: r.id, name: r.name, status: r.status, createdAt: r.created_at, version: `${r.my_version}, ${r.my_label}`, limit: JSON.parse(r.my_limit as string),
      opponent: { id: r.opp_id, name: r.opp_name, version: `${r.opp_version}, ${r.opp_label}`, limit: JSON.parse(r.their_limit as string) },
      games: t.n, wins: r.slot === 0 ? t.first : lost, draws: t.draws, losses: r.slot === 0 ? lost : t.first };
  }) });
}

export async function createEngine(req: Request, env: Env) {
  const input = await readBody(req, engineInput);
  return createOnce(req, env, 'POST /engines', input, async () => {
    const id = newId('eng');
    const now = Date.now();
    return {
      body: { id },
      conflict: 'An engine with that name is already registered.',
      statements: [
        env.DB.prepare('INSERT INTO engines(id,name,description,developer,category,repository_url,license,created_at) VALUES(?,?,?,?,?,?,?,?)')
          .bind(id, input.name, input.description, input.developer || null, input.category, input.repositoryUrl || null, input.license, now),
        audit(env, 'engine.create', id),
      ],
    };
  });
}

export async function createVersion(req: Request, env: Env, engineId: string) {
  const input = await readBody(req, versionInput);
  await findEngine(env, engineId);
  return createOnce(req, env, `POST /engines/${engineId}/versions`, input, async () => {
    const existing = await env.DB.prepare('SELECT id FROM engine_versions WHERE engine_id=? AND version=?').bind(engineId, input.version).first<{ id: string }>();
    const versionId = existing?.id ?? newId('ver');
    const buildId = newId('bld');
    const b = input.build;
    return {
      body: { versionId, buildId },
      conflict: 'That version already has a build with this label and environment.',
      statements: [
        ...(existing ? [] : [env.DB.prepare('INSERT INTO engine_versions(id,engine_id,version,created_at) VALUES(?,?,?,?)').bind(versionId, engineId, input.version, Date.now())]),
        // Capabilities stay empty until the build is actually tested.
        env.DB.prepare(`INSERT INTO engine_builds(id,version_id,build_label,environment,platforms,requirements,capabilities,provenance,status)
          VALUES(?,?,?,?,?,?,'{}',?,?)`).bind(buildId, versionId, b.label, b.environment, b.platforms, b.requirements, b.provenance, b.status),
        ...b.files.map(f => env.DB.prepare('INSERT INTO build_files(build_id,path,role,size_bytes,sha256) VALUES(?,?,?,?,?)').bind(buildId, f.path, f.role, f.sizeBytes, f.sha256)),
        audit(env, 'build.create', buildId),
      ],
    };
  });
}

export async function revokeBuild(env: Env, id: string) {
  const b = await env.DB.prepare('SELECT status FROM engine_builds WHERE id=?').bind(id).first<{ status: string }>();
  if (!b) throw new ApiError(404, 'not_found', 'No build with that id.');
  if (b.status !== 'revoked') await env.DB.batch([env.DB.prepare("UPDATE engine_builds SET status='revoked' WHERE id=?").bind(id), audit(env, 'build.revoke', id)]);
  return json({ id, status: 'revoked' });
}

/** A package whose files this deployment actually serves. */
const availablePackage = (files: Parameters<typeof matchPackage>[0]) => {
  const pkg = matchPackage(files);
  return pkg && AVAILABLE_PACKAGES.includes(pkg.id) ? pkg : undefined;
};

export async function approveBuild(req: Request, env: Env, id: string) {
  const input = await readBody(req, approvalInput);
  const b = await env.DB.prepare('SELECT status, environment FROM engine_builds WHERE id=?').bind(id).first<{ status: string; environment: string }>();
  if (!b) throw new ApiError(404, 'not_found', 'No build with that id.');
  if (b.status === 'revoked' || b.status === 'planned') throw new ApiError(409, 'illegal_transition', `A ${b.status} build cannot be approved.`);
  const files = (await env.DB.prepare('SELECT path, role, sha256, size_bytes sizeBytes FROM build_files WHERE build_id=?').bind(id).all<{ path: string; role: string; sha256: string; sizeBytes: number }>()).results;
  const pkg = b.environment === 'browser_wasm' ? availablePackage(files) : undefined;
  // A native build has no shipped package: what makes it trustworthy is that the desktop worker will run only a binary with exactly this hash.
  if (b.environment === 'native' && !isNativeFiles(files.map(f => ({ role: f.role, sizeBytes: f.sizeBytes })))) throw new ApiError(409, 'not_in_release', 'A native build must be one binary file, with licence files only.');
  if (!pkg && b.environment !== 'native') throw new ApiError(409, 'not_in_release', 'These files are not part of this release, so this build cannot run here. Paths, sizes and hashes must all match.');
  // The state check is repeated in the UPDATE so a concurrent revoke cannot be undone.
  await env.DB.batch([
    env.DB.prepare("UPDATE engine_builds SET status='approved', uci_options=?, capabilities=?, last_tested_at=? WHERE id=? AND status <> 'revoked'")
      .bind(JSON.stringify(input.uciOptions), JSON.stringify({ ...input.capabilities, ...(pkg?.repeatable ? { repeatable: pkg.repeatable } : {}), idName: input.idName }), Date.now(), id),
    audit(env, 'build.approve', id),
  ]);
  const after = await env.DB.prepare('SELECT status FROM engine_builds WHERE id=?').bind(id).first<{ status: string }>();
  return json({ id, status: after!.status });
}

/** The packages this release ships, so an administrator can register one without retyping hashes. */
export const releasePackages = () => json({ items: RELEASE_PACKAGES.map(p => ({ ...p, available: AVAILABLE_PACKAGES.includes(p.id), files: p.files.map(({ from: _, ...f }) => f) })) });

export async function listBuilds(env: Env) {
  const files = (await env.DB.prepare(`SELECT f.build_id, f.path, f.role, f.sha256, f.size_bytes sizeBytes FROM build_files f
    JOIN engine_builds b ON b.id=f.build_id WHERE b.status <> 'revoked' AND b.environment IN ('browser_wasm','native') LIMIT 1600`).all<{ build_id: string; path: string; role: string; sha256: string; sizeBytes: number }>()).results;
  const rows = (await env.DB.prepare(
    `SELECT b.id, b.build_label, b.environment, b.status, b.capabilities, v.version, e.name FROM engine_builds b
     JOIN engine_versions v ON v.id=b.version_id JOIN engines e ON e.id=v.engine_id
     WHERE b.status <> 'revoked' AND b.id NOT IN (SELECT build_id FROM source_builds) ORDER BY e.name, v.created_at DESC LIMIT 200`).all<Row>()).results;
  // Builds that opted-in desktop workers make from source: the newest 100 not revoked, listed apart so they never crowd out the others.
  const sources = (await env.DB.prepare(`SELECT b.id, b.build_label, b.environment, b.status, b.capabilities, v.version, e.name,
      s.repo_url, s.commit_sha, s.bench, bs.repo_url base_repo, bs.commit_sha base_commit
     FROM source_builds s JOIN engine_builds b ON b.id=s.build_id JOIN engine_versions v ON v.id=b.version_id JOIN engines e ON e.id=v.engine_id
     LEFT JOIN source_builds bs ON bs.build_id=s.base_build_id WHERE b.status <> 'revoked' ORDER BY b.rowid DESC LIMIT 100`).all<Row>()).results;
  return json({ items: [...rows, ...sources].map(r => {
    const own = files.filter(f => f.build_id === r.id).map(({ build_id: _, ...f }) => f);
    const pkg = r.environment === 'browser_wasm' && own.length ? availablePackage(own) : undefined;
    return { id: r.id, engine: r.name, version: r.version, label: r.build_label, environment: r.environment, status: r.status,
      capabilities: JSON.parse(r.capabilities as string), runtime: pkg ? { base: `/engines/${pkg.id}/`, files: own, source: pkg.source } : null,
      // What the desktop worker checks a local binary against.
      native: r.environment === 'native' ? (own.find(f => f.role === 'binary') ? { sha256: own.find(f => f.role === 'binary')!.sha256, sizeBytes: own.find(f => f.role === 'binary')!.sizeBytes } : null) : null,
      // Built from source by each worker that opted in: where to fetch it, the bench to check, and the main line it may differ from.
      source: r.repo_url ? { repoUrl: r.repo_url, commit: r.commit_sha, bench: r.bench, base: r.base_repo ? { repoUrl: r.base_repo, commit: r.base_commit } : null } : null };
  }) });
}

const experiment = (r: Row) => ({ id: r.id, kind: r.kind, name: r.name, description: r.description, researchQuestion: r.research_question,
  status: r.status, configHash: r.config_hash, seed: r.seed, version: r.version, createdBy: r.created_by, createdAt: r.created_at });

export const listExperiments = (env: Env, url: URL) => page(env, url, 'experiments', experiment);

export async function getExperiment(env: Env, id: string) {
  const r = await env.DB.prepare('SELECT * FROM experiments WHERE id=?').bind(id).first<Row>();
  if (!r) throw new ApiError(404, 'not_found', 'No experiment with that id.');
  const engines = (await env.DB.prepare(
    `SELECT x.slot, x.build_id, x.search_limit, b.build_label, b.status, v.version, e.name FROM experiment_engines x
     JOIN engine_builds b ON b.id=x.build_id JOIN engine_versions v ON v.id=b.version_id JOIN engines e ON e.id=v.engine_id
     WHERE x.experiment_id=? ORDER BY x.slot`).bind(id).all<Row>()).results;
  const logs = (await env.DB.prepare('SELECT at, level, event, detail FROM experiment_logs WHERE experiment_id=? ORDER BY id DESC LIMIT 100').bind(id).all<Row>()).results.reverse();
  const config = JSON.parse(r.config as string);
  return json({ ...experiment(r), config, missing: missingConfig(config), logs,
    engines: engines.map(x => ({ slot: x.slot, buildId: x.build_id, engine: x.name, version: x.version, label: x.build_label, buildStatus: x.status, limit: JSON.parse(x.search_limit as string) })) });
}

/** Every build exists and is not revoked, and no limit is above what its engine package allows. Throws 422 otherwise. */
export async function checkEngines(env: Env, engines: ExperimentInput['engines']) {
  const ids = [...new Set(engines.map(e => e.buildId))];
  if (!ids.length) return;
  const found = (await env.DB.prepare(`SELECT id FROM engine_builds WHERE status <> 'revoked' AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results;
  if (found.length !== ids.length) throw new ApiError(422, 'validation_failed', 'engines: a selected build does not exist or has been revoked.');
  const files = (await env.DB.prepare(`SELECT build_id, path, sha256, size_bytes sizeBytes FROM build_files WHERE build_id IN (${ids.map(() => '?').join(',')})`).bind(...ids)
    .all<{ build_id: string; path: string; sha256: string; sizeBytes: number }>()).results;
  for (const e of engines) {
    const own = files.filter(f => f.build_id === e.buildId);
    const pkg = own.length ? matchPackage(own) : undefined;
    if (pkg && e.limit.value > pkg.limits.max[e.limit.type]) throw new ApiError(422, 'validation_failed', `engines: ${pkg.engine.name} allows at most ${pkg.limits.max[e.limit.type]} ${e.limit.type}.`);
  }
}

/**
 * The configuration hash covers what affects results, not the title or prose. Fields added later enter it only when present,
 * so an experiment configured without them hashes exactly as before they existed. `confirm` and `author` are not in it:
 * they say what happens after the match and who proposed it, not how its games are played.
 */
export async function experimentHash(input: ExperimentInput) {
  const openings = input.kind === 'match' && !input.positions.length ? { openingSet: OPENING_SET } : {};
  const comparison = input.compare ? { compare: true, scorer: SCORER_VERSION } : {};
  return sha256(canonicalJson({ kind: input.kind, engines: input.engines, positions: input.positions, games: input.games, seed: input.seed, multipv: input.multipv, ...openings, ...comparison, ...(input.sprt ? { sprt: input.sprt } : {}), ...(input.randomPlies ? { randomPlies: input.randomPlies } : {}), ...(Object.keys(resourcePayload(input.resources)).length ? { resources: input.resources } : {}) }));
}

export async function createExperiment(req: Request, env: Env) {
  const input = await readBody(req, experimentInput);
  return createOnce(req, env, 'POST /experiments', input, async () => {
    await checkEngines(env, input.engines);
    const id = newId('exp');
    const now = Date.now();
    const missing = missingConfig(input);
    const status = missing.length ? 'draft' : 'configured';
    const config = canonicalJson(input);
    // The hash covers what affects results, not the title or prose.
    const configHash = await experimentHash(input);
    return {
      body: { id, status, missing },
      conflict: 'This experiment could not be created because of a conflicting record.',
      statements: [
        env.DB.prepare(`INSERT INTO experiments(id,kind,name,description,research_question,config,config_hash,seed,status,created_by,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,'admin',?)`).bind(id, input.kind, input.name, input.description, input.researchQuestion, config, configHash, input.seed, status, now),
        ...input.engines.map((e, i) => env.DB.prepare('INSERT INTO experiment_engines(experiment_id,slot,build_id,search_limit) VALUES(?,?,?,?)').bind(id, i, e.buildId, JSON.stringify(e.limit))),
        env.DB.prepare("INSERT INTO experiment_logs(experiment_id,at,level,event,detail) VALUES(?,?,'info','experiment.created',?)").bind(id, now, `status ${status}`),
        audit(env, 'experiment.create', id),
      ],
    };
  });
}

export async function overview(env: Env) {
  const now = Date.now();
  const [counts, byStatus, recent, jobs, work] = await env.DB.batch<Row>([
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM engines) engines, (SELECT COUNT(*) FROM engine_versions) versions,
      (SELECT COUNT(*) FROM engine_builds WHERE status <> 'revoked') builds, (SELECT COUNT(*) FROM games) games, (SELECT COUNT(*) FROM experiments) experiments`),
    env.DB.prepare('SELECT status, COUNT(*) n FROM experiments GROUP BY status'),
    env.DB.prepare('SELECT * FROM experiments ORDER BY created_at DESC, id DESC LIMIT 5'),
    env.DB.prepare('SELECT state, COUNT(*) n FROM jobs GROUP BY state'),
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM workers WHERE last_seen_at > ?) activeWorkers,
      (SELECT COUNT(DISTINCT j.payload ->> 'fen') FROM results r JOIN jobs j ON j.id=r.job_id WHERE r.status='accepted') positionsAnalysed`).bind(now - 120_000),
  ]);
  return json({ ...counts!.results[0], experimentsByStatus: Object.fromEntries(byStatus!.results.map(r => [r.status, r.n])), recentExperiments: recent!.results.map(experiment),
    jobs: Object.fromEntries(jobs!.results.map(r => [r.state, r.n])), ...work!.results[0] });
}
