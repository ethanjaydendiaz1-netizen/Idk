// The evaluation model the UCRN Student uses in the browser: which one it is, what it was trained on and how it was tested.
// The model itself is engines/student/model.json; its README has the full record. The command-line engine (`mini`) still
// starts from plain material values unless it is given a model, so experiments that name it mean what they always did.
export const STUDENT_MODEL = {
  id: 'm-525d1ef923fd',
  sha256: '525d1ef923fd584704f33f80254a52bf6cd250121b6a2be319b99359c039e959',
  shape: '768 inputs for each side, 64 hidden units shared by both, 4 output buckets',
  weights: 50_116,
  positions: 2_261_711,
} as const;

/** One pairing of the model against another evaluation in the same search: games in pairs, each opening played from both sides. */
export interface StudentResult { against: string; limit: string; games: number; score: number; elo: number; low: number; high: number }
export const STUDENT_RESULTS: StudentResult[] = [
  { against: 'Counting material', limit: '5,000 nodes a move', games: 240, score: 0.662, elo: 117, low: 78, high: 159 },
  { against: 'Piece-square tables', limit: '5,000 nodes a move', games: 240, score: 0.537, elo: 26, low: -9, high: 62 },
  { against: 'The same network, before it saw positions from its own search', limit: '5,000 nodes a move', games: 240, score: 0.556, elo: 39, low: 4, high: 75 },
  { against: 'Counting material', limit: '0.1 seconds a move', games: 120, score: 0.604, elo: 73, low: 25, high: 125 },
  { against: 'Piece-square tables', limit: '0.1 seconds a move', games: 120, score: 0.471, elo: -20, low: -73, high: 32 },
];
