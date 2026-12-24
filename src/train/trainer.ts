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
import { featureIndex, SCALE, type EvalModel, type ModelKind } from '../mini/model.ts';
import type { LabelledSample } from './data.ts';
import { freshModel, netOf } from './nets.ts';
import { deriveSeed, rng, shuffle } from './rng.ts';

const ROLE: Record<Role, number> = { pawn: 0, knight: 1, bishop: 2, rook: 3, queen: 4, king: 5 };
const K = Math.LN10 / SCALE;

/** `result` is NaN for a position whose game result is not known; its target is then the teacher's score alone. */
export interface Encoded { feats: Uint16Array; offsets: Int32Array; white: Uint8Array; target: Float64Array; teacher: Float64Array; result: Float64Array; n: number }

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
  return { feats: Uint16Array.from(feats), offsets, white, target, teacher, result, n };
}

export interface TrainConfig {
  model: ModelKind; hidden: number; lambda: number;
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
  /** Output layers of an "nnue" model, chosen by the number of pieces on the board (default 4). */
  buckets?: number;
  /** The learning rates fall along a half cosine to this share of their start by the last epoch; 1 (default) keeps them constant. */
  lrEnd?: number;
}
export const DEFAULT_TRAIN: TrainConfig = { model: 'linear', hidden: 32, lambda: 0.75, epochs: 30, batch: 512, lrCp: 2, lrAct: 0.002, patience: 4, seed: 1, warmStart: true, l2: 0 };

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export interface LossReport { blended: number; teacher: number; result: number; n: number }
/**
 * Mean squared errors of the model's expected score against the blended target, the teacher alone, and the game result alone
 * (over the positions whose result is known; NaN when there are none).
 */
export function evaluateLoss(model: EvalModel, d: Encoded): LossReport {
  const net = netOf(model, DEFAULT_TRAIN);
  let b = 0, t = 0, r = 0, known = 0;
  for (let i = 0; i < d.n; i++) {
    const e = sigmoid(K * net.forward(d, i));
    b += (e - d.target[i]!) ** 2; t += (e - d.teacher[i]!) ** 2;
    if (!Number.isNaN(d.result[i]!)) { r += (e - d.result[i]!) ** 2; known++; }
  }
  const n = Math.max(1, d.n);
  return { blended: b / n, teacher: t / n, result: known || !d.n ? r / Math.max(1, known) : NaN, n: d.n };
}

export interface TrainResult { model: EvalModel; epochs: { epoch: number; train: number; val: number; ms: number }[]; bestEpoch: number; stoppedEarly: boolean }

export function train(trainSet: Encoded, valSet: Encoded, cfg: TrainConfig, initial?: EvalModel, log?: (s: string) => void): TrainResult {
  const start = initial ?? freshModel(cfg, deriveSeed(cfg.seed, 'init'));
  if (start.kind !== cfg.model) throw new Error(`initial model is ${start.kind}, config asks for ${cfg.model}`);
  const net = netOf(start, cfg), groups = net.groups;
  // The anchor pulls toward a meaningful start (a given model, or material values); never toward a random initialisation.
  const anchored = !!initial || ((cfg.model === 'linear' || cfg.model === 'tapered') && cfg.warmStart);
  const origin = groups.map(g => Float64Array.from(g.data)), anchor = anchored ? cfg.anchor ?? 0 : 0, select = cfg.select ?? 'blended';
  const m = groups.map(g => new Float64Array(g.data.length)), v = groups.map(g => new Float64Array(g.data.length)), grad = groups.map(g => new Float64Array(g.data.length));
  const b1 = 0.9, b2 = 0.999, eps = 1e-8, lrEnd = cfg.lrEnd ?? 1;
  let step = 0;
  const totalSteps = cfg.epochs * Math.ceil(trainSet.n / cfg.batch);
  const order = Array.from({ length: trainSet.n }, (_, i) => i);
  const epochs: TrainResult['epochs'] = [];
  let best = { val: Infinity, epoch: 0, snapshot: groups.map(g => Float64Array.from(g.data)) };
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
        const e = sigmoid(K * net.forward(trainSet, i));
        const err = e - trainSet.target[i]!;
        total += err * err;
        net.backward(trainSet, i, 2 * err * e * (1 - e) * K, grad);
      }
      const scale = 1 / (end - s0);
      step++;
      const c1 = 1 - Math.pow(b1, step), c2 = 1 - Math.pow(b2, step);
      const rate = lrEnd === 1 ? 1 : lrEnd + (1 - lrEnd) * 0.5 * (1 + Math.cos(Math.PI * step / totalSteps));
      groups.forEach((g, gi) => {
        const gr = grad[gi]!, mm = m[gi]!, vv = v[gi]!, data = g.data, lr = g.lr * rate, clip = g.clip;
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
          const x = data[k]! - lr * (mm[k]! / c1) / (Math.sqrt(vv[k]! / c2) + eps);
          data[k] = clip !== undefined ? Math.max(-clip, Math.min(clip, x)) : x;
        }
      });
    }
    const val = evaluateLoss(net.model(), valSet)[select];
    epochs.push({ epoch, train: total / Math.max(1, order.length), val, ms: Date.now() - t0 });
    log?.(`epoch ${epoch}: train ${(total / Math.max(1, order.length)).toFixed(6)} val ${select} ${val.toFixed(6)} (${Date.now() - t0} ms)`);
    if (val < best.val - 1e-7) best = { val, epoch, snapshot: groups.map(g => Float64Array.from(g.data)) };
    else if (epoch - best.epoch >= cfg.patience) { stoppedEarly = true; break; }
  }
  best.snapshot.forEach((s, i) => groups[i]!.data.set(s));
  return { model: net.model(), epochs, bestEpoch: best.epoch, stoppedEarly };
}
