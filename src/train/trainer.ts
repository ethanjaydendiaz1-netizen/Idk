// CPU training of ucrn-mini evaluation models (src/mini/model.ts) from a UCRN training dataset (data.ts).
//
// Loss: mean squared error between the model's expected score, sigmoid(score / 400 * ln 10), and the target
//   t = lambda * teacher expected score + (1 - lambda) * game result      (both from White's side)
// This is the "Texel tuning" objective for linear models and the usual NNUE distillation objective for networks.
// Optimiser: Adam with mini-batches, seeded shuffling. Early stopping on the validation split; the test split is only reported.
// Lower loss is not a stronger engine: a model is promoted only by winning games (gate.ts).
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { Role } from 'chessops/types';
import { featureIndex, freshMlp, INPUTS, materialModel, SCALE, type EvalModel, type LinearModel, type MlpModel } from '../mini/model.ts';
import type { LabelledSample } from './data.ts';
import { deriveSeed, rng, shuffle } from './rng.ts';

const ROLE: Record<Role, number> = { pawn: 0, knight: 1, bishop: 2, rook: 3, queen: 4, king: 5 };
const K = Math.LN10 / SCALE;

export interface Encoded { feats: Int32Array; offsets: Int32Array; white: Uint8Array; target: Float64Array; teacher: Float64Array; result: Float64Array; n: number }

export function encode(samples: LabelledSample[], lambda: number): Encoded {
  const n = samples.length;
  const offsets = new Int32Array(n + 1), white = new Uint8Array(n), target = new Float64Array(n), teacher = new Float64Array(n), result = new Float64Array(n);
  const feats: number[] = [];
  samples.forEach((s, i) => {
    const pos = Chess.fromSetup(parseFen(s.fen).unwrap()).unwrap();
    offsets[i] = feats.length;
    for (const sq of pos.board.occupied) { const p = pos.board.get(sq)!; feats.push(featureIndex(p.color === 'white', ROLE[p.role], sq)); }
    white[i] = pos.turn === 'white' ? 1 : 0;
    teacher[i] = s.target; result[i] = s.result;
    target[i] = lambda * s.target + (1 - lambda) * s.result;
  });
  offsets[n] = feats.length;
  return { feats: Int32Array.from(feats), offsets, white, target, teacher, result, n };
}

export interface TrainConfig {
  model: 'linear' | 'mlp'; hidden: number; lambda: number;
  epochs: number; batch: number; lrCp: number; lrAct: number; patience: number; seed: number;
  /** Start a linear model from material values instead of zero (a sensible prior; recorded). */
  warmStart: boolean;
  /** Decoupled weight decay per optimiser step (AdamW style) on weights, not biases; 0 = none. */
  l2: number;
  /**
   * Decoupled decay toward the starting model (the champion, or material values) per optimiser step, on weights; 0 = none.
   * Keeps a candidate near a model that already plays well, so it moves only where the data is clear.
   */
  anchor?: number;
  /** Which validation loss picks the best epoch and stops early: the blended target (default) or the game results alone. */
  select?: 'blended' | 'result';
}
export const DEFAULT_TRAIN: TrainConfig = { model: 'linear', hidden: 32, lambda: 0.75, epochs: 30, batch: 512, lrCp: 2, lrAct: 0.002, patience: 4, seed: 1, warmStart: true, l2: 0 };

/** Parameters as flat arrays with a learning-rate group each, so one Adam loop serves both model kinds. */
interface Params { groups: { data: Float64Array; lr: number; decay: boolean }[] }

function paramsOf(m: EvalModel, cfg: TrainConfig): Params {
  if (m.kind === 'linear') return { groups: [{ data: Float64Array.from(m.w), lr: cfg.lrCp, decay: true }, { data: Float64Array.from([m.bias, m.tempo]), lr: cfg.lrCp, decay: false }] };
  return { groups: [
    { data: Float64Array.from(m.w1), lr: cfg.lrAct, decay: true }, { data: Float64Array.from(m.b1), lr: cfg.lrAct, decay: false },
    { data: Float64Array.from(m.w2), lr: cfg.lrCp, decay: true }, { data: Float64Array.from([m.b2, m.tempo]), lr: cfg.lrCp, decay: false },
  ] };
}
function modelOf(kind: 'linear' | 'mlp', hidden: number, p: Params): EvalModel {
  const r = (a: Float64Array) => Array.from(a, x => Math.round(x * 1e5) / 1e5);
  if (kind === 'linear') return { format: 'ucrn-eval-1', kind: 'linear', w: r(p.groups[0]!.data), bias: r(p.groups[1]!.data)[0]!, tempo: r(p.groups[1]!.data)[1]! } satisfies LinearModel;
  return { format: 'ucrn-eval-1', kind: 'mlp', hidden, w1: r(p.groups[0]!.data), b1: r(p.groups[1]!.data), w2: r(p.groups[2]!.data), b2: r(p.groups[3]!.data)[0]!, tempo: r(p.groups[3]!.data)[1]! } satisfies MlpModel;
}

