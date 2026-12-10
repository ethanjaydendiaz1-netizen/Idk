// Leagues: every pairing in one pool, resumable, with standings, pairwise statistics and ratings. Real games of the student
// engine (dist/ucrn-mini.mjs) with three different material models; and the rating fit on made-up results with known answers.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { materialModel } from '../src/mini/model.ts';
import { fitRatings, pairings, runLeague, standings } from '../src/train/league.ts';
import { readGames } from '../src/train/match.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'ucrn-league-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('league schedule and ratings', () => {
  it('pairs everyone in a round robin, and only the first engine in a gauntlet', () => {
    expect(pairings(4, 'round-robin')).toHaveLength(6);
    expect(pairings(4, 'gauntlet')).toEqual([{ a: 0, b: 1 }, { a: 0, b: 2 }, { a: 0, b: 3 }]);
  });

  it('recovers known rating gaps, anchors the first engine at 0, and gives no rating to a perfect score', () => {
    // B scores 0.75 against A (about +191 Elo) and C 0.25 against A (about -191), in 400 games each, colours alternating.
    const games: { white: number; black: number; score: number }[] = [];
    for (let k = 0; k < 400; k++) {
      const bWins = k % 4 !== 0, cWins = k % 4 === 0;
      games.push(k % 2 ? { white: 0, black: 1, score: bWins ? 0 : 1 } : { white: 1, black: 0, score: bWins ? 1 : 0 });
      games.push(k % 2 ? { white: 0, black: 2, score: cWins ? 0 : 1 } : { white: 2, black: 0, score: cWins ? 1 : 0 });
    }
    const [a, b, c] = fitRatings(3, games);
    expect(a).toBe(0);
    expect(b!).toBeCloseTo(400 * Math.log10(3), 3);
    expect(c!).toBeCloseTo(-400 * Math.log10(3), 3);
    // D won every game it played: no finite rating.
    expect(fitRatings(2, [{ white: 1, black: 0, score: 1 }, { white: 0, black: 1, score: 0 }])).toEqual([null, null]);
    expect(fitRatings(3, [{ white: 0, black: 1, score: 0.5 }, { white: 2, black: 0, score: 1 }])[2]).toBeNull();
  });
});

describe('a league of real student-engine games', () => {
  it('plays every pairing in one pool, writes valid games, resumes without replaying, and reports standings', async () => {
    const dir = tmp();
    const model = (name: string, values: number[]) => { const p = join(dir, `${name}.json`); writeFileSync(p, JSON.stringify(materialModel(values))); return `mini:${p}`; };
    const engines = ['mini', model('heavy-knights', [100, 400, 330, 500, 900, 0]), model('no-queen-value', [100, 320, 330, 500, 300, 0])];
    const out = join(dir, 'league.jsonl');
    const cfg = { run: 'L', engines, schedule: 'round-robin' as const, limit: { type: 'nodes' as const, value: 400 }, pairs: 1, seed: 5, randomPlies: 4, slots: 3, out };
    const r = await runLeague(cfg);
    expect(r.failures).toEqual([]);
    expect(r.games).toBe(6); // 3 pairings x 1 pair x 2 games
    const { games, invalid } = readGames(out);
    expect(invalid).toEqual([]);
    expect(new Set(games.map(g => g.run)).size).toBe(3);
    // Every engine played 4 games, half with White; points add up to the number of games.
    for (const s of r.standings) expect(s.games).toBe(4);
    expect(r.standings.reduce((a, s) => a + s.points, 0)).toBe(6);
    for (const e of engines) expect(games.filter(g => g.white === e)).toHaveLength(2);
    expect(r.pairings).toHaveLength(3);
    expect(r.ratingNote).toMatch(/relative to mini/);
    // Same openings in every pairing for the same pair number.
    expect(new Set(games.filter(g => g.gameNo === 0).map(g => g.openingMoves.join(' '))).size).toBe(1);

    const again = await runLeague({ ...cfg, pairs: 2 });
    expect(again.newGames).toBe(6);
    expect(again.games).toBe(12);
    expect(standings(cfg, readGames(out).games).standings.reduce((a, s) => a + s.games, 0)).toBe(24);
    await expect(runLeague({ ...cfg, engines: ['mini'] })).rejects.toThrow(/at least two/);
  }, 180_000);
});
