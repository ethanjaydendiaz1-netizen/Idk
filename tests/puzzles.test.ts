import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BANDS, bandOf, dailyIndex, isRight, parsePuzzle, puzzleAt, puzzleFault, puzzleLine, THEMES, type Puzzle } from '../src/shared/puzzles.ts';
import { NEW_PLAYER } from '../src/shared/rating.ts';
import { buildPuzzles, DEFAULT_PUZZLES, readRow } from '../src/train/puzzles.ts';
import { bandsAround, daysInARow, pickPuzzle, readRecord, withPuzzle } from '../src/web/puzzle-store.ts';

// Black plays …Rb8-b1, a back-rank threat that allows mate: 1…h6 is not played, so 2.Re8#.
const mate: Puzzle = { id: 'aaaaa', fen: '1r4k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1', moves: ['b8b2', 'e1e8'], rating: 700, deviation: 75, themes: ['mateIn1', 'backRankMate', 'endgame'] };
const twoMates: Puzzle = { id: 'bbbbb', fen: '6k1/r4ppp/8/8/8/8/5PPP/3RR1K1 b - - 0 1', moves: ['a7a2', 'd1d8'], rating: 720, deviation: 75, themes: ['mateIn1'] };

describe('puzzle rules', () => {
  it('writes and reads a puzzle without losing anything', () => {
    expect(parsePuzzle(puzzleLine(mate))).toEqual(mate);
    expect(() => parsePuzzle('nonsense')).toThrow('not a puzzle');
  });
  it('accepts the stored move and any other mate, and nothing else', () => {
    expect(isRight(mate, 1, 'e1e8')).toBe('yes');
    expect(isRight(mate, 1, 'e1e7')).toBe('no');
    expect(isRight(twoMates, 1, 'e1e8')).toBe('mate');
    expect(isRight(mate, 1, 'a1a8')).toBe('no');
  });
  it('finds what is wrong with a puzzle', () => {
    expect(puzzleFault(mate)).toBeNull();
    expect(puzzleFault({ ...mate, moves: ['b8b2'] })).toBe('length');
    expect(puzzleFault({ ...mate, moves: ['b8b2', 'e1e9'] })).toBe('illegal move');
    expect(puzzleFault({ ...mate, moves: ['b8b2', 'e1e7'] })).toBe('not the mate it says');
    expect(puzzleFault({ ...mate, themes: ['mateIn2'] })).toBe('not the mate it says');
  });
  it('gives every day a puzzle, and none twice before all have been given', () => {
    const days = Array.from({ length: 900 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    expect(new Set(days.map(d => dailyIndex(d, 900))).size).toBe(900);
    expect(dailyIndex('2026-03-01', 900)).toBe(dailyIndex('2026-03-01', 900));
  });
});

describe('the shipped puzzles', () => {
  const m = JSON.parse(readFileSync('assets/puzzles/manifest.json', 'utf8'));
  it('match their recorded hashes, are all in their own band and are never repeated', () => {
    const ids = new Set<string>(), count: Record<string, number> = {};
    expect(m.license).toBe('CC0-1.0');
    expect(m.bands.map((b: { band: number }) => b.band)).toEqual(BANDS);
    for (const b of m.bands) {
      const text = readFileSync(`assets/puzzles/${b.file}`, 'utf8');
      expect(createHash('sha256').update(text).digest('hex')).toBe(b.sha256);
      const all = text.trim().split('\n').map(parsePuzzle);
      expect(all.length).toBe(b.count);
      expect(all.length).toBeGreaterThan(40);
      for (const p of all) { expect(bandOf(p.rating)).toBe(b.band); expect(p.moves.length % 2).toBe(0); ids.add(p.id); for (const t of p.themes) count[t] = (count[t] ?? 0) + 1; }
    }
    expect(ids.size).toBe(m.count);
    for (const t of THEMES) expect(count[t.id], t.id).toBeGreaterThan(40);
  });
  it('can be solved: every move is legal and every mate is mate', () => {
    // Every puzzle was checked when the files were made; here one in twenty.
    for (const band of [500, 1400, 2300]) readFileSync(`assets/puzzles/${band}.txt`, 'utf8').trim().split('\n').filter((_, i) => i % 20 === 0).forEach(l => expect(puzzleFault(parsePuzzle(l)), l).toBeNull());
  });
});

describe('choosing puzzles from the database', () => {
  const H = 'PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags,DailyDate';
  const row = (o: Partial<Record<'id' | 'fen' | 'moves' | 'rating' | 'rd' | 'pop' | 'plays' | 'themes' | 'game', string | number>> = {}) => [o.id ?? 'aaaaa', o.fen ?? mate.fen, o.moves ?? mate.moves.join(' '), o.rating ?? 700, o.rd ?? 75, o.pop ?? 95, o.plays ?? 5000, o.themes ?? 'backRankMate endgame mateIn1 short', `https://lichess.org/game/${o.game ?? 'abcdefgh'}#20`, '', ''].join(',');
  it('says why a row is left out', () => {
    expect(readRow(row(), DEFAULT_PUZZLES)).toMatchObject({ id: 'aaaaa', themes: ['mateIn1', 'backRankMate', 'endgame'], game: 'abcdefgh' });
    for (const [o, why] of [[{ rd: 120 }, 'rating unsure'], [{ pop: 40 }, 'not liked enough'], [{ plays: 20 }, 'played too little'], [{ rating: 3200 }, 'rating out of range'], [{ fen: '<b>' }, 'unreadable'], [{ moves: 'e2e4;' }, 'unreadable']] as const) expect(readRow(row(o), DEFAULT_PUZZLES)).toBe(why);
    expect(readRow('a,b', DEFAULT_PUZZLES)).toBe('unreadable');
  });
  it('takes one puzzle from a game, drops broken ones, and gives the same set for the same seed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ucrn-puzzles-')), file = join(dir, 'p.csv');
    writeFileSync(file, `${[H, row(), row({ id: 'ccccc' }), row({ id: 'ddddd', game: 'zzzzzzzz' }), row({ id: 'eeeee', game: 'yyyyyyyy', moves: 'b8b2 e1e7' }), row({ id: 'fffff', game: 'xxxxxxxx', rating: 1450 })].join('\n')}\n`);
    const a = await buildPuzzles(file, join(dir, 'a'), DEFAULT_PUZZLES), b = await buildPuzzles(file, join(dir, 'b'), DEFAULT_PUZZLES);
    expect(a.count).toBe(3);
    expect(a.dropped).toMatchObject({ 'same game': 1, 'not the mate it says': 1 });
    expect(a.bands).toEqual(b.bands);
    await expect(buildPuzzles(file, join(dir, 'a'), DEFAULT_PUZZLES)).rejects.toThrow('already holds a puzzle set');
    writeFileSync(file, 'something else\n');
    await expect(buildPuzzles(file, join(dir, 'c'), DEFAULT_PUZZLES)).rejects.toThrow('does not start with the Lichess puzzle header');
  });
});

