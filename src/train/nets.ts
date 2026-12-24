// The trainable form of each evaluation model (src/mini/model.ts): its parameters as flat arrays, a forward pass for one
// encoded sample and the matching backward pass. The optimiser in trainer.ts knows nothing about the model's shape.
import { bucketOf, freshMlp, gamePhase, HALF, INPUTS, materialModel, materialTable, mirrorFeature, NNUE_OUT, NNUE_Q, type EvalModel, type NnueModel } from '../mini/model.ts';
import { rng } from './rng.ts';
import type { Encoded, TrainConfig } from './trainer.ts';

export interface ParamGroup { data: Float64Array; lr: number; decay: boolean; /** Kept within ±clip after each step, so the weights fit the engine's whole-number range. */ clip?: number }
export interface Net {
  groups: ParamGroup[];
  /** White's score for sample i; keeps what `backward` needs. */
  forward(d: Encoded, i: number): number;
  /** Adds d(loss)/d(parameter) for the sample last passed to `forward`, given d(loss)/d(score). */
  backward(d: Encoded, i: number, dScore: number, grad: Float64Array[]): void;
  model(): EvalModel;
}

const round = (a: ArrayLike<number>, unit = 1e5) => Array.from(a, x => Math.round(x * unit) / unit);
type Rates = Pick<TrainConfig, 'lrCp' | 'lrAct'>;

/** A model to start training from: material values for the piece-square models, small random weights for the networks. */
export function freshModel(cfg: TrainConfig, seed: number): EvalModel {
  switch (cfg.model) {
    case 'linear': return cfg.warmStart ? materialModel() : { ...materialModel(), w: new Array(INPUTS).fill(0) };
    case 'tapered': { const t = cfg.warmStart ? materialTable() : new Array<number>(HALF).fill(0); return { format: 'ucrn-eval-1', kind: 'tapered', tempo: 0, mg: [...t], eg: [...t] }; }
    case 'mlp': return freshMlp(cfg.hidden, seed);
    case 'nnue': {
      const h = cfg.hidden, buckets = cfg.buckets ?? 4, r = rng(seed);
      return { format: 'ucrn-eval-1', kind: 'nnue', hidden: h, buckets,
        w1: Array.from({ length: INPUTS * h }, () => Math.round((r() * 2 - 1) * 0.12 * NNUE_Q)), b1: new Array(h).fill(Math.round(0.3 * NNUE_Q)),
        w2: Array.from({ length: 2 * h * buckets }, () => Math.round((r() * 2 - 1) * 0.1 * 1e5) / 1e5), b2: new Array(buckets).fill(0),
        psqt: cfg.warmStart ? materialTable() : new Array(HALF).fill(0) };
    }
  }
}

export function netOf(m: EvalModel, cfg: Rates): Net {
  switch (m.kind) {
    case 'linear': return linearNet(m.w, m.bias, m.tempo, cfg);
    case 'mlp': return mlpNet(m, cfg);
    case 'tapered': return taperedNet(m.mg, m.eg, m.tempo, cfg);
    case 'nnue': return nnueNet(m, cfg);
  }
}

function linearNet(w0: number[], bias: number, tempo: number, cfg: Rates): Net {
  const w = Float64Array.from(w0), bt = Float64Array.from([bias, tempo]);
  return {
    groups: [{ data: w, lr: cfg.lrCp, decay: true }, { data: bt, lr: cfg.lrCp, decay: false }],
    forward(d, i) {
      let s = bt[0]! + (d.white[i] ? bt[1]! : -bt[1]!);
      for (let k = d.offsets[i]!, e = d.offsets[i + 1]!; k < e; k++) s += w[d.feats[k]!]!;
      return s;
    },
    backward(d, i, g, grad) {
      const gw = grad[0]!;
      for (let k = d.offsets[i]!, e = d.offsets[i + 1]!; k < e; k++) gw[d.feats[k]!]! += g;
      grad[1]![0]! += g; grad[1]![1]! += d.white[i] ? g : -g;
    },
    model: () => { const [b, t] = round(bt); return { format: 'ucrn-eval-1', kind: 'linear', w: round(w), bias: b!, tempo: t! }; },
  };
}

