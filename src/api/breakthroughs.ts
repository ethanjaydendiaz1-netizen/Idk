// Two-stage testing, as fishtest does it: a screening match with a sequential test, then, only if it accepts H1, an automatic
// confirmation match at a larger budget with fresh openings. A candidate that passes both is recorded as a breakthrough, with
// credit to its proposer and to every worker whose accepted games went into either match.
//
// What a breakthrough is: the candidate build beat the base build in two independent sequential tests, at two budgets, under the
// experiment's settings. What it is not: proof of a general Elo gain. The Elo stored is the confirmation match's estimate, which
// is biased upward because the test stopped at a boundary; the decision, not the number, is what the test controls.
import { canonicalJson, experimentInput, type ExperimentInput } from '../shared/schemas.ts';
import { matchStats, type GameRow } from '../shared/stats.ts';
import { checkEngines, experimentHash } from './registry.ts';
import { ApiError, json, newId, sha256, type Env } from './http.ts';
import { proposalDecided } from './proposals.ts';

type Row = Record<string, any>;
/** Shown as a "major" breakthrough when the confirmation's 95% interval lies entirely above this many Elo. A label, not a gate. */
export const MAJOR_ELO = 30;

const logLine = (env: Env, experimentId: string, event: string, detail: string, level: 'info' | 'warn' = 'info') =>
  env.DB.prepare('INSERT INTO experiment_logs(experiment_id,at,level,event,detail) VALUES(?,?,?,?,?)').bind(experimentId, Date.now(), level, event, detail);

/**
 * Runs once per decided match (the caller guarantees "once"). A screening match that asked for confirmation and accepted H1 gets
 * its confirmation created and started; a confirmation match that accepted H1 becomes a breakthrough. Problems are logged on the
 * experiment, never thrown: the game that triggered this has already been accepted.
 */
export async function afterDecision(env: Env, experimentId: string, verdict: string, start: (env: Env, id: string) => Promise<Response>) {
  try {
    const x = await env.DB.prepare('SELECT name, config FROM experiments WHERE id=?').bind(experimentId).first<Row>();
    if (!x) return;
    const config = JSON.parse(x.config) as ExperimentInput & { confirmationOf?: string };
    if (config.confirmationOf) {
      if (verdict === 'h1') {
        await recordBreakthrough(env, config.confirmationOf, experimentId, config);
        await proposalDecided(env, config.confirmationOf, 'passed', `Confirmed by ${experimentId}.`);
      } else {
        await env.DB.batch([
          logLine(env, experimentId, 'confirmation.failed', `Not confirmed (${verdict}); no breakthrough is recorded.`),
          logLine(env, config.confirmationOf, 'confirmation.failed', `Confirmation ${experimentId} did not confirm (${verdict}).`),
        ]);
        await proposalDecided(env, config.confirmationOf, 'failed', `The screening passed, but the confirmation ${experimentId} did not (${verdict}).`);
      }
      return;
    }
    if (verdict !== 'h1') await proposalDecided(env, experimentId, 'failed', `The screening match did not pass (${verdict}).`);
    if (!config.confirm || verdict !== 'h1') return;
    await startConfirmation(env, experimentId, x.name, config, start);
  } catch (e) {
    console.error(JSON.stringify({ event: 'breakthrough.error', experimentId, error: String(e) }));
    await logLine(env, experimentId, 'confirmation.error', 'The follow-up step failed on the server; see the server log.', 'warn').run().catch(() => {});
  }
}