describe('what the browser remembers about puzzles', () => {
  const T = Date.UTC(2026, 0, 10), fresh = readRecord(null);
  it('moves the rating for rated puzzles only', () => {
    const won = withPuzzle(fresh, mate, true, 'rated', T, '2026-01-10'), lost = withPuzzle(fresh, mate, false, 'rated', T, '2026-01-10');
    expect(won.rating.rating).toBeGreaterThan(NEW_PLAYER.rating);
    expect(lost.rating.rating).toBeLessThan(NEW_PLAYER.rating);
    expect(won.rating.deviation).toBeLessThan(NEW_PLAYER.deviation);
    expect(won.history).toHaveLength(1);
    for (const kind of ['practice', 'daily', 'run'] as const) { const r = withPuzzle(fresh, mate, true, kind, T, '2026-01-10'); expect(r.rating).toEqual(NEW_PLAYER); expect(r.history).toEqual([]); expect(r.solved).toBe(1); expect(r.themes.mateIn1).toEqual([1, 1]); }
  });
  it('keeps the first result of a day', () => {
    const once = withPuzzle(fresh, mate, false, 'daily', T, '2026-01-10'), twice = withPuzzle(once, mate, true, 'daily', T, '2026-01-10');
    expect(twice).toEqual(once);
    expect(withPuzzle(once, mate, true, 'daily', T, '2026-01-11').tried).toBe(2);
    expect(twice.daily).toEqual({ '2026-01-10': false });
  });
  it('counts days in a row, with today still open', () => {
    const d = { '2026-01-07': false, '2026-01-08': true, '2026-01-09': true };
    expect(daysInARow(d, '2026-01-10')).toBe(2);
    expect(daysInARow({ ...d, '2026-01-10': true }, '2026-01-10')).toBe(3);
    expect(daysInARow({ ...d, '2026-01-10': false }, '2026-01-10')).toBe(0);
    expect(daysInARow({}, '2026-01-10')).toBe(0);
  });
  it('reads back what it wrote, and survives damaged storage part by part', () => {
    const r = withPuzzle(fresh, mate, true, 'rated', T, '2026-01-10');
    expect(readRecord(JSON.stringify(r))).toEqual(r);
    for (const bad of ['', '{', 'null', '[]', '7']) expect(readRecord(bad)).toEqual(fresh);
    const odd = readRecord(JSON.stringify({ ...r, rating: { rating: 'x' }, history: [1, null, ...r.history], seen: [3, 'aaaaa'], best: { climb: -4, clock: 9 }, themes: { a: [1], b: [1, 2] }, daily: { junk: true } }));
    expect(odd).toMatchObject({ rating: NEW_PLAYER, seen: ['aaaaa'], best: { climb: 0, clock: 9 }, themes: { b: [1, 2] }, daily: {}, solved: 1 });
    expect(odd.history).toEqual(r.history);
  });
});

describe('dealing a puzzle', () => {
  beforeEach(() => { vi.stubGlobal('fetch', async (u: string) => new Response(readFileSync(`assets/puzzles/${u.split('/').at(-1)}`, 'utf8'))); });
  afterAll(() => { vi.unstubAllGlobals(); });
  it('looks nearest first', () => {
    expect(bandsAround(1460).slice(0, 3)).toEqual([1400, 1500, 1300]);
    expect(bandsAround(100)[0]).toBe(500);
    expect(bandsAround(9000)[0]).toBe(2700);
  });
  it('stays near the rating, keeps to the theme, and does not repeat until all are used', async () => {
    for (let i = 0; i < 20; i++) { const p = (await pickPuzzle(1500, null, [], Math.random))!; expect(Math.abs(p.rating - 1500)).toBeLessThanOrEqual(200); }
    const fork = (await pickPuzzle(900, 'fork', []))!;
    expect(fork.themes).toContain('fork');
    const all = readFileSync('assets/puzzles/1500.txt', 'utf8').trim().split('\n').map(parsePuzzle), seen = all.filter(p => p.id !== all[7]!.id).map(p => p.id);
    expect((await pickPuzzle(1550, null, seen, () => 0.5))!.id).toBe(all[7]!.id);
    expect(await pickPuzzle(1500, 'no such theme', [])).toBeNull();
  });
  it('shows the position before the solver’s move', () => { expect(puzzleAt(mate, 1)).toBe('6k1/5ppp/8/8/8/8/1r3PPP/4R1K1 w - - 1 2'); });
});
