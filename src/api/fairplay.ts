// Fair play for rated online games. The server keeps what it measures itself (move times, a keyed hash of each seat's network)
// and what each player's page reports about that player's own moves. The owner's analysis run (dist/ucrn-train.mjs fairplay)
// fetches finished rated games, analyses them with an engine on the owner's computer, and sends one report per player per game.
// Each report updates the account's assessment (src/shared/fairplay.ts); an account whose play is unlike people of its rating is
// put up for review. Only the administrator closes an account. Closing it ends its rated play, takes it off the rating list, and
// returns what it won to the opponents who lost it: points and rating, once per opponent and game.
import { assess, chanceOf, FAIRPLAY, resultsContext, scorable, siteScale, type PerMove, type ReportRow } from '../shared/fairplay.ts';
import { measuredWith } from '../shared/fairplay-model.ts';
import { expectedScore, START_DEVIATION, START_RATING } from '../shared/rating.ts';
import { fairplayDecisionInput, fairplayReportsInput } from '../shared/schemas.ts';
import { ApiError, json, readBody, type Env } from './http.ts';
import { mirrorSql } from './ratings.ts';
import { authAccount, state } from './rewards.ts';

type Row = Record<string, any>;
const parse = <T>(s: string | null | undefined, d: T): T => { try { return s ? JSON.parse(s) as T : d; } catch { return d; } };
const toRow = (r: Row): ReportRow => ({ id: r.game_id, rating: r.rating, engine: r.engine, analysed: r.analysed, accuracy: r.accuracy, timeCv: r.time_cv, timeCorr: r.time_corr,
  flags: parse(r.flags, {}), perMove: parse(r.per_move, []), awayPlies: parse<(Row | null)[]>(r.signals, []).flatMap((s, i) => (Number(s?.blurMs ?? 0) >= AWAY_MS ? [i] : [])) });
/** A move counts as made after leaving the page when the page had lost focus for this long. */
const AWAY_MS = 1000;
/** Reports used to work out how this site's ratings compare with the measured scale. */
const SCALE_REPORTS = 400;

/** Finished rated games that have no report yet, oldest first, with what the analysis needs. */
export async function pending(_req: Request, env: Env, url: URL) {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 20) || 20));
  const rows = (await env.DB.prepare(`SELECT id, variant, start_fen, moves, times, signals, white_account, black_account, white_rating, black_rating, result, reason, updated_at
    FROM play_games g WHERE rated=1 AND status='finished' AND white_account IS NOT NULL AND black_account IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM fairplay_reports r WHERE r.game_id=g.id)
    ORDER BY EXISTS (SELECT 1 FROM fairplay_flags f WHERE f.game_id=g.id) DESC, updated_at LIMIT ?`).bind(limit).all<Row>()).results;
  return json({ items: rows.map(g => ({ id: g.id, variant: g.variant, startFen: g.start_fen, moves: parse<string[]>(g.moves, []), times: parse<(number | null)[]>(g.times, []),
    signals: parse<unknown[]>(g.signals, []), result: g.result, reason: g.reason, white: { account: g.white_account, rating: g.white_rating }, black: { account: g.black_account, rating: g.black_rating } })) });
}