async function startConfirmation(env: Env, parentId: string, parentName: string, config: ExperimentInput, start: (env: Env, id: string) => Promise<Response>) {
  const factor = config.confirm!.factor;
  // A fresh seed, fixed by the screening experiment's id, so with random opening moves the confirmation plays different games.
  const seed = parseInt((await sha256(`confirm:${parentId}`)).slice(0, 7), 16);
  // Not carried over: the confirm option (no third stage) and the proposal link, which belongs to the screening only.
  const { confirm: _, author, proposalId: _p, ...rest } = config as ExperimentInput & { proposalId?: string };
  const parsed = experimentInput.safeParse({
    ...rest, ...(author ? { author } : {}), seed,
    name: `Confirmation ×${factor}: ${parentName}`.slice(0, 120),
    description: `Started automatically because ${parentId} accepted H1. Same builds and settings, every search limit ×${factor}, new seed.`,
    engines: config.engines.map(e => ({ buildId: e.buildId, limit: { type: e.limit.type, value: e.limit.value * factor } })),
  });
  if (!parsed.success) {
    await logLine(env, parentId, 'confirmation.not_started', `The confirmation is not valid: ${parsed.error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`, 'warn').run();
    return;
  }
  const input = parsed.data;
  try { await checkEngines(env, input.engines); }
  catch (e) {
    await logLine(env, parentId, 'confirmation.not_started', e instanceof ApiError ? e.message : String(e), 'warn').run();
    return;
  }
  const id = newId('exp'), now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO experiments(id,kind,name,description,research_question,config,config_hash,seed,status,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,'configured','auto',?)`).bind(id, input.kind, input.name, input.description, input.researchQuestion,
      canonicalJson({ ...input, confirmationOf: parentId }), await experimentHash(input), input.seed, now),
    ...input.engines.map((e, i) => env.DB.prepare('INSERT INTO experiment_engines(experiment_id,slot,build_id,search_limit) VALUES(?,?,?,?)').bind(id, i, e.buildId, JSON.stringify(e.limit))),
    logLine(env, id, 'experiment.created', `confirmation of ${parentId}`),
    logLine(env, parentId, 'confirmation.created', id),
    env.DB.prepare("INSERT INTO audit_events(at,actor,action,target,detail) VALUES(?,'auto','experiment.confirm',?,?)").bind(now, id, parentId),
  ]);
  try { await start(env, id); }
  catch (e) { await logLine(env, id, 'confirmation.not_started', e instanceof ApiError ? e.message : String(e), 'warn').run(); }
}

async function recordBreakthrough(env: Env, screeningId: string, confirmationId: string, config: ExperimentInput) {
  const games = (await env.DB.prepare('SELECT pair_no pairNo, white_slot whiteSlot, result, moves_hash movesHash, opening_name opening FROM games WHERE experiment_id=?')
    .bind(confirmationId).all<GameRow>()).results;
  const stats = matchStats(games);
  const slots = (await env.DB.prepare('SELECT slot, build_id FROM experiment_engines WHERE experiment_id=? ORDER BY slot').bind(confirmationId).all<Row>()).results;
  const id = newId('brk'), now = Date.now();
  const elo = stats.elo;
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO breakthroughs(id,screening_id,confirmation_id,candidate_build_id,base_build_id,author,elo,elo_low,elo_high,pairs,games,created_at)
      VALUES(?,?,?,?,?,COALESCE(?,(SELECT author FROM proposals WHERE screening_id=?)),?,?,?,?,?,?)`)
      .bind(id, screeningId, confirmationId, slots[0]!.build_id, slots[1]!.build_id, config.author ?? null, screeningId,
      elo?.value ?? null, elo?.low ?? null, elo?.high ?? null, Math.max(1, stats.pairs.distinct), Math.max(1, games.length), now),
    // Credit: accepted games per worker, in either stage. Rejected or unsubmitted work earns nothing.
    env.DB.prepare(`INSERT INTO breakthrough_credits(breakthrough_id, worker_id, games)
      SELECT ?1, l.worker_id, COUNT(*) FROM games g JOIN results r ON r.id=g.result_id JOIN job_leases l ON l.id=r.lease_id
      WHERE g.experiment_id IN (?2, ?3) AND r.status='accepted' AND EXISTS (SELECT 1 FROM breakthroughs WHERE id=?1)
      GROUP BY l.worker_id`).bind(id, screeningId, confirmationId),
    logLine(env, confirmationId, 'breakthrough.recorded', id),
    logLine(env, screeningId, 'breakthrough.recorded', id),
    env.DB.prepare("INSERT INTO audit_events(at,actor,action,target,detail) VALUES(?,'auto','breakthrough.record',?,?)").bind(now, id, confirmationId),
  ]);
}

const engineName = `(SELECT e.name || ' ' || v.version || ' (' || b.build_label || ')' FROM engine_builds b JOIN engine_versions v ON v.id=b.version_id
  JOIN engines e ON e.id=v.engine_id WHERE b.id=%s)`;

/** Public: every breakthrough, newest first, with its top credited contributors by public name. */
export async function listBreakthroughs(env: Env) {
  const rows = (await env.DB.prepare(`SELECT x.*, ${engineName.replace('%s', 'x.candidate_build_id')} candidate, ${engineName.replace('%s', 'x.base_build_id')} base,
    (SELECT COUNT(*) FROM breakthrough_credits c WHERE c.breakthrough_id=x.id) contributors
    FROM breakthroughs x ORDER BY x.created_at DESC LIMIT 100`).all<Row>()).results;
  const credits = rows.length ? (await env.DB.prepare(`SELECT c.breakthrough_id, w.credit_name name, c.games FROM breakthrough_credits c JOIN workers w ON w.id=c.worker_id
    WHERE c.breakthrough_id IN (${rows.map(() => '?').join(',')}) ORDER BY c.games DESC`).bind(...rows.map(r => r.id)).all<Row>()).results : [];
  return json({
    majorElo: MAJOR_ELO,
    items: rows.map(r => {
      const own = credits.filter(c => c.breakthrough_id === r.id);
      return {
        id: r.id, screeningId: r.screening_id, confirmationId: r.confirmation_id, candidate: r.candidate, base: r.base, author: r.author,
        elo: r.elo === null ? null : { value: r.elo, low: r.elo_low, high: r.elo_high }, major: r.elo_low !== null && r.elo_low >= MAJOR_ELO,
        pairs: r.pairs, games: r.games, contributors: r.contributors, createdAt: r.created_at,
        // Named contributors only; anonymous ones are counted, not listed.
        credited: own.filter(c => c.name).slice(0, 10).map(c => ({ name: c.name, games: c.games })),
        anonymousGames: own.filter(c => !c.name).reduce((s, c) => s + c.games, 0),
      };
    }),
  });
}

/**
 * Public: accepted results and breakthroughs per public name. Names are not accounts, so all workers that used the same name
 * (case ignored) are added together; anyone can use any name, which the page says.
 */
export async function leaderboard(env: Env) {
  const named = (await env.DB.prepare(`SELECT MIN(w.credit_name) name, SUM(w.accepted_count) results,
      (SELECT COUNT(DISTINCT c.breakthrough_id) FROM breakthrough_credits c JOIN workers w2 ON w2.id=c.worker_id WHERE lower(w2.credit_name)=lower(w.credit_name)) breakthroughs
    FROM workers w WHERE w.credit_name IS NOT NULL GROUP BY lower(w.credit_name) HAVING SUM(w.accepted_count) > 0
    ORDER BY breakthroughs DESC, results DESC LIMIT 50`).all<Row>()).results;
  const anon = await env.DB.prepare('SELECT COALESCE(SUM(accepted_count),0) results, COUNT(*) workers FROM workers WHERE credit_name IS NULL AND accepted_count > 0').first<Row>();
  return json({ items: named.map(r => ({ name: r.name, results: r.results, breakthroughs: r.breakthroughs })), anonymous: { results: anon!.results, workers: anon!.workers } });
}