function mlpNet(m: Extract<EvalModel, { kind: 'mlp' }>, cfg: Rates): Net {
  const h = m.hidden, w1 = Float64Array.from(m.w1), b1 = Float64Array.from(m.b1), w2 = Float64Array.from(m.w2), bt = Float64Array.from([m.b2, m.tempo]);
  const acc = new Float64Array(h), dh = new Float64Array(h);
  return {
    groups: [{ data: w1, lr: cfg.lrAct, decay: true }, { data: b1, lr: cfg.lrAct, decay: false }, { data: w2, lr: cfg.lrCp, decay: true }, { data: bt, lr: cfg.lrCp, decay: false }],
    forward(d, i) {
      acc.set(b1);
      for (let k = d.offsets[i]!, e = d.offsets[i + 1]!; k < e; k++) { const row = d.feats[k]! * h; for (let j = 0; j < h; j++) acc[j]! += w1[row + j]!; }
      let s = bt[0]! + (d.white[i] ? bt[1]! : -bt[1]!);
      for (let j = 0; j < h; j++) { const a = acc[j]!; s += w2[j]! * (a < 0 ? 0 : a > 1 ? 1 : a); }
      return s;
    },
    backward(d, i, g, grad) {
      for (let j = 0; j < h; j++) {
        const a = acc[j]!;
        grad[2]![j]! += g * (a < 0 ? 0 : a > 1 ? 1 : a);
        dh[j] = a > 0 && a < 1 ? g * w2[j]! : 0;
        grad[1]![j]! += dh[j]!;
      }
      const gw = grad[0]!;
      for (let k = d.offsets[i]!, e = d.offsets[i + 1]!; k < e; k++) { const row = d.feats[k]! * h; for (let j = 0; j < h; j++) gw[row + j]! += dh[j]!; }
      grad[3]![0]! += g; grad[3]![1]! += d.white[i] ? g : -g;
    },
    model: () => { const [b2, tempo] = round(bt); return { format: 'ucrn-eval-1', kind: 'mlp', hidden: h, w1: round(w1), b1: round(b1), w2: round(w2), b2: b2!, tempo: tempo! }; },
  };
}

function taperedNet(mg0: number[], eg0: number[], tempo0: number, cfg: Rates): Net {
  const mg = Float64Array.from(mg0), eg = Float64Array.from(eg0), tempo = Float64Array.from([tempo0]);
  let p = 0;
  return {
    groups: [{ data: mg, lr: cfg.lrCp, decay: true }, { data: eg, lr: cfg.lrCp, decay: true }, { data: tempo, lr: cfg.lrCp, decay: false }],
    forward(d, i) {
      const from = d.offsets[i]!, to = d.offsets[i + 1]!;
      p = gamePhase(d.feats, from, to);
      let s = d.white[i] ? tempo[0]! : -tempo[0]!;
      for (let k = from; k < to; k++) { const f = d.feats[k]!; if (f < HALF) s += mg[f]! * p + eg[f]! * (1 - p); else { const x = mirrorFeature(f); s -= mg[x]! * p + eg[x]! * (1 - p); } }
      return s;
    },
    backward(d, i, g, grad) {
      const gm = grad[0]!, ge = grad[1]!, a = g * p, b = g * (1 - p);
      for (let k = d.offsets[i]!, e = d.offsets[i + 1]!; k < e; k++) { const f = d.feats[k]!; if (f < HALF) { gm[f]! += a; ge[f]! += b; } else { const x = mirrorFeature(f); gm[x]! -= a; ge[x]! -= b; } }
      grad[2]![0]! += d.white[i] ? g : -g;
    },
    model: () => ({ format: 'ucrn-eval-1', kind: 'tapered', tempo: round(tempo)[0]!, mg: round(mg), eg: round(eg) }),
  };
}

