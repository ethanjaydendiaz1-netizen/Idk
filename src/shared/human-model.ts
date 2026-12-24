// How much each feature in human.ts counts when a person chooses a move: at a rating of 1600, and how that changes for every 400 points.
// Fitted to 21,749 moves by 21,345 players in rated blitz and rapid games on Lichess (June 2025, CC0); docs/HUMAN_MODEL.md has the method and the checks.
/** How many moves it was fitted to. */
export const HUMAN_MOVES = 21749;
export const HUMAN = {
  /** The ratings it was measured at; anything beyond counts as the nearest of these. */
  lowest: 600, highest: 2500, centre: 1600, scale: 400,
  base: [5.0906, -4.9434, 2.7509, -3.9937, -0.291, -0.2562, 0.871, 0.2923, 0.4062, 0.9229, 1.7058, 1.4993, -0.2626, -0.3684, -0.6388, -0.694, -0.9339, 0.5066, -0.3017, 0.2407, -1.4256, 0.7182, 0.3987, 0.9766, 0.2845, -0.1103, -0.6352, 0.3467, -0.175, 0.024, 1.5595, -0.0769, 0.0267, -3.5129, 0.8153],
  byRating: [0.4226, -1.1289, 0.5788, -1.0134, -0.0988, -0.1085, -0.0432, 0.0033, 0.0152, -0.104, 0.0366, -0.2556, -0.0055, 0.0321, -0.0064, 0.0023, 0.0695, 0.0013, -0.0067, -0.0037, -0.0456, -0.0809, -0.0626, -0.1924, -0.1608, 0.0247, 0.0688, 0.0003, -0.0143, -0.0028, 0.0655, -0.0444, -0.0031, -0.0991, -0.0973],
} as const;
