// Evaluation models for the UCRN student engine (ucrn-mini), shared by the engine (inference) and the trainer.
//
// A model maps a position to a score in centipawn-like units from White's point of view. Four families:
//   - "linear": one weight per (piece, square), plus a bias and a side-to-move term. With only material values set this is a plain
//     material count; trained, it is a piece-square table fitted by logistic regression (the "Texel tuning" idea).
//   - "mlp": the same 768 sparse inputs into a small hidden layer with clipped ReLU, then one output. Its first layer is a sum of
//     the weight rows of the pieces on the board, as in NNUE, so a forward pass costs (pieces x hidden) additions.
//   - "tapered": two tables per (piece, square), for the middlegame and the endgame, blended by the material left. Black's pieces use
//     White's tables with the board turned over, so everything learned about one colour holds for the other.
//   - "nnue": a perspective network. The 768 inputs are read twice, from the mover's side and from the opponent's, through the same
//     first layer; a squared clipped ReLU, an output layer chosen by the number of pieces, and a piece-square term added directly.
// All are plain JSON so a checkpoint is inspectable, hashable and diffable. Nothing here runs code from a checkpoint.

export const INPUTS = 768; // 2 colours x 6 roles x 64 squares
export const ROLES = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'] as const;
export type RoleName = typeof ROLES[number];
/** Expected score from a centipawn score: the logistic curve with 400 points per factor of ten in odds. */
export const SCALE = 400;
export const expectedScore = (cp: number) => 1 / (1 + Math.pow(10, -cp / SCALE));

export interface LinearModel { format: 'ucrn-eval-1'; kind: 'linear'; bias: number; tempo: number; w: number[] }
export interface MlpModel { format: 'ucrn-eval-1'; kind: 'mlp'; hidden: number; tempo: number; w1: number[]; b1: number[]; w2: number[]; b2: number }
/** `mg` and `eg`: one value per (role, square) for White's pieces. */
export interface TaperedModel { format: 'ucrn-eval-1'; kind: 'tapered'; tempo: number; mg: number[]; eg: number[] }
/** `w1` and `b1` are whole numbers in units of 1/NNUE_Q; `w2` has 2 x hidden weights per bucket, the mover's half first; `psqt` is in centipawns. */
export interface NnueModel { format: 'ucrn-eval-1'; kind: 'nnue'; hidden: number; buckets: number; w1: number[]; b1: number[]; w2: number[]; b2: number[]; psqt: number[] }
export type EvalModel = LinearModel | MlpModel | TaperedModel | NnueModel;
export type ModelKind = EvalModel['kind'];
export const MODEL_KINDS: ModelKind[] = ['linear', 'mlp', 'tapered', 'nnue'];

export const HALF = INPUTS / 2;
export const NNUE_Q = 256;
/** The network's output is in units of this many centipawns, so its weights stay near one. */
export const NNUE_OUT = 400;
/** The same piece seen from Black's side: the colours swapped and the board turned over. */
export const mirrorFeature = (f: number) => (f < HALF ? f + HALF : f - HALF) ^ 56;
/** How much of the middlegame is left, from 1 (every piece on the board) to 0 (kings and pawns). */
const PHASE_WEIGHT = [0, 1, 1, 2, 4, 0];
export function gamePhase(f: ArrayLike<number>, from: number, to: number): number {
  let p = 0;
  for (let i = from; i < to; i++) p += PHASE_WEIGHT[(f[i]! >> 6) % 6]!;
  return p >= 24 ? 1 : p / 24;
}
/** The output bucket for a number of pieces on the board (2 to 32). */
export const bucketOf = (pieces: number, buckets: number) => Math.min(buckets - 1, Math.max(0, Math.floor(((pieces - 1) * buckets) / 32)));

export const featureIndex = (white: boolean, role: number, square: number) => ((white ? 0 : 6) + role) * 64 + square;

