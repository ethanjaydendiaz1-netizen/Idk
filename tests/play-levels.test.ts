import { describe, expect, it } from 'vitest';
import { HUMAN } from '../src/shared/human-model.ts';
import { levelsOf, limitOf, type EngineKind } from '../src/web/play/levels.ts';

describe('strengths on the Play page', () => {
  it('gives every level of an engine its own search', () => {
    for (const k of ['stockfish', 'pawnocchio', 'own', 'student', 'lc0'] as EngineKind[]) for (const gm of [false, true]) {
      const limits = levelsOf(k, gm).map(l => JSON.stringify(limitOf(l)));
      expect(new Set(limits).size, k).toBe(limits.length);
    }
  });
  it('gives the practice partner a rating instead, all within what was measured', () => {
    const l = levelsOf('human', false);
    expect(l.map(x => x.rating)).toEqual([600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400]);
    for (const x of l) { expect(x.rating).toBeGreaterThanOrEqual(HUMAN.lowest); expect(x.rating).toBeLessThanOrEqual(HUMAN.highest); expect(() => limitOf(x)).toThrow('no search limit'); }
    expect(levelsOf('human', true)).toEqual(l);
  });
  it('makes Grandmaster ten times the strongest free level', () => {
    for (const k of ['stockfish', 'pawnocchio', 'student'] as EngineKind[]) {
      const free = levelsOf(k, false), all = levelsOf(k, true);
      expect(all.slice(0, -1)).toEqual(free);
      expect(all.at(-1)!.name).toBe('Grandmaster');
      const [strongest, gm] = [limitOf(free.at(-1)!), limitOf(all.at(-1)!)];
      expect(gm.type).toBe(strongest.type);
      expect(gm.value).toBe(10 * strongest.value);
    }
    for (const k of ['own', 'lc0', 'bot'] as EngineKind[]) expect(levelsOf(k, true)).toEqual(levelsOf(k, false));
  });
});
