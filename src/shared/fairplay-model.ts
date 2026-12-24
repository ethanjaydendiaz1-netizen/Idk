// How often a person finds the engine's move, and how much they lose when they do not, by their rating and by how hard the
// position was. Fitted to real games and used by src/shared/fairplay.ts. docs/FAIR_PLAY.md says how, with every figure below.
//
// The numbers hold only for the engine and search sizes they were measured with, so a report made with others is not scored.

export const MEASURED = {
  engine: 'shipped:stockfish-19-lite-single', deep: 'nodes:10000', shallow: 'nodes:1000',
  /** Logistic: chance of playing the engine's first choice. */
  match: [-0.7246, 0.1321, 0.3919, 0.1647, 0.0827, -0.7107, -0.1605, -0.3408, -0.3204],
  /** Log-linear: winning chances lost by a move, as a share of a game (0 to 1). */
  loss: [-3.5738, -0.1901, 0.7521, -0.1607, -0.0018, -0.0088, 0.1978, 0.1831, 0.3027],
  /** Logistic: chance that another strong engine chooses the same move. */
  engineMatch: [0.2786, 1.0834, 0.074, -0.8982, -0.13],
  /** A critical move: few people of the player's rating find it (this chance or less), and it is better than the next best by this many centipawns or more. */
  critical: { chance: 0.4, gap: 25 },
  /**
   * How far honest accounts stray from the model. The variance of a sum over many moves is spread[0] times what independent moves
   * would give, plus spread[1] times the square of that: the second part is people who are simply better or worse than their rating.
   */
  spread: { match: [1.12495, 0.01332], engine: [1.11122, 0.00418], loss: [0.13663, 0.01698], critical: [1.05274, 0] },
  /** Correlation of the engine test with the loss test among honest accounts. */
  correlation: 0.56,
  /** What ordinary accounts look like: the middle 90% of each figure that is shown but not scored (the longest run over 20 games). */
  typical: { timeCv: [0.72, 1.33], timeCorr: [-0.07, 0.31], streak: [3, 10] },
} as const;

/** A report made with the measured engine and limits, going by its description (written by the fairplay command). */
export const measuredWith = (engine: string) => engine.startsWith(`${MEASURED.engine} `) && engine.endsWith(` deep ${MEASURED.deep} shallow ${MEASURED.shallow}`);
export const describeEngine = (spec: string, identity: string, deep: string, shallow: string) => `${spec} ${identity} deep ${deep} shallow ${shallow}`;

/** One move's circumstances: the score for the player, how much better the best move is than the next, whether a short search missed it, and the number of legal moves. */
export interface Difficulty { cp: number; gap: number; hard: boolean; legal: number }

const sigmoid = (x: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, x))));
const dot = (a: readonly number[], b: readonly number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };

/** Winning chances (0 to 1) from a score in centipawns, as Lichess computes them. */
export const winChance = (cp: number) => sigmoid(0.00368208 * cp);

/** What to expect of a player rated `rating` here: their chance of finding the move, the winning chances they lose on average, another engine's chance of the move, and how the first two change per rating point. */
export function expected(rating: number, m: Difficulty) {
  const r = (rating - 1800) / 400, g = Math.log1p(m.gap / 25), h = m.hard ? 1 : 0;
  const x = [1, r, g, g * g, r * g, h, h * g, Math.log(m.legal / 30), Math.abs(m.cp) / 400];
  const match = sigmoid(dot(MEASURED.match, x)), loss = Math.exp(Math.max(-20, Math.min(2, dot(MEASURED.loss, x))));
  const engine = Math.max(0.05, Math.min(0.98, sigmoid(dot(MEASURED.engineMatch, [1, g, g * g, h, h * g]))));
  return { match, loss, engine, perPoint: { match: match * (1 - match) * (MEASURED.match[1] + MEASURED.match[4] * g) / 400, loss: loss * (MEASURED.loss[1] + MEASURED.loss[4] * g) / 400 } };
}