/** Material only: the conventional starting values. The baseline every trained model must beat in real games. */
export function materialModel(values = [100, 320, 330, 500, 900, 0]): LinearModel {
  const w = new Array<number>(INPUTS).fill(0);
  for (let role = 0; role < 6; role++) for (let sq = 0; sq < 64; sq++) {
    w[featureIndex(true, role, sq)] = values[role]!;
    w[featureIndex(false, role, sq)] = -values[role]!;
  }
  return { format: 'ucrn-eval-1', kind: 'linear', bias: 0, tempo: 0, w };
}

/** A small seeded MLP. Output weights start at zero, so a fresh network scores every position 0 (plus tempo). */
export function freshMlp(hidden: number, seed: number): MlpModel {
  let s = seed >>> 0;
  const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const w1 = Array.from({ length: INPUTS * hidden }, () => (rand() * 2 - 1) * 0.05);
  return { format: 'ucrn-eval-1', kind: 'mlp', hidden, tempo: 0, w1, b1: new Array(hidden).fill(0.1), w2: new Array(hidden).fill(0), b2: 0 };
}

/** The starting point for the symmetric models: material values for White's pieces on every square. */
export const materialTable = (values = [100, 320, 330, 500, 900, 0]) => Array.from({ length: HALF }, (_, i) => values[i >> 6]!);

/** Checks a parsed checkpoint's shape and that every number is finite. A checkpoint is untrusted input. */
export function validateModel(m: unknown): EvalModel {
  const o = m as Record<string, unknown>;
  const finite = (a: unknown, n: number) => Array.isArray(a) && a.length === n && a.every(x => typeof x === 'number' && Number.isFinite(x));
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  if (!o || o.format !== 'ucrn-eval-1') throw new Error('not a ucrn-eval-1 model');
  if (o.kind === 'linear') {
    if (!finite(o.w, INPUTS) || !num(o.bias) || !num(o.tempo)) throw new Error('malformed linear model');
    return o as unknown as LinearModel;
  }
  if (o.kind === 'mlp') {
    const h = o.hidden;
    if (typeof h !== 'number' || !Number.isInteger(h) || h < 1 || h > 512) throw new Error('hidden size must be 1..512');
    if (!finite(o.w1, INPUTS * h) || !finite(o.b1, h) || !finite(o.w2, h) || !num(o.b2) || !num(o.tempo)) throw new Error('malformed mlp model');
    return o as unknown as MlpModel;
  }
  if (o.kind === 'tapered') {
    if (!finite(o.mg, HALF) || !finite(o.eg, HALF) || !num(o.tempo)) throw new Error('malformed tapered model');
    return o as unknown as TaperedModel;
  }
  if (o.kind === 'nnue') {
    const h = o.hidden, b = o.buckets;
    if (typeof h !== 'number' || !Number.isInteger(h) || h < 1 || h > 512) throw new Error('hidden size must be 1..512');
    if (typeof b !== 'number' || !Number.isInteger(b) || b < 1 || b > 8) throw new Error('output buckets must be 1..8');
    // Whole first-layer weights within 16 bits keep every accumulator sum exact, whatever order the pieces are added in.
    const whole = (a: unknown, n: number) => finite(a, n) && (a as number[]).every(x => Number.isInteger(x) && Math.abs(x) <= 32767);
    if (!whole(o.w1, INPUTS * h) || !whole(o.b1, h) || !finite(o.w2, 2 * h * b) || !finite(o.b2, b) || !finite(o.psqt, HALF)) throw new Error('malformed nnue model');
    return o as unknown as NnueModel;
  }
  throw new Error('unknown model kind');
}

/** A compiled evaluator: typed arrays, so the engine's inner loop does no property lookups. */
export interface Evaluator { /** White-point-of-view score of the active feature indices; whiteToMove adds the tempo term. */ (features: Int32Array, count: number, whiteToMove: boolean): number }

