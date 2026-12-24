// Ratings for online games between reward keys: Glicko-2 (Mark Glickman, http://www.glicko.net/glicko/glicko2.pdf), and stakes
// weighted by it.
//
// Every rating carries a deviation: how unsure it still is. A new player starts at 1500 with a deviation of 350, so their first
// games move them a long way; as games come in the deviation falls and the rating settles; and it grows again, slowly, while
// they are away. An opponent whose own rating is unsure moves yours less. A rating is marked "?" while its deviation is above
// ESTABLISHED. Ratings are updated after each game, with the time since the player's last one counted as a fraction of a rating
// period.
//
// Ordinary chess has one rating at every speed, and each variant its own (POOLS). One rating for all speeds is a measured choice:
// on 121,332 rated Lichess games (January 2013), it predicted results better than one rating for each speed, and both better than
// Elo (docs/RATINGS.md; `ucrn-train rating-check` repeats it). A first game in a new pool starts from the player's most-played
// pool, held loosely.
//
// Stakes follow the expected score. The pot is twice the stake chosen; each player puts in their expected share of it. The
// favourite risks more and the underdog less, and the winner takes the pot, so the favourite wins less and loses more, and the
// underdog the reverse. A draw splits the pot. Each player's gain is pot × (score − expected score): over many games against the
// same opponent at the level the ratings predict, neither side gains or loses points.
import type { VariantId } from './variants.ts';

export interface Rated { rating: number; deviation: number; volatility: number; /** When their last rated game ended, or null. */ at: number | null }
export const START_RATING = 1500, START_DEVIATION = 350, START_VOLATILITY = 0.06;
export const RATING_FLOOR = 100;
/** The deviation never falls below this, so a rating can always follow a player who improves. */
export const MIN_DEVIATION = 45;
/** A rating is provisional ("?") while its deviation is above this. */
export const ESTABLISHED = 110;
/** Rating periods in a day: at the usual volatility, a deviation of 60 grows to 110 in about a year away. */
export const PERIODS_PER_DAY = 0.2144;
/** How far a first rating in a pool is trusted when it is taken from another pool. */
export const SEED_DEVIATION = 200;
const TAU = 0.5, SCALE = 173.7178, DAY = 86_400_000;

export const NEW_PLAYER: Rated = { rating: START_RATING, deviation: START_DEVIATION, volatility: START_VOLATILITY, at: null };
export const isProvisional = (r: Pick<Rated, 'deviation'>) => r.deviation > ESTABLISHED;

/** The rating as it stands now: the deviation has grown with the time since the last game. */
export function aged(r: Rated, now: number): Rated {
  if (r.at === null || now <= r.at) return r;
  const phi = r.deviation / SCALE, t = ((now - r.at) / DAY) * PERIODS_PER_DAY;
  return { ...r, deviation: Math.min(START_DEVIATION, Math.sqrt(phi * phi + t * r.volatility * r.volatility) * SCALE) };
}

const g = (phi: number) => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
/** The score `a` is expected to make against `b`, 0 to 1. The less sure the two ratings are, the nearer to a half. */
export const expectedScore = (a: Pick<Rated, 'rating' | 'deviation'>, b: Pick<Rated, 'rating' | 'deviation'>) =>
  1 / (1 + Math.exp((-g(Math.hypot(a.deviation, b.deviation) / SCALE) * (a.rating - b.rating)) / SCALE));