function nnueNet(m: NnueModel, cfg: Rates): Net {
  const h = m.hidden, buckets = m.buckets;
  const w1 = Float64Array.from(m.w1, x => x / NNUE_Q), b1 = Float64Array.from(m.b1, x => x / NNUE_Q), w2 = Float64Array.from(m.w2), b2 = Float64Array.from(m.b2), psqt = Float64Array.from(m.psqt);
  const us = new Float64Array(h), them = new Float64Array(h), du = new Float64Array(h), dt = new Float64Array(h);
  let b = 0;
  const limit = 32767 / NNUE_Q;
  return {
    groups: [{ data: w1, lr: cfg.lrAct, decay: true, clip: limit }, { data: b1, lr: cfg.lrAct, decay: false, clip: limit }, { data: w2, lr: cfg.lrAct, decay: true }, { data: b2, lr: cfg.lrAct, decay: false }, { data: psqt, lr: cfg.lrCp, decay: true }],
    forward(d, i) {
      const from = d.offsets[i]!, to = d.offsets[i + 1]!, white = d.white[i] === 1;
      us.set(b1); them.set(b1);
      let direct = 0;
      for (let k = from; k < to; k++) {
        const f = d.feats[k]!, x = mirrorFeature(f), a = (white ? f : x) * h, o = (white ? x : f) * h;
        direct += f < HALF ? psqt[f]! : -psqt[x]!;
        for (let j = 0; j < h; j++) { us[j]! += w1[a + j]!; them[j]! += w1[o + j]!; }
      }
      b = bucketOf(to - from, buckets);
      const at = b * 2 * h;
      let s = b2[b]!;
      for (let j = 0; j < h; j++) {
        const x = us[j]!, y = them[j]!;
        if (x > 0) { const c = x > 1 ? 1 : x; s += c * c * w2[at + j]!; }
        if (y > 0) { const c = y > 1 ? 1 : y; s += c * c * w2[at + h + j]!; }
      }
      return direct + (white ? s : -s) * NNUE_OUT;
    },
    backward(d, i, g, grad) {
      const from = d.offsets[i]!, to = d.offsets[i + 1]!, white = d.white[i] === 1, at = b * 2 * h;
      const gs = (white ? g : -g) * NNUE_OUT, g1 = grad[0]!, gb = grad[1]!, g2 = grad[2]!, gp = grad[4]!;
      grad[3]![b]! += gs;
      for (let j = 0; j < h; j++) {
        const x = us[j]!, y = them[j]!, cx = x < 0 ? 0 : x > 1 ? 1 : x, cy = y < 0 ? 0 : y > 1 ? 1 : y;
        g2[at + j]! += gs * cx * cx; g2[at + h + j]! += gs * cy * cy;
        du[j] = x > 0 && x < 1 ? 2 * x * gs * w2[at + j]! : 0;
        dt[j] = y > 0 && y < 1 ? 2 * y * gs * w2[at + h + j]! : 0;
        gb[j]! += du[j]! + dt[j]!;
      }
      for (let k = from; k < to; k++) {
        const f = d.feats[k]!, x = mirrorFeature(f), a = (white ? f : x) * h, o = (white ? x : f) * h;
        if (f < HALF) gp[f]! += g; else gp[x]! -= g;
        for (let j = 0; j < h; j++) { g1[a + j]! += du[j]!; g1[o + j]! += dt[j]!; }
      }
    },
    model: () => ({ format: 'ucrn-eval-1', kind: 'nnue', hidden: h, buckets, w1: Array.from(w1, x => Math.round(x * NNUE_Q)), b1: Array.from(b1, x => Math.round(x * NNUE_Q)), w2: round(w2), b2: round(b2), psqt: round(psqt, 100) }),
  };
}