/** Forward pass for sample i; for the MLP also fills `acc` (pre-activation). Returns the White-side score. */
function forward(kind: 'linear' | 'mlp', hidden: number, p: Params, d: Encoded, i: number, acc: Float64Array): number {
  const sign = d.white[i] ? 1 : -1;
  if (kind === 'linear') {
    const w = p.groups[0]!.data, bt = p.groups[1]!.data;
    let s = bt[0]! + sign * bt[1]!;
    for (let k = d.offsets[i]!; k < d.offsets[i + 1]!; k++) s += w[d.feats[k]!]!;
    return s;
  }
  const w1 = p.groups[0]!.data, b1 = p.groups[1]!.data, w2 = p.groups[2]!.data, bt = p.groups[3]!.data;
  acc.set(b1);
  for (let k = d.offsets[i]!; k < d.offsets[i + 1]!; k++) { const row = d.feats[k]! * hidden; for (let j = 0; j < hidden; j++) acc[j]! += w1[row + j]!; }
  let s = bt[0]! + sign * bt[1]!;
  for (let j = 0; j < hidden; j++) { const a = acc[j]!; s += w2[j]! * (a < 0 ? 0 : a > 1 ? 1 : a); }
  return s;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export interface LossReport { blended: number; teacher: number; result: number; n: number }
/** Mean squared errors of the model's expected score against the blended target, the teacher alone, and the game result alone. */
export function evaluateLoss(model: EvalModel, d: Encoded): LossReport {
  const p = paramsOf(model, DEFAULT_TRAIN);
  const hidden = model.kind === 'mlp' ? model.hidden : 0;
  const acc = new Float64Array(hidden);
  let b = 0, t = 0, r = 0;
  for (let i = 0; i < d.n; i++) {
    const e = sigmoid(K * forward(model.kind, hidden, p, d, i, acc));
    b += (e - d.target[i]!) ** 2; t += (e - d.teacher[i]!) ** 2; r += (e - d.result[i]!) ** 2;
  }
  const n = Math.max(1, d.n);
  return { blended: b / n, teacher: t / n, result: r / n, n: d.n };
}

export interface TrainResult { model: EvalModel; epochs: { epoch: number; train: number; val: number; ms: number }[]; bestEpoch: number; stoppedEarly: boolean }

export function train(trainSet: Encoded, valSet: Encoded, cfg: TrainConfig, initial?: EvalModel, log?: (s: string) => void): TrainResult {
  const hidden = cfg.model === 'mlp' ? cfg.hidden : 0;
  const start: EvalModel = initial ?? (cfg.model === 'linear' ? (cfg.warmStart ? materialModel() : { ...materialModel(), w: new Array(INPUTS).fill(0) }) : freshMlp(cfg.hidden, deriveSeed(cfg.seed, 'init')));
  if (start.kind !== cfg.model) throw new Error(`initial model is ${start.kind}, config asks for ${cfg.model}`);
  const p = paramsOf(start, cfg);
  // The anchor pulls toward a meaningful start (a given model, or material values); never toward a random initialisation.
  const anchored = !!initial || (cfg.model === 'linear' && cfg.warmStart);
  const origin = p.groups.map(g => Float64Array.from(g.data)), anchor = anchored ? cfg.anchor ?? 0 : 0, select = cfg.select ?? 'blended';
  const m = p.groups.map(g => new Float64Array(g.data.length)), v = p.groups.map(g => new Float64Array(g.data.length)), grad = p.groups.map(g => new Float64Array(g.data.length));
  const b1 = 0.9, b2 = 0.999, eps = 1e-8;
  let step = 0;
  const acc = new Float64Array(hidden), dh = new Float64Array(hidden);
  const order = Array.from({ length: trainSet.n }, (_, i) => i);
  const epochs: TrainResult['epochs'] = [];
  let best = { val: Infinity, epoch: 0, snapshot: p.groups.map(g => Float64Array.from(g.data)) };
  let stoppedEarly = false;
  for (let epoch = 1; epoch <= cfg.epochs; epoch++) {
    const t0 = Date.now();
    shuffle(order, rng(deriveSeed(cfg.seed, 'epoch', epoch)));
    let total = 0;
    for (let s0 = 0; s0 < order.length; s0 += cfg.batch) {
      const end = Math.min(order.length, s0 + cfg.batch);
      for (const g of grad) g.fill(0);
      for (let q = s0; q < end; q++) {
        const i = order[q]!;
        const score = forward(cfg.model, hidden, p, trainSet, i, acc);
        const e = sigmoid(K * score);
        const err = e - trainSet.target[i]!;
        total += err * err;
        const dScore = 2 * err * e * (1 - e) * K; // d loss / d score
        const sign = trainSet.white[i] ? 1 : -1;
        if (cfg.model === 'linear') {
          const gw = grad[0]!;
          for (let k = trainSet.offsets[i]!; k < trainSet.offsets[i + 1]!; k++) gw[trainSet.feats[k]!]! += dScore;
          grad[1]![0]! += dScore; grad[1]![1]! += dScore * sign;
        } else {
          const w2 = p.groups[2]!.data;
          for (let j = 0; j < hidden; j++) {
            const a = acc[j]!;
            const h = a < 0 ? 0 : a > 1 ? 1 : a;
            grad[2]![j]! += dScore * h;
            dh[j] = a > 0 && a < 1 ? dScore * w2[j]! : 0;
            grad[1]![j]! += dh[j]!;
          }
          const gw1 = grad[0]!;
          for (let k = trainSet.offsets[i]!; k < trainSet.offsets[i + 1]!; k++) { const row = trainSet.feats[k]! * hidden; for (let j = 0; j < hidden; j++) gw1[row + j]! += dh[j]!; }
          grad[3]![0]! += dScore; grad[3]![1]! += dScore * sign;
        }
      }
      const scale = 1 / (end - s0);
      step++;
      const c1 = 1 - Math.pow(b1, step), c2 = 1 - Math.pow(b2, step);
      p.groups.forEach((g, gi) => {
        const gr = grad[gi]!, mm = m[gi]!, vv = v[gi]!, data = g.data;
        for (let k = 0; k < data.length; k++) {
          // Decoupled weight decay (AdamW): shrink the weight itself, outside Adam's normalisation.
          // Adding l2*w to the gradient instead lets the decay term, in centipawn units, swamp the
          // data gradient after normalisation and drive every weight to zero (measured: loss 0.18).
          if (g.decay && cfg.l2) data[k]! *= 1 - cfg.l2;
          if (g.decay && anchor) data[k]! -= anchor * (data[k]! - origin[gi]![k]!);
          const gk = gr[k]! * scale;
          if (gk === 0 && mm[k] === 0) continue; // untouched sparse rows stay put
          mm[k] = b1 * mm[k]! + (1 - b1) * gk;
          vv[k] = b2 * vv[k]! + (1 - b2) * gk * gk;
          data[k]! -= g.lr * (mm[k]! / c1) / (Math.sqrt(vv[k]! / c2) + eps);
        }
      });
    }
    const val = evaluateLoss(modelOf(cfg.model, hidden, p), valSet)[select];
    epochs.push({ epoch, train: total / Math.max(1, order.length), val, ms: Date.now() - t0 });
    log?.(`epoch ${epoch}: train ${(total / Math.max(1, order.length)).toFixed(6)} val ${select} ${val.toFixed(6)} (${Date.now() - t0} ms)`);
    if (val < best.val - 1e-7) best = { val, epoch, snapshot: p.groups.map(g => Float64Array.from(g.data)) };
    else if (epoch - best.epoch >= cfg.patience) { stoppedEarly = true; break; }
  }
  best.snapshot.forEach((s, i) => p.groups[i]!.data.set(s));
  return { model: modelOf(cfg.model, hidden, p), epochs, bestEpoch: best.epoch, stoppedEarly };
}
