import { describe, expect, it } from 'vitest';
import { disagreement, expected, regretOf, smallerBudgets, WEIGHTS, type Fact, type Side } from '../src/shared/disagreement.ts';

const fact = (o: Partial<Fact> = {}): Fact => ({ jobId: 'j', resultId: 'r', bestMove: 'e2e4', score: { type: 'cp', value: 0 }, wdl: null, bound: 'exact', depth: 1, nodes: 1, pv: ['e2e4'], ...o });
const side = (o: Partial<Side> = {}): Side => ({ main: fact(), budgets: [], own: null, other: null, ...o });
const wdl = (w: number, d: number, l: number) => fact({ wdl: [w, d, l] });

describe('expected score', () => {
  it('uses win/draw/loss when given, else a fixed curve, and treats mate as 0 or 1', () => {
    expect(expected(wdl(600, 300, 100))!.value).toBeCloseTo(0.75, 12);
    expect(expected(fact({ score: { type: 'cp', value: 0 } }))!.value).toBeCloseTo(0.5, 12);
    expect(expected(fact({ score: { type: 'cp', value: 400 } }))!.value).toBeCloseTo(10 / 11, 12);
    expect(expected(fact({ score: { type: 'mate', value: 3 } }))).toEqual({ value: 1, from: 'mate' });
    expect(expected(fact({ score: { type: 'mate', value: -2 } }))!.value).toBe(0);
    expect(expected(fact({ score: null }))).toBeNull();
  });
  it('will not subtract win/draw/loss from centipawns', () => {
    expect(regretOf(side({ own: wdl(1, 0, 0), other: fact({ score: { type: 'cp', value: 0 } }) }))).toBeNull();
    expect(regretOf(side({ own: fact({ score: { type: 'mate', value: 1 } }), other: fact({ score: { type: 'cp', value: 0 } }) }))!.loss).toBeCloseTo(0.5, 12);
  });
});

describe('disagreement score, hand-worked', () => {
  it('is nearly nothing when both engines agree, and lists what it could not measure', () => {
    const agree = side({ main: fact({ pv: ['e2e4', 'e7e5', 'g1f3'] }) });
    const r = disagreement(agree, agree);
    // move 0, regret 0, pv 1/(1+3)=0.25; instability missing. 100 * 0.10*0.25 / (0.35+0.35+0.10)
    expect(r.score).toBe(3.1);
    expect(r.components).toEqual({ move: 0, regret: 0, pv: 0.25, instability: null });
    expect(r.missing).toEqual(['instability']);
  });
  it('combines every component for a full example', () => {
    const a = side({ main: fact({ bestMove: 'e2e4', pv: ['e2e4'] }), own: wdl(600, 300, 100), other: wdl(400, 300, 300),
      budgets: [{ nodes: 1, fact: fact({ bestMove: 'e2e4' }) }, { nodes: 4, fact: fact({ bestMove: 'd2d4' }) }] });
    const b = side({ main: fact({ bestMove: 'd2d4', pv: ['d2d4'] }), own: wdl(500, 400, 100), other: wdl(500, 200, 300),
      budgets: [{ nodes: 1, fact: fact({ bestMove: 'd2d4' }) }, { nodes: 4, fact: fact({ bestMove: 'd2d4' }) }] });
    const r = disagreement(a, b);
    // A: 0.75 - 0.55 = 0.20 -> 0.8 of full. B: 0.70 - 0.60 = 0.10 -> 0.4. Regret 0.6. pv 1. Instability (0.5 + 0) / 2.
    expect(r.regrets.map(x => x!.loss)).toEqual([expect.closeTo(0.2, 12), expect.closeTo(0.1, 12)]);
    expect(r.components.regret).toBeCloseTo(0.6, 12);
    expect(r.components.instability).toBeCloseTo(0.25, 12);
    expect(r.components).toMatchObject({ move: 1, pv: 1 });
    expect(r.score).toBe(71); // 100 * (0.35 + 0.35*0.6 + 0.10 + 0.20*0.25)
    expect(r.missing).toEqual([]);
  });
  it('does not treat a missing component as zero', () => {
    const r = disagreement(side({ main: fact({ bestMove: 'a', pv: [] }) }), side({ main: fact({ bestMove: 'b', pv: [] }) }));
    expect(r.missing).toEqual(['regret', 'instability']);
    expect(r.score).toBe(100); // move and pv are both 1, over the weights present
  });
  it('never lets a negative regret help, and caps a large one', () => {
    const lose = (own: Fact, other: Fact) => disagreement(side({ main: fact({ bestMove: 'a' }), own, other }), side({ main: fact({ bestMove: 'b' }), own, other })).components.regret;
    expect(lose(wdl(100, 0, 0), wdl(0, 0, 100))).toBe(1);
    expect(lose(wdl(0, 0, 100), wdl(100, 0, 0))).toBe(0);
  });
  it('weights add to one, and node budgets are smaller than the main search', () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(smallerBudgets(1000)).toEqual([62, 250]);
    expect(smallerBudgets(8)).toEqual([2]);
    expect(smallerBudgets(2)).toEqual([]);
    expect(smallerBudgets(1)).toEqual([]);
  });
});
