// Evaluation models for the UCRN student engine (ucrn-mini), shared by the engine (inference) and the trainer.
//
// A model maps a position to a score in centipawn-like units from White's point of view. Two families:
//   - "linear": one weight per (piece, square), plus a bias and a side-to-move term. With only material values set this is a plain
//     material count; trained, it is a piece-square table fitted by logistic regression (the "Texel tuning" idea).
//   - "mlp": the same 768 sparse inputs into a small hidden layer with clipped ReLU, then one output. Its first layer is a sum of
//     the weight rows of the pieces on the board, as in NNUE, so a forward pass costs (pieces x hidden) additions.
// Both are plain JSON so a checkpoint is inspectable, hashable and diffable. Nothing here runs code from a checkpoint.

export const INPUTS = 768; // 2 colours x 6 roles x 64 squares
export const ROLES = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'] as const;
export type RoleName = typeof ROLES[number];
/** Expected score from a centipawn score: the logistic curve with 400 points per factor of ten in odds. */
export const SCALE = 400;
export const expectedScore = (cp: number) => 1 / (1 + Math.pow(10, -cp / SCALE));

export interface LinearModel { format: 'ucrn-eval-1'; kind: 'linear'; bias: number; tempo: number; w: number[] }
export interface MlpModel { format: 'ucrn-eval-1'; kind: 'mlp'; hidden: number; tempo: number; w1: number[]; b1: number[]; w2: number[]; b2: number }
export type EvalModel = LinearModel | MlpModel;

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
  throw new Error('unknown model kind');
}

/** A compiled evaluator: typed arrays, so the engine's inner loop does no property lookups. */
export interface Evaluator { /** White-point-of-view score of the active feature indices; whiteToMove adds the tempo term. */ (features: Int32Array, count: number, whiteToMove: boolean): number }

export function compile(model: EvalModel): Evaluator {
  if (model.kind === 'linear') {
    const w = Float64Array.from(model.w), bias = model.bias, tempo = model.tempo;
    return (f, n, white) => { let s = bias; for (let i = 0; i < n; i++) s += w[f[i]!]!; return s + (white ? tempo : -tempo); };
  }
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
