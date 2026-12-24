import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UciEngine } from '../src/engine/uci-engine.ts';
import { FEATURES } from '../src/shared/human.ts';
import { legalMoves } from '../src/shared/variants.ts';
import { EngineFactory } from '../src/train/engines.ts';
import { chances, check, collectHuman, fit, modelSource, readHuman, sampleMove, sampleSides, tableOf } from '../src/train/human.ts';

let state = 7;
const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };

describe('fitting which move people choose', () => {
  // Made-up players who follow known weights exactly: the fit has to find them again.
  const base = [-3, 1.5, 0.5], byRating = [-1, 0, 0.4];
  const rows = Array.from({ length: 6000 }, (_, i) => {
    const r = 800 + Math.floor(random() * 1600), step = (r - 1600) / 400, x = Array.from({ length: 2 + Math.floor(random() * 8) }, () => [random(), random() < 0.3 ? 1 : 0, random() * 2 - 1]);
    const e = x.map(f => Math.exp(f.reduce((s, v, c) => s + v * (base[c]! + step * byRating[c]!), 0))), sum = e.reduce((a, b) => a + b);
    let left = random() * sum, y = 0;
    while ((left -= e[y]!) > 0 && y < e.length - 1) y++;
    return { w: `p${i % 900}`, r, y, x };
  });
  it('finds the weights that made the data', () => {
    const w = fit(tableOf(rows));
    [...base, ...byRating].forEach((v, i) => expect(Math.abs(w[i]! - v), `weight ${i}`).toBeLessThan(0.25));
  });
  it('gives chances that add up to one, and leaves out a fold when asked', () => {
    const t = tableOf(rows), all = fit(t), part = fit(t, 0);
    expect(chances(t, all, 5).reduce((a, b) => a + b)).toBeCloseTo(1, 12);
    expect([...part]).not.toEqual([...all]);
    expect(new Set(rows.filter((_, i) => t.fold[i] === 0).map(p => p.w)).size + new Set(rows.filter((_, i) => t.fold[i] !== 0).map(p => p.w)).size).toBe(900);
  });
});

describe('from a game file to a model', () => {
  const f = new EngineFactory(), dir = mkdtempSync(join(tmpdir(), 'ucrn-human-')), file = join(dir, 'games.pgn');
  let e: UciEngine;
  beforeAll(async () => { e = await f.start('shipped:stockfish-19-lite-single'); }, 60_000);
  afterAll(() => { e?.dispose(); f.dispose(); });
  const game = (white: string, black: string, w: number, b: number, extra = '', event = 'Rated Blitz game', moves = '1. e4 { [%clk 0:03:00] } e5 { [%clk 0:03:00] } 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O Nf6 5. d3 d6 6. c3 O-O 7. h3 h6 1/2-1/2') =>
    `[Event "${event}"]\n[Site "https://lichess.org/${white}${black}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "1/2-1/2"]\n[WhiteElo "${w}"]\n[BlackElo "${b}"]\n${extra}\n${moves}\n\n`;
  writeFileSync(file, [game('Ann', 'Bob', 1210, 1240), game('Ann', 'Cid', 1215, 1890), game('Dee', 'Eve', 1500, 1500, '', 'Rated Bullet game'), game('Fay', 'Gil', 1500, 1500, '[Variant "Atomic"]\n'),
    game('Hal', 'Ida', 1500, 2900), game('Jan', 'Kim', 1650, 1655, '', 'Rated Rapid game')].join(''));
  it('takes one side for each player, from rated blitz and rapid games of ordinary chess only', async () => {
    const s = await sampleSides(file, 100, 1);
    expect(s.games).toBe(6);
    expect(s.sides.map(x => x.player).sort()).toEqual(['ann', 'bob', 'cid', 'hal', 'jan', 'kim']);
    expect((await sampleSides(file, 1, 1)).sides).toHaveLength(4);
    expect((await sampleSides(file, 100, 1, new Set(['ann']))).sides.map(x => x.player)).not.toContain('ann');
    expect((await sampleSides(file, 100, 1)).sides).toEqual(s.sides);
  });
  it('scores every legal move of a real position, without the player’s name', async () => {
    const { sides } = await sampleSides(file, 100, 1), m = (await sampleMove(e, sides[0]!, 1))!;
    expect(m.m.map(x => x[0]).sort()).toEqual([...legalMoves('standard', m.fen)].sort());
    expect(m.w).toMatch(/^[0-9a-f]{12}$/);
    expect(await sampleMove(e, { ...sides[0]!, pgn: 'not a game' }, 1)).toBeNull();
    const out = join(dir, 'moves.jsonl');
    expect(await collectHuman(e, sides, out, 1, () => {})).toEqual({ kept: 6, dropped: 0 });
    for (const name of ['ann', 'bob', 'cid']) expect(readFileSync(out, 'utf8').toLowerCase()).not.toContain(`"${name}`);
    await expect(collectHuman(e, sides, out, 1, () => {})).rejects.toThrow('already exists');
    const { rows, players } = readHuman([out]);
    expect(players).toBe(6);
    expect(rows[0]!.x[0]).toHaveLength(FEATURES.length);
    const report = check(tableOf(rows));
    expect(report.positions).toBe(6);
    expect(report.bands.reduce((n, b) => n + b.positions, 0)).toBe(6);
    expect(modelSource(fit(tableOf(rows)), 6, 6, 'in a test')).toMatch(/HUMAN_MOVES = 6;[\s\S]*base: \[[-\d., e]+\],\n  byRating: \[[-\d., e]+\],/);
    writeFileSync(out, '{"w":"x","r":1500,"m":[],"y":0}\n');
    expect(() => readHuman([out])).toThrow('line 1 is not a scored choice');
  }, 60_000);
});