/** Stores the analysis of some games and updates both players' assessments. The accounts and ratings come from the game row. */
export async function submitReports(req: Request, env: Env) {
  const body = await readBody(req, fairplayReportsInput);
  const now = Date.now(), touched = new Set<string>();
  let stored = 0;
  for (const it of body.items) {
    const g = await env.DB.prepare("SELECT * FROM play_games WHERE id=? AND rated=1 AND status='finished'").bind(it.gameId).first<Row>();
    if (!g) throw new ApiError(422, 'validation_failed', `${it.gameId} is not a finished rated game.`);
    const moves = parse<string[]>(g.moves, []);
    for (const s of ['white', 'black'] as const) {
      const r = it[s];
      if (!r) continue;
      const own = Math.ceil(moves.length / 2) + 1;
      if (r.moves > own || r.analysed > r.moves || r.matches > r.analysed || r.hard > r.analysed || r.hardMatches > Math.min(r.hard, r.matches) || r.blurredMatches > r.blurred || r.blurred > r.analysed)
        throw new ApiError(422, 'validation_failed', `The ${s} report of ${it.gameId} does not add up.`);
      for (const [ply, played] of r.perMove) if (moves[ply] !== played) throw new ApiError(422, 'validation_failed', `The ${s} report of ${it.gameId} names a move that was not played.`);
      await env.DB.prepare(`INSERT OR REPLACE INTO fairplay_reports(game_id,account_id,rating,engine,moves,analysed,matches,hard,hard_matches,cpl_sum,accuracy,time_cv,time_corr,blurred,blurred_matches,flags,per_move,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(g.id, g[`${s}_account`], g[`${s}_rating`] ?? START_RATING, body.engine, r.moves, r.analysed, r.matches, r.hard, r.hardMatches, r.cplSum,
        r.accuracy, r.timeCv, r.timeCorr, r.blurred, r.blurredMatches, JSON.stringify(r.flags), JSON.stringify(r.perMove), now).run();
      touched.add(g[`${s}_account`]); stored++;
    }
  }
  const cases = [], site = await siteReports(env);
  for (const id of touched) cases.push(await recompute(env, id, site));
  return json({ stored, cases: cases.map(c => ({ account: c.account, status: c.status, score: c.assessment.score })) });
}

/** Results and possible rating manipulation, for the reviewer: not part of the score. */
async function context(env: Env, id: string) {
  const since = Date.now() - 30 * 86400_000;
  const games = (await env.DB.prepare(`SELECT h.score, h.before, h.opponent, COALESCE(h.deviation, 80) deviation FROM rating_history h WHERE h.account_id=? ORDER BY h.at DESC LIMIT 50`).bind(id).all<Row>()).results;
  const results = resultsContext(games.map(g => ({ score: g.score, expected: expectedScore({ rating: g.before, deviation: g.deviation }, { rating: g.opponent, deviation: g.deviation }) })));
  const pairs = (await env.DB.prepare(`SELECT CASE WHEN g.white_account=?1 THEN g.black_account ELSE g.white_account END opp, COUNT(*) n, SUM(h.score) won,
      SUM(CASE WHEN json_array_length(g.moves) < 20 THEN 1 ELSE 0 END) short
    FROM rating_history h JOIN play_games g ON g.id=h.game_id WHERE h.account_id=?1 AND h.at > ?2 GROUP BY opp ORDER BY n DESC LIMIT 5`).bind(id, since).all<Row>()).results;
  const sameNet = (await env.DB.prepare(`SELECT COUNT(*) n FROM play_games WHERE rated=1 AND white_net IS NOT NULL AND white_net=black_net AND (white_account=?1 OR black_account=?1)`).bind(id).first<Row>())?.n ?? 0;
  const manipulation: string[] = [];
  for (const p of pairs) if (p.n >= 5 && (p.won / p.n >= 0.8 || p.won / p.n <= 0.2)) manipulation.push(`${p.n} rated games against one account in 30 days, scoring ${Math.round(p.won / p.n * 100)}%${p.short ? `, ${p.short} under 20 moves` : ''}.`);
  if (sameNet >= 3) manipulation.push(`${sameNet} rated games where both players joined from the same network.`);
  return { results, pairs: pairs.map(p => ({ opponent: p.opp, games: p.n, score: p.won, short: p.short })), sameNet, manipulation };
}

/** The newest reports on accounts in good standing with no open case, for the site's rating scale. */
async function siteReports(env: Env): Promise<ReportRow[]> {
  return (await env.DB.prepare(`SELECT r.game_id, r.account_id, r.rating, r.engine, r.analysed, r.accuracy, r.per_move FROM fairplay_reports r JOIN reward_accounts a ON a.id=r.account_id
    WHERE a.fair_play='ok' AND r.analysed>0 AND NOT EXISTS (SELECT 1 FROM fairplay_cases c WHERE c.account_id=a.id AND c.status='open') ORDER BY r.created_at DESC LIMIT ?`).bind(SCALE_REPORTS).all<Row>()).results.map(r => ({ ...toRow(r), account: r.account_id }));
}

/** Works out an account's assessment from its reports, its rating now and the site's rating scale, and opens or updates its case. */
export async function recompute(env: Env, id: string, site?: ReportRow[]) {
  const own = (await env.DB.prepare(`SELECT r.*, g.signals FROM fairplay_reports r JOIN play_games g ON g.id=r.game_id WHERE r.account_id=? ORDER BY g.updated_at DESC, r.created_at DESC LIMIT ?`)
    .bind(id, FAIRPLAY.maxGames).all<Row>()).results.map(toRow);
  const who = await env.DB.prepare(`SELECT COALESCE(p.rating, a.rating) rating, p.deviation FROM reward_accounts a LEFT JOIN player_ratings p ON p.account_id=a.id AND p.pool='chess' WHERE a.id=?`).bind(id).first<Row>();
  const a = assess(own, { rating: who?.rating ?? START_RATING, deviation: who?.deviation ?? START_DEVIATION }, siteScale((site ?? await siteReports(env)).filter(r => r.account !== id)));
  const ctx = await context(env, id);
  // Opponents' reports ask for a look; one report alone keeps the case on watch, reports from two different players open it.
  const flagged = (await env.DB.prepare(`SELECT COUNT(*) n, COUNT(DISTINCT COALESCE(reporter_account, game_id || seat)) who FROM fairplay_flags WHERE reported_account=? AND at > ?`)
    .bind(id, Date.now() - 90 * 86400_000).first<Row>()) ?? { n: 0, who: 0 };
  const review = a.review || ctx.manipulation.length > 0 || flagged.who >= 2;
  const reasons = [...a.reasons, ...ctx.manipulation.map(m => `Possible rating manipulation: ${m}`),
    ...(flagged.n ? [`Reported by opponents in ${flagged.n} game${flagged.n === 1 ? '' : 's'} in 90 days (${flagged.who} different player${flagged.who === 1 ? '' : 's'}). A report asks for a look; it is not evidence.`] : [])];
  const prev = await env.DB.prepare('SELECT * FROM fairplay_cases WHERE account_id=?').bind(id).first<Row>();
  let status: string = review ? 'open' : 'watch';
  if (prev?.status === 'closed') status = 'closed';
  else if (prev?.status === 'open') status = 'open';
  else if (prev?.status === 'cleared') status = review && a.score >= (prev.cleared_score ?? 0) + FAIRPLAY.reopenMargin ? 'open' : 'cleared';
  await env.DB.prepare(`INSERT INTO fairplay_cases(account_id,status,score,reasons,evidence,updated_at) VALUES(?1,?2,?3,?4,?5,?6)
    ON CONFLICT(account_id) DO UPDATE SET status=?2, score=?3, reasons=?4, evidence=?5, updated_at=?6`)
    .bind(id, status, a.score, JSON.stringify(reasons), JSON.stringify({ assessment: a, context: ctx }), Date.now()).run();
  return { account: id, status, assessment: a, context: ctx, reasons };
}

/** The review queue: open cases first, by score; then the rest. */
export async function queue(_req: Request, env: Env, url: URL) {
  const status = url.searchParams.get('status');
  const rows = (await env.DB.prepare(`SELECT c.account_id, c.status, c.score, c.reasons, c.updated_at, c.decided_at, a.public_name, a.rating, a.rated_games,
      (SELECT COUNT(*) FROM fairplay_reports r WHERE r.account_id=c.account_id) reports,
      (SELECT COUNT(*) FROM fairplay_flags f WHERE f.reported_account=c.account_id) flagged
    FROM fairplay_cases c JOIN reward_accounts a ON a.id=c.account_id WHERE (?1 IS NULL OR c.status=?1)
    ORDER BY c.status='open' DESC, flagged > 0 DESC, c.score DESC LIMIT 200`).bind(status).all<Row>()).results;
  const pendingGames = (await env.DB.prepare(`SELECT COUNT(*) n FROM play_games g WHERE rated=1 AND status='finished' AND white_account IS NOT NULL AND black_account IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM fairplay_reports r WHERE r.game_id=g.id)`).first<Row>())?.n ?? 0;
  return json({ pendingGames, items: rows.map(r => ({ account: r.account_id, name: r.public_name ?? null, rating: Math.round(r.rating), ratedGames: r.rated_games, reports: r.reports, flagged: r.flagged,
    status: r.status, score: r.score, reasons: parse<string[]>(r.reasons, []), updatedAt: r.updated_at, decidedAt: r.decided_at })) });
}

/** One account: a fresh assessment, its context, and its reports with the moves the reviewer may want to look at. */
export async function detail(_req: Request, env: Env, id: string) {
  const a = await env.DB.prepare('SELECT id, public_name, rating, rated_games, peak_rating, fair_play FROM reward_accounts WHERE id=?').bind(id).first<Row>();
  if (!a) throw new ApiError(404, 'not_found', 'There is no such account.');
  const c = await recompute(env, id);
  const kase = await env.DB.prepare('SELECT * FROM fairplay_cases WHERE account_id=?').bind(id).first<Row>();
  const reports = (await env.DB.prepare(`SELECT r.*, g.white_account = r.account_id white, g.result, g.reason, g.variant, g.white_name, g.black_name
    FROM fairplay_reports r JOIN play_games g ON g.id=r.game_id WHERE r.account_id=? ORDER BY r.created_at DESC LIMIT 50`).bind(id).all<Row>()).results;
  return json({
    account: { id: a.id, name: a.public_name ?? null, rating: Math.round(a.rating), ratedGames: a.rated_games, peak: Math.round(a.peak_rating), fairPlay: a.fair_play },
    case: { status: kase?.status ?? 'watch', note: kase?.note ?? null, decidedAt: kase?.decided_at ?? null, decidedBy: kase?.decided_by ?? null },
    assessment: c.assessment, context: c.context, reasons: c.reasons,
    reports: reports.map(r => ({ gameId: r.game_id, color: r.white ? 'white' : 'black', opponent: (r.white ? r.black_name : r.white_name) ?? null, result: r.result, reason: r.reason,
      rating: Math.round(r.rating), engine: r.engine, scored: scorable(toRow(r)), moves: r.moves, analysed: r.analysed, matches: r.matches, hard: r.hard, hardMatches: r.hard_matches,
      acpl: r.analysed ? Math.round(r.cpl_sum / r.analysed) : null, accuracy: r.accuracy, timeCv: r.time_cv, timeCorr: r.time_corr, flags: parse(r.flags, {}) })),
  });
}

/**
 * The administrator's decision. clear: the case is closed as fair, and reopens only if the evidence grows well beyond today's.
 * close: the account is closed for fair play, and every rated game it gained from is reversed for the opponent: the points it
 * won come back to them (and are taken from it), and rating they lost to it is given back. Each step is once per account, kind
 * and game, so a repeated request changes nothing. Clearing a closed account lets it play again; what was returned stays returned.
 */
export async function decide(req: Request, env: Env, id: string) {
  const { decision, note } = await readBody(req, fairplayDecisionInput);
  const a = await env.DB.prepare('SELECT id FROM reward_accounts WHERE id=?').bind(id).first<Row>();
  if (!a) throw new ApiError(404, 'not_found', 'There is no such account.');
  const now = Date.now();
  const c = await recompute(env, id);
  const audit = env.DB.prepare('INSERT INTO audit_events(at,actor,action,target,detail) VALUES(?,?,?,?,?)').bind(now, 'admin', `fairplay.${decision}`, id, JSON.stringify({ score: c.assessment.score, note: note ?? null }));
  if (decision === 'clear') {
    await env.DB.batch([
      env.DB.prepare(`UPDATE fairplay_cases SET status='cleared', cleared_score=score, decided_at=?2, decided_by='admin', note=?3 WHERE account_id=?1`).bind(id, now, note ?? null),
      env.DB.prepare(`UPDATE reward_accounts SET fair_play='ok' WHERE id=?`).bind(id), audit]);
    return json({ account: id, status: 'cleared', returned: { points: 0, ratings: 0 } });
  }
  const games = (await env.DB.prepare(`SELECT g.id, CASE WHEN g.white_account=?1 THEN g.black_account ELSE g.white_account END opp,
      (SELECT COALESCE(SUM(points),0) FROM reward_ledger WHERE account_id=?1 AND ref=g.id AND kind IN ('game_stake','game_payout','game_refund')) net
    FROM play_games g WHERE g.rated=1 AND g.settled=1 AND g.status='finished' AND (g.white_account=?1 OR g.black_account=?1)`).bind(id).all<Row>()).results;
  const lost = (await env.DB.prepare(`SELECT h.account_id opp, h.game_id, h.pool, h.before - h.after d FROM rating_history h JOIN play_games g ON g.id=h.game_id
    WHERE h.account_id<>?1 AND (g.white_account=?1 OR g.black_account=?1) AND h.after < h.before`).bind(id).all<Row>()).results;
  const stmts = [
    env.DB.prepare(`UPDATE reward_accounts SET fair_play='closed' WHERE id=?`).bind(id),
    env.DB.prepare(`INSERT INTO fairplay_cases(account_id,status,score,updated_at,decided_at,decided_by,note) VALUES(?1,'closed',?2,?3,?3,'admin',?4)
      ON CONFLICT(account_id) DO UPDATE SET status='closed', decided_at=?3, decided_by='admin', note=?4`).bind(id, c.assessment.score, now, note ?? null),
    audit,
  ];
  // Points for playing were paid for games the account may not have played fairly: all of them go, with the game milestones.
  // Milestones for contributed analysis results stay: they are not about games.
  const play = (await env.DB.prepare(`SELECT kind, ref, points FROM reward_ledger WHERE account_id=? AND (kind='activity_game' OR (kind='milestone' AND ref LIKE 'games-%'))`).bind(id).all<Row>()).results;
  for (const r of play)
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) VALUES(?,'fair_play_clawback',?,?,?)`).bind(id, -r.points, `${r.kind === 'milestone' ? 'ms' : 'act'}:${r.ref}`, now));
  let points = 0;
  for (const g of games) if (g.net > 0 && g.opp) {
    points += g.net;
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) VALUES(?,'fair_play_clawback',?,?,?)`).bind(id, -g.net, g.id, now));
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO reward_ledger(account_id,kind,points,ref,at) VALUES(?,'fair_play_refund',?,?,?)`).bind(g.opp, g.net, g.id, now));
  }
  for (const l of lost) {
    stmts.push(env.DB.prepare(`UPDATE player_ratings SET rating = rating + ?3 WHERE account_id=?1 AND pool=?4 AND NOT EXISTS (SELECT 1 FROM fairplay_adjustments WHERE account_id=?1 AND game_id=?2)`).bind(l.opp, l.game_id, l.d, l.pool ?? 'chess'));
    stmts.push(env.DB.prepare(`UPDATE reward_accounts SET ${mirrorSql} WHERE id=?1`).bind(l.opp));
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO fairplay_adjustments(account_id,game_id,rating,at) VALUES(?,?,?,?)`).bind(l.opp, l.game_id, l.d, now));
  }
  // Each batch is one transaction; every statement is idempotent, so a failure part-way can be repeated safely.
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  return json({ account: id, status: 'closed', returned: { points, ratings: lost.length }, playPointsTaken: play.reduce((t, r) => t + r.points, 0) });
}

/** The Accuracy report feature: your own analysed games, with accuracy and centipawn loss (not the engine-match numbers). */
export async function accuracy(req: Request, env: Env) {
  const id = await authAccount(req, env);
  const st = await state(env, id);
  if (!st.owned.includes('feature-accuracy')) throw new ApiError(409, 'feature_locked', 'Accuracy reports need the Accuracy report feature from the shop.');
  const rows = (await env.DB.prepare(`SELECT r.game_id, r.analysed, r.cpl_sum, r.accuracy, r.per_move, r.created_at, g.white_account = r.account_id white, g.result, g.variant,
      CASE WHEN g.white_account = r.account_id THEN g.black_name ELSE g.white_name END opponent
    FROM fairplay_reports r JOIN play_games g ON g.id=r.game_id WHERE r.account_id=? ORDER BY r.created_at DESC LIMIT 100`).bind(id).all<Row>()).results;
  const waiting = (await env.DB.prepare(`SELECT COUNT(*) n FROM play_games g WHERE rated=1 AND status='finished' AND (white_account=?1 OR black_account=?1)
    AND NOT EXISTS (SELECT 1 FROM fairplay_reports r WHERE r.game_id=g.id AND r.account_id=?1)`).bind(id).first<Row>())?.n ?? 0;
  return json({ waiting, items: rows.map(r => {
    const pm = parse<PerMove[]>(r.per_move, []);
    return { gameId: r.game_id, variant: r.variant, color: r.white ? 'white' : 'black', opponent: r.opponent ?? null, result: r.result, analysed: r.analysed,
      accuracy: r.accuracy, acpl: r.analysed ? Math.round(r.cpl_sum / r.analysed) : null,
      inaccuracies: pm.filter(m => m[3] >= 50 && m[3] < 100).length, mistakes: pm.filter(m => m[3] >= 100 && m[3] < 300).length, blunders: pm.filter(m => m[3] >= 300).length,
      worst: pm.filter(m => m[3] >= 100).sort((x, y) => y[3] - x[3]).slice(0, 3).map(m => ({ ply: m[0], played: m[1], cpl: m[3] })), at: r.created_at };
  }) });
}

/** A move that fewer than this share of players of the same rating find. */
const RARE = 0.25;
/**
 * One game for a reviewer, move by move: server think time, the page's report, and (when analysed) the engine's choice, how likely
 * a player of that rating was to find it and the centipawns lost. Moves where several signs meet are marked, with the reason.
 */
export async function gameDetail(_req: Request, env: Env, id: string) {
  const g = await env.DB.prepare('SELECT * FROM play_games WHERE id=?').bind(id).first<Row>();
  if (!g) throw new ApiError(404, 'not_found', 'There is no such game.');
  const moves = parse<string[]>(g.moves, []), times = parse<(number | null)[]>(g.times, []), signals = parse<(Record<string, unknown> | null)[]>(g.signals, []);
  const reps = (await env.DB.prepare('SELECT account_id, rating, engine, accuracy, analysed, matches, hard, hard_matches, per_move FROM fairplay_reports WHERE game_id=?').bind(id).all<Row>()).results;
  const { shift } = siteScale(await siteReports(env));
  const per = new Map<number, { m: PerMove; chance: number | null }>();
  for (const r of reps) for (const m of parse<PerMove[]>(r.per_move, [])) per.set(m[0], { m, chance: measuredWith(r.engine) ? chanceOf(m, r.rating + shift) : null });
  const flags = (await env.DB.prepare('SELECT seat, reason, at FROM fairplay_flags WHERE game_id=?').bind(id).all<Row>()).results;
  const startWhite = !g.start_fen || g.start_fen.split(' ')[1] !== 'b';
  const rows = moves.map((uci, ply) => {
    const at = per.get(ply), pm = at?.m, chance = at?.chance ?? null, sig = signals[ply] ?? null, ms = times[ply] ?? null;
    const match = pm ? pm[1] === pm[2] : null, hard = pm ? !!pm[4] : null;
    const why: string[] = [];
    const rare = match && (chance === null ? hard : chance <= RARE);
    if (rare) {
      if (ms !== null && ms < FAIRPLAY.instantMs) why.push('rarely found, played in under 1.5 s');
      if (Number(sig?.blurMs ?? 0) >= AWAY_MS) why.push('rarely found, played after leaving the page');
    }
    if (sig?.untrusted) why.push('move not made by a person’s click or key');
    if (sig?.automation) why.push('browser automation');
    if (Number(sig?.tamper ?? 0) > 0) why.push('modified page');
    if (Number(sig?.foreign ?? 0) > 0) why.push('something drew on the board');
    return { ply, side: (ply % 2 === 0) === startWhite ? 'white' : 'black', uci, ms, best: pm?.[2] ?? null, match, hard, chance, cpl: pm?.[3] ?? null, signal: sig, suspicious: why };
  });
  // The longest run of engine moves per side, among analysed moves.
  const run = { white: 0, black: 0 }, cur = { white: 0, black: 0 };
  for (const r of rows) if (r.match !== null) { const s = r.side as 'white' | 'black'; cur[s] = r.match ? cur[s] + 1 : 0; run[s] = Math.max(run[s], cur[s]); }
  return json({
    id: g.id, variant: g.variant, rated: !!g.rated, result: g.result, reason: g.reason, startFen: g.start_fen,
    white: { name: g.white_name, account: g.white_account, rating: g.white_rating }, black: { name: g.black_name, account: g.black_account, rating: g.black_rating },
    sameNetwork: !!g.white_net && g.white_net === g.black_net, analysed: reps.length > 0, engine: reps[0]?.engine ?? null,
    reports: reps.map(r => ({ account: r.account_id, accuracy: r.accuracy, analysed: r.analysed, matches: r.matches, hard: r.hard, hardMatches: r.hard_matches })),
    longestRun: run, flags, moves: rows,
  });
}