export function compile(model: EvalModel): Evaluator {
  if (model.kind === 'linear') {
    const w = Float64Array.from(model.w), bias = model.bias, tempo = model.tempo;
    return (f, n, white) => { let s = bias; for (let i = 0; i < n; i++) s += w[f[i]!]!; return s + (white ? tempo : -tempo); };
  }
  if (model.kind === 'tapered') return compileTapered(model);
  if (model.kind === 'nnue') return compileNnue(model);
  const h = model.hidden, w1 = Float32Array.from(model.w1), b1 = Float32Array.from(model.b1), w2 = Float32Array.from(model.w2), b2 = model.b2, tempo = model.tempo;
  const acc = new Float32Array(h);
  return (f, n, white) => {
    acc.set(b1);
    for (let i = 0; i < n; i++) { const row = f[i]! * h; for (let j = 0; j < h; j++) acc[j]! += w1[row + j]!; }
    let s = b2;
    for (let j = 0; j < h; j++) { const a = acc[j]!; s += w2[j]! * (a < 0 ? 0 : a > 1 ? 1 : a); }
    return s + (white ? tempo : -tempo);
  };
}

function compileTapered(model: TaperedModel): Evaluator {
  // Signed tables over all 768 features, so the inner loop is two lookups a piece.
  const mg = new Float64Array(INPUTS), eg = new Float64Array(INPUTS), tempo = model.tempo;
  for (let f = 0; f < HALF; f++) { mg[f] = model.mg[f]!; eg[f] = model.eg[f]!; mg[mirrorFeature(f)] = -model.mg[f]!; eg[mirrorFeature(f)] = -model.eg[f]!; }
  return (f, n, white) => {
    let m = 0, e = 0;
    for (let i = 0; i < n; i++) { m += mg[f[i]!]!; e += eg[f[i]!]!; }
    const p = gamePhase(f, 0, n);
    return m * p + e * (1 - p) + (white ? tempo : -tempo);
  };
}

function compileNnue(model: NnueModel): Evaluator {
  const h = model.hidden, w1 = Int16Array.from(model.w1), b1 = Int32Array.from(model.b1), w2 = Float64Array.from(model.w2), b2 = Float64Array.from(model.b2), buckets = model.buckets;
  const psqt = new Float64Array(INPUTS);
  for (let f = 0; f < HALF; f++) { psqt[f] = model.psqt[f]!; psqt[mirrorFeature(f)] = -model.psqt[f]!; }
  // First-layer sums from White's side and from Black's, and the position they belong to. The next position asked for usually
  // differs by a few squares, so only those are added and taken away. The sums are whole numbers: the result never depends on
  // which positions came before.
  const white = new Int32Array(h), black = new Int32Array(h), have = new Int16Array(64).fill(-1), want = new Int16Array(64);
  let ready = false;
  const add = (f: number, sign: number) => {
    const a = f * h, b = mirrorFeature(f) * h;
    if (sign > 0) for (let j = 0; j < h; j++) { white[j]! += w1[a + j]!; black[j]! += w1[b + j]!; }
    else for (let j = 0; j < h; j++) { white[j]! -= w1[a + j]!; black[j]! -= w1[b + j]!; }
  };
  const scale = NNUE_OUT / (NNUE_Q * NNUE_Q);
  return (f, n, whiteToMove) => {
    want.fill(-1);
    let direct = 0;
    for (let i = 0; i < n; i++) { want[f[i]! & 63] = f[i]!; direct += psqt[f[i]!]!; }
    let changes = 0;
    if (ready) for (let s = 0; s < 64; s++) if (want[s] !== have[s]) changes++;
    if (!ready || changes > n) { white.set(b1); black.set(b1); have.fill(-1); ready = true; }
    for (let s = 0; s < 64; s++) {
      const w = want[s]!, o = have[s]!;
      if (w === o) continue;
      if (o >= 0) add(o, -1);
      if (w >= 0) add(w, 1);
      have[s] = w;
    }
    const us = whiteToMove ? white : black, them = whiteToMove ? black : white;
    const b = bucketOf(n, buckets), at = b * 2 * h;
    let s = 0;
    for (let j = 0; j < h; j++) {
      const x = us[j]!, y = them[j]!;
      if (x > 0) { const c = x > NNUE_Q ? NNUE_Q : x; s += c * c * w2[at + j]!; }
      if (y > 0) { const c = y > NNUE_Q ? NNUE_Q : y; s += c * c * w2[at + h + j]!; }
    }
    const mover = s * scale + b2[b]! * NNUE_OUT;
    return direct + (whiteToMove ? mover : -mover);
  };
}
