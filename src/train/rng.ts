// Seeded randomness for reproducible research runs. Every random choice in the training pipeline derives from a seed recorded in the
// output, so a run can be repeated exactly (given deterministic engines).
import { createHash } from 'node:crypto';

/** mulberry32: small, fast, and the same everywhere (as in src/shared/openings.ts). */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed derived from a parent seed and labels, so sub-streams (pair 17, shuffle of epoch 3, ...) do not overlap or depend on order. */
export function deriveSeed(seed: number, ...labels: (string | number)[]): number {
  return createHash('sha256').update(`${seed}:${labels.join(':')}`).digest().readUInt32BE(0);
}

/** A number in [0,1) fixed by a string: used to assign games to dataset splits independently of order. */
export function unitHash(text: string): number {
  return createHash('sha256').update(text).digest().readUInt32BE(0) / 4294967296;
}

export function shuffle<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [items[i], items[j]] = [items[j]!, items[i]!]; }
  return items;
}

export const sha256Hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
