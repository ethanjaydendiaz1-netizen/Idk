// Ratings of reward accounts: one row in player_ratings for each pool played (src/shared/rating.ts has the arithmetic).
import { afterGame, aged, isProvisional, mainPool, poolOf, ratingIn, START_RATING, type Pool, type PoolRating, type Rated } from '../shared/rating.ts';
import type { VariantId } from '../shared/variants.ts';
import type { Env } from './http.ts';

type Row = Record<string, any>;
const toPool = (r: Row): PoolRating => ({ pool: r.pool, rating: r.rating, deviation: r.deviation, volatility: r.volatility, at: r.last_at, games: r.games, peak: r.peak });

export async function poolsOf(env: Env, accountId: string): Promise<PoolRating[]> {
  return (await env.DB.prepare('SELECT * FROM player_ratings WHERE account_id=?').bind(accountId).all<Row>()).results.map(toPool);
}

/** A player's ratings as the site sends them: the most-played pool's as `value`, and every pool with its deviation as of now. */
export function ratingView(pools: PoolRating[], games: number, peak: number, now = Date.now()) {
  const main = mainPool(pools), cur = main && aged(main, now);
  return {
    value: Math.round(cur?.rating ?? START_RATING), games, peak: Math.round(peak), provisional: !cur || isProvisional(cur), deviation: Math.round(cur?.deviation ?? 350), pool: main?.pool ?? 'chess' as Pool,
    pools: [...pools].sort((a, b) => b.games - a.games).map(p => { const r = aged(p, now); return { ...p, rating: Math.round(r.rating * 10) / 10, deviation: Math.round(r.deviation * 10) / 10, provisional: isProvisional(r) }; }),
  };
}

export interface RatingChange { account: string; pool: Pool; before: Rated & { games: number }; after: Rated; opponent: number; score: number }
/** Both players' ratings after a finished game, from how they stand now. */
export async function changesFor(env: Env, g: { variant: VariantId; white: string; black: string; result: string }, now: number): Promise<[RatingChange, RatingChange]> {
  const pool = poolOf(g.variant), w = ratingIn(await poolsOf(env, g.white), pool), b = ratingIn(await poolsOf(env, g.black), pool);
  const score = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
  return [{ account: g.white, pool, before: w, after: afterGame(w, b, score, now), opponent: b.rating, score },
    { account: g.black, pool, before: b, after: afterGame(b, w, 1 - score, now), opponent: w.rating, score: 1 - score }];
}

/** The account's single rating, its best and its count, from its pools: kept on reward_accounts for lists and unlocks. */
export const mirrorSql = `rating=COALESCE((SELECT rating FROM player_ratings WHERE account_id=?1 ORDER BY games DESC, last_at DESC LIMIT 1), rating)`;