/** `a` after games finished at `now`, each against an opponent as they stood before it: score 1, 0.5 or 0. */
export function afterGames(a: Rated, games: readonly { against: Rated; score: number }[], now: number): Rated {
  const A = aged(a, now), phi = A.deviation / SCALE;
  let info = 0, surprise = 0;
  for (const { against, score } of games) {
    const B = aged(against, now), gj = g(B.deviation / SCALE), E = 1 / (1 + Math.exp((-gj * (A.rating - B.rating)) / SCALE));
    info += gj * gj * E * (1 - E); surprise += gj * (score - E);
  }
  if (!games.length) return A;
  const v = 1 / info, delta = v * surprise;
  // The new volatility, by the Illinois method of the Glicko-2 paper (step 5).
  const s2 = A.volatility ** 2, ln = Math.log(s2);
  const f = (x: number) => { const ex = Math.exp(x), d = phi * phi + v + ex; return (ex * (delta * delta - d)) / (2 * d * d) - (x - ln) / (TAU * TAU); };
  let lo = ln, hi = delta * delta > phi * phi + v ? Math.log(delta * delta - phi * phi - v) : ln - TAU;
  if (hi < ln) while (f(hi) < 0) hi -= TAU;
  let flo = f(lo), fhi = f(hi);
  for (let i = 0; Math.abs(hi - lo) > 1e-6 && i < 60; i++) {
    const c = lo + ((lo - hi) * flo) / (fhi - flo), fc = f(c);
    if (fc * fhi <= 0) { lo = hi; flo = fhi; } else flo /= 2;
    hi = c; fhi = fc;
  }
  const next = 1 / Math.sqrt(1 / (phi * phi) + 1 / v);
  return {
    rating: Math.max(RATING_FLOOR, A.rating + SCALE * next * next * surprise),
    deviation: Math.min(START_DEVIATION, Math.max(MIN_DEVIATION, next * SCALE)),
    volatility: Math.min(0.1, Math.exp(lo / 2)), at: now,
  };
}

export const afterGame = (a: Rated, b: Rated, score: number, now: number) => afterGames(a, [{ against: b, score }], now);

/** A first rating in a new pool: the player's rating elsewhere, held loosely, once that one has settled. */
export const seeded = (main: Rated | null): Rated =>
  main && !isProvisional(main) ? { rating: main.rating, deviation: Math.max(SEED_DEVIATION, main.deviation), volatility: START_VOLATILITY, at: null } : NEW_PLAYER;

// ------------------------------------------------------------------ pools

export const POOLS = ['chess', 'chess960', 'kingofthehill', 'threecheck', 'atomic', 'antichess', 'horde', 'racingkings', 'crazyhouse', 'fog'] as const;
export type Pool = typeof POOLS[number];
export const POOL_NAMES: Record<Pool, string> = { chess: 'Chess', chess960: 'Chess960', kingofthehill: 'King of the Hill', threecheck: 'Three-check', atomic: 'Atomic',
  antichess: 'Antichess', horde: 'Horde', racingkings: 'Racing Kings', crazyhouse: 'Crazyhouse', fog: 'Fog of War' };
/** The pool a game is rated in. */
export const poolOf = (variant: VariantId): Pool => (variant === 'standard' ? 'chess' : variant);

// ------------------------------------------------------------------ stakes

/** Points each side puts into a pot of 2 × stake, by White's expected score: whole numbers, at least 1 each, adding up to the pot. */
export function stakesFor(stake: number, whiteExpected: number): { white: number; black: number } {
  if (stake <= 0) return { white: 0, black: 0 };
  const pot = 2 * stake;
  const w = Math.min(pot - 1, Math.max(1, Math.round(pot * whiteExpected)));
  return { white: w, black: pot - w };
}

/** What each side gets back from the pot: all of it to a winner, half each for a draw (White takes the odd point). */
export function payout(pot: number, result: '1-0' | '0-1' | '1/2-1/2'): { white: number; black: number } {
  if (result === '1-0') return { white: pot, black: 0 };
  if (result === '0-1') return { white: 0, black: pot };
  return { white: Math.ceil(pot / 2), black: Math.floor(pot / 2) };
}

/** One pool of a player's ratings, as the site stores and sends it. */
export interface PoolRating extends Rated { pool: Pool; games: number; /** The best rating held while established. */ peak: number | null }
/** The pool a player has played most; the one shown when a single rating is asked for. */
export const mainPool = (all: readonly PoolRating[]): PoolRating | null => [...all].sort((a, b) => b.games - a.games || (b.at ?? 0) - (a.at ?? 0))[0] ?? null;
/** A player's rating in a pool, or what they would start from there. */
export const ratingIn = (all: readonly PoolRating[], pool: Pool): Rated & { games: number } => {
  const have = all.find(r => r.pool === pool);
  return have ?? { ...seeded(mainPool(all)), games: 0 };
};

/** What a game against `them` would do to `me`: the rating change for a win, a draw and a loss. */
export function forecast(me: Rated, them: Rated, now: number) {
  const change = (score: number) => afterGame(me, them, score, now).rating - me.rating;
  return { expected: expectedScore(aged(me, now), aged(them, now)), win: change(1), draw: change(0.5), loss: change(0) };
}

/** The largest rating gap a lobby search accepts. */
export const MAX_MATCH_WINDOW = 600;
