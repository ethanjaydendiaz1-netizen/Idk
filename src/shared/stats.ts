// Match statistics from engine A's point of view. Pairs of games (one opening, both colours) are the unit.
export interface GameRow { pairNo: number; whiteSlot: 0 | 1; result: '1-0' | '0-1' | '1/2-1/2'; movesHash: string; opening: string }
export interface Tally { games: number; wins: number; draws: number; losses: number; score: number | null }
export const MIN_PAIRS_INTERVAL = 10;
export const MIN_PAIRS_ELO = 20;

/** Points for engine A. */
export const points = (g: GameRow) => g.result === '1/2-1/2' ? 0.5 : (g.result === '1-0') === (g.whiteSlot === 0) ? 1 : 0;

function tally(games: GameRow[]): Tally {
  const wins = games.filter(g => points(g) === 1).length, draws = games.filter(g => points(g) === 0.5).length;
  return { games: games.length, wins, draws, losses: games.length - wins - draws, score: games.length ? (wins + draws / 2) / games.length : null };
}

export const eloFromScore = (s: number) => (s > 0 && s < 1 ? -400 * Math.log10(1 / s - 1) : null);

/** Pairs with both colours played, each as [engine A as White, engine A as Black]. */
function completePairs(played: GameRow[]) {
  const pairs = new Map<number, GameRow[]>();
  for (const g of played) pairs.set(g.pairNo, [...(pairs.get(g.pairNo) ?? []), g]);
  return [...pairs.values()].filter(p => p.length === 2 && p[0]!.whiteSlot !== p[1]!.whiteSlot).map(p => [...p].sort((a, b) => a.whiteSlot - b.whiteSlot));
}

/** The points engine A scored in each different complete pair, 0 to 2. A pair that repeats move for move counts once. */
export const pairTotals = (played: GameRow[]): number[] =>
  [...new Map(completePairs(played).map(p => [p.map(g => g.movesHash).join(':'), points(p[0]!) + points(p[1]!)])).values()];

export function matchStats(played: GameRow[]) {
  // The same moves with the same engine as White is the same game played again, so it counts once.
  const unique = [...new Map(played.map(g => [`${g.whiteSlot}:${g.movesHash}`, g])).values()];
  const complete = completePairs(played);
  const distinct = pairTotals(played).map(total => total / 2);

  const n = distinct.length;
  const mean = n ? distinct.reduce((a, b) => a + b, 0) / n : null;
  let interval: [number, number] | null = null;
  let intervalNote = '';
  if (n < MIN_PAIRS_INTERVAL) intervalNote = `Needs at least ${MIN_PAIRS_INTERVAL} different complete pairs; there are ${n}.`;
  else {
    const variance = distinct.reduce((a, x) => a + (x - mean!) ** 2, 0) / (n - 1);
    if (variance === 0) intervalNote = 'Every pair scored the same, so the spread cannot be estimated.';
    else {
      const half = 1.96 * Math.sqrt(variance / n);
      interval = [Math.max(0, mean! - half), Math.min(1, mean! + half)];
    }
  }
  const eloValue = n >= MIN_PAIRS_ELO && mean !== null ? eloFromScore(mean) : null;
  const elo = eloValue === null || !interval ? null : { value: eloValue, low: eloFromScore(interval[0]), high: eloFromScore(interval[1]) };
  const eloNote = elo ? '' : n < MIN_PAIRS_ELO ? `No Elo figure below ${MIN_PAIRS_ELO} different complete pairs.` : 'No Elo figure: the score is 0% or 100%, or its spread cannot be estimated.';

  const openings = [...new Set(unique.map(g => g.opening))].sort();
  return {
    played: played.length, duplicates: played.length - unique.length,
    all: tally(unique),
    asWhite: tally(unique.filter(g => g.whiteSlot === 0)), asBlack: tally(unique.filter(g => g.whiteSlot === 1)),
    openings: openings.map(name => ({ name, ...tally(unique.filter(g => g.opening === name)) })),
    pairs: { complete: complete.length, distinct: n, score: mean, interval, intervalNote },
    elo, eloNote,
  };
}
export type MatchStats = ReturnType<typeof matchStats>;
