// Chooses the site's puzzles from the Lichess puzzle database (https://database.lichess.org/#puzzles, CC0).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BANDS, bandOf, HIGHEST, BAND, LOWEST, puzzleFault, puzzleLine, THEMES, type Puzzle } from '../shared/puzzles.ts';
import { openLines } from './packed.ts';

export interface PuzzleOptions { perBand: number; /** Puzzles of every theme each band has at least, if the database holds them. */ perTheme: number; maxDeviation: number; minPopularity: number; minPlays: number; maxMoves: number; seed: number }
export const DEFAULT_PUZZLES: PuzzleOptions = { perBand: 900, perTheme: 14, maxDeviation: 85, minPopularity: 88, minPlays: 800, maxMoves: 12, seed: 1 };
export interface PuzzleManifest {
  source: string; license: string; read: { bytes: number; sha256: string; complete: boolean; puzzles: number }; options: PuzzleOptions; dropped: Record<string, number>;
  count: number; bands: { band: number; file: string; count: number; sha256: string; bytes: number }[]; themes: Record<string, number>;
}
const HEADER = 'PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags';

/** One row of the database, or why it is left out. */
export function readRow(row: string, o: PuzzleOptions): Puzzle & { game: string } | string {
  const c = row.split(',');
  if (c.length < 9) return 'unreadable';
  const [id, fen, moves, rating, deviation, popularity, plays, themes, url] = c as [string, string, string, string, string, string, string, string, string];
  const r = Number(rating);
  if (!/^[A-Za-z0-9]{5}$/.test(id) || !/^[1-8a-zA-Z/]+ [wb] [KQkq-]+ [a-h1-8-]+ \d+ \d+$/.test(fen) || !/^([a-h][1-8]){2}[qrbn]?( ([a-h][1-8]){2}[qrbn]?)+$/.test(moves) || !Number.isInteger(r)) return 'unreadable';
  if (r < LOWEST || r >= HIGHEST + BAND) return 'rating out of range';
  if (Number(deviation) > o.maxDeviation) return 'rating unsure';
  if (Number(popularity) < o.minPopularity) return 'not liked enough';
  if (Number(plays) < o.minPlays) return 'played too little';
  const list = moves.split(' ');
  if (list.length > o.maxMoves) return 'too long';
  const known = new Set(themes.split(' '));
  return { id, fen: `${fen.split(' ').slice(0, 4).join(' ')} 0 1`, moves: list, rating: r, deviation: Number(deviation), themes: THEMES.filter(t => known.has(t.id)).map(t => t.id), game: url.match(/lichess\.org\/(?:game\/)?([A-Za-z0-9]{8})/)?.[1] ?? id };
}

/** Picks `perBand` puzzles for every 100 rating points, at random but the same for one seed, never two from one game. */
export async function buildPuzzles(file: string, out: string, o: PuzzleOptions): Promise<PuzzleManifest> {
  if (existsSync(join(out, 'manifest.json'))) throw new Error(`${out} already holds a puzzle set. Choose a new directory.`);
  const { lines, report } = openLines(file), dropped: Record<string, number> = {}, drop = (why: string) => { dropped[why] = (dropped[why] ?? 0) + 1; };
  const order = (id: string) => createHash('sha256').update(`${o.seed}:${id}`).digest('hex').slice(0, 12);
  const kept = new Map<number, (Puzzle & { game: string; key: string })[]>(BANDS.map(b => [b, []]));
  let puzzles = 0, first = true;
  for await (const row of lines) {
    if (first) { first = false; if (!row.startsWith(HEADER)) throw new Error(`${file} does not start with the Lichess puzzle header.`); continue; }
    puzzles++;
    const p = readRow(row, o);
    if (typeof p === 'string') { drop(p); continue; }
    kept.get(bandOf(p.rating))!.push({ ...p, key: order(p.id) });
  }
  mkdirSync(out, { recursive: true });
  const games = new Set<string>(), themes: Record<string, number> = Object.fromEntries(THEMES.map(t => [t.id, 0])), bands: PuzzleManifest['bands'] = [];
  for (const band of BANDS) {
    const chosen: Puzzle[] = [], seen = new Set<string>(), all = kept.get(band)!.sort((a, b) => (a.key < b.key ? -1 : 1)), here: Record<string, number> = {};
    const take = (p: typeof all[number]) => {
      if (seen.has(p.id) || chosen.length >= o.perBand) return;
      seen.add(p.id);
      const fault = games.has(p.game) ? 'same game' : puzzleFault(p);
      if (fault) { drop(fault); return; }
      games.add(p.game); chosen.push(p);
      for (const t of p.themes) { themes[t]!++; here[t] = (here[t] ?? 0) + 1; }
    };
    // The rarest themes first, so that every theme can be practised at every strength; then whatever comes.
    const has = (t: string) => all.filter(p => p.themes.includes(t));
    for (const [t, ps] of THEMES.map(x => [x.id, has(x.id)] as const).sort((a, b) => a[1].length - b[1].length)) for (const p of ps) { if ((here[t] ?? 0) >= o.perTheme) break; take(p); }
    for (const p of all) take(p);
    dropped['more than needed'] = (dropped['more than needed'] ?? 0) + all.length - seen.size;
    chosen.sort((a, b) => (a.id < b.id ? -1 : 1));
    const text = `${chosen.map(puzzleLine).join('\n')}\n`, name = `${band}.txt`;
    writeFileSync(join(out, name), text);
    bands.push({ band, file: name, count: chosen.length, sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) });
  }
  const r = report();
  const m: PuzzleManifest = { source: 'https://database.lichess.org/lichess_db_puzzle.csv.zst', license: 'CC0-1.0', read: { bytes: r.bytesRead, sha256: r.sha256, complete: r.complete, puzzles }, options: o, dropped,
    count: bands.reduce((n, b) => n + b.count, 0), bands, themes };
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(m, null, 1)}\n`);
  return m;
}
