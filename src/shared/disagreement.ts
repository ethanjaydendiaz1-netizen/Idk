// Version 1 of the disagreement score: a ranking of research interest, NOT a measure of who is right.
// Scores from different engines are never compared with each other: each regret is measured inside one engine.
import type { Score } from './uci.ts';

export const SCORER_VERSION = 'ds-1';
/** Arbitrary starting weights. They are returned with every score so they can be judged. */
export const WEIGHTS = { move: 0.35, regret: 0.35, pv: 0.10, instability: 0.20 } as const;
/** A loss of this much expected score (on the engine's own estimate) counts as the full regret component. */
export const FULL_REGRET = 0.25;
/** Below this many nodes a restricted search says little about the move, so regret is not measured. */
export const MIN_CROSS_NODES = 50;
export const PV_PLIES = 12;
export type Component = keyof typeof WEIGHTS;

export interface Fact {
  jobId: string; resultId: string; bestMove: string | null;
  score: Score | null; wdl: [number, number, number] | null; bound: string;
  depth: number | null; nodes: number | null; pv: string[];
}
export interface Side { main: Fact; budgets: { nodes: number; fact: Fact }[]; own: Fact | null; other: Fact | null }

/**
 * Expected score (0 to 1) for the side to move, on this engine's own estimate: its win/draw/loss figures
 * if it gives them, otherwise a fixed logistic curve over its centipawns. A mate is 0 or 1, never centipawns.
 */
export function expected(f: Fact): { value: number; from: 'mate' | 'wdl' | 'cp' } | null {
  if (f.score?.type === 'mate') return { value: f.score.value > 0 ? 1 : 0, from: 'mate' };
  if (f.wdl) {
    const total = f.wdl[0] + f.wdl[1] + f.wdl[2];
    if (total > 0) return { value: (f.wdl[0] + f.wdl[1] / 2) / total, from: 'wdl' };
  }
  return f.score ? { value: 1 / (1 + 10 ** (-f.score.value / 400)), from: 'cp' } : null;
}

/** How much this engine thinks it loses by playing the other engine's move instead of its own. */
export function regretOf(side: Side) {
  const own = side.own && expected(side.own), other = side.other && expected(side.other);
  // A win/draw/loss figure and a centipawn figure are different scales, so they are never subtracted.
  if (!own || !other || (own.from === 'wdl' && other.from === 'cp') || (own.from === 'cp' && other.from === 'wdl')) return null;
  return { own: own.value, other: other.value, loss: own.value - other.value };
}

/** Share of the smaller budgets whose choice differs from the full-budget choice. */
export function instabilityOf(side: Side) {
  if (!side.budgets.length) return null;
  return side.budgets.filter(b => b.fact.bestMove !== side.main.bestMove).length / side.budgets.length;
}

const mean = (xs: (number | null)[]) => {
  const known = xs.filter((x): x is number => x !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};

export function disagreement(a: Side, b: Side) {
  const differ = a.main.bestMove !== b.main.bestMove;
  let shared = 0;
  while (shared < a.main.pv.length && shared < b.main.pv.length && a.main.pv[shared] === b.main.pv[shared]) shared++;
  const regrets = [regretOf(a), regretOf(b)] as const;
  const components: Record<Component, number | null> = {
    move: differ ? 1 : 0,
    // The same move cannot cost anything. If the moves differ, regret needs the restricted searches.
    regret: !differ ? 0 : mean(regrets.map(r => r && Math.min(1, Math.max(0, r.loss) / FULL_REGRET))),
    pv: 1 / (1 + shared),
    instability: mean([instabilityOf(a), instabilityOf(b)]),
  };
  const present = (Object.keys(WEIGHTS) as Component[]).filter(k => components[k] !== null);
  const weight = present.reduce((n, k) => n + WEIGHTS[k], 0);
  const score = 100 * present.reduce((n, k) => n + WEIGHTS[k] * components[k]!, 0) / weight;
  return {
    score: Math.round(score * 10) / 10,
    components,
    missing: (Object.keys(WEIGHTS) as Component[]).filter(k => components[k] === null),
    sharedPlies: shared,
    regrets: differ ? regrets : ([null, null] as const),
    instability: [instabilityOf(a), instabilityOf(b)] as const,
  };
}
export type Disagreement = ReturnType<typeof disagreement>;

/** Smaller node budgets used to see whether a choice is stable. None below one node. */
export const smallerBudgets = (nodes: number) => [...new Set([Math.floor(nodes / 16), Math.floor(nodes / 4)])].filter(n => n >= 1 && n < nodes);
