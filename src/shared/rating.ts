// Ratings for online games between reward keys: the Elo system, as FIDE uses it, and stakes weighted by it.
//
// Elo: a player's expected score against an opponent is E = 1 / (1 + 10^((Ropp - R) / 400)). After a game the rating moves by
// K × (score − E): beating a stronger player gains a lot, beating a weaker one little, losing to a weaker one costs a lot.
// K is 40 for a player's first 20 rated games (the rating is still finding its level, shown as provisional) and 20 after.
//
// Stakes follow the same rule. The pot is twice the stake chosen; each player puts in their expected share of it. The favourite
// risks more and the underdog less, and the winner takes the pot, so the favourite wins less and loses more, and the underdog
// the reverse. A draw splits the pot. Each player's gain is pot × (score − E): over many games against the same opponent at the
// level the ratings predict, neither side gains or loses points.
export const START_RATING = 1500;
export const PROVISIONAL_GAMES = 20;
export const RATING_FLOOR = 100;

export const expected = (rating: number, opponent: number) => 1 / (1 + Math.pow(10, (opponent - rating) / 400));
export const kFactor = (games: number) => (games < PROVISIONAL_GAMES ? 40 : 20);

/** Rating change for a score of 1, 0.5 or 0, never taking a rating below the floor. */
export function ratingDelta(rating: number, opponent: number, games: number, score: number): number {
  const d = kFactor(games) * (score - expected(rating, opponent));
  return Math.max(RATING_FLOOR - rating, d);
}

/** Points each side puts into a pot of 2 × stake: whole numbers, at least 1 each, adding up to the pot. */
export function stakesFor(stake: number, white: number, black: number): { white: number; black: number } {
  if (stake <= 0) return { white: 0, black: 0 };
  const pot = 2 * stake;
  const w = Math.min(pot - 1, Math.max(1, Math.round(pot * expected(white, black))));
  return { white: w, black: pot - w };
}

/** What each side gets back from the pot: all of it to a winner, half each for a draw (White takes the odd point). */
export function payout(pot: number, result: '1-0' | '0-1' | '1/2-1/2'): { white: number; black: number } {
  if (result === '1-0') return { white: pot, black: 0 };
  if (result === '0-1') return { white: 0, black: pot };
  return { white: Math.ceil(pot / 2), black: Math.floor(pot / 2) };
}

/** A fair opponent: the gap a lobby search starts with, and widens by, until something is found. */
export const MATCH_WINDOW = 150;
export const MAX_MATCH_WINDOW = 600;
