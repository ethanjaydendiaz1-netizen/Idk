// How well a rating system predicts real games: plays through a file of games in order, asks each system for the expected score
// before every game, then shows it the result. The first games only warm the ratings up; the rest are scored. Every system starts
// with every player unknown, sees the same games in the same order, and never sees a result before predicting it.
import { openLines } from './packed.ts';
import { afterGame, aged, expectedScore, seeded, type Rated } from '../shared/rating.ts';

export interface RatedGame { white: string; black: string; score: number; at: number; speed: string; /** Ratings printed in the file, if any. */ elo: [number, number] | null }

/** The speed of a game by the time for 40 moves: under 3 minutes, under 8, under 25, or longer. */
function speedOf(initial: number, increment: number) {
  const s = initial + 40 * increment;
  return s < 180 ? 'bullet' : s < 480 ? 'blitz' : s < 1500 ? 'rapid' : 'classical';
}

/** Rated games of ordinary chess, from the headers of a PGN file (.pgn or .pgn.zst), in the order they were played. */
export async function readRatedGames(path: string, max = Infinity): Promise<{ games: RatedGame[]; skipped: number; sha256: string }> {
  const { lines, report } = openLines(path);
  const games: RatedGame[] = [];
  let tags: Record<string, string> = {}, skipped = 0;
  const flush = () => {
    if (!tags.Result) return;
    const score = tags.Result === '1-0' ? 1 : tags.Result === '0-1' ? 0 : tags.Result === '1/2-1/2' ? 0.5 : null;
    const tc = /^(\d+)\+(\d+)$/.exec(tags.TimeControl ?? ''), at = Date.parse(`${(tags.UTCDate ?? '').replaceAll('.', '-')}T${tags.UTCTime ?? ''}Z`);
    if (score === null || !/^Rated /.test(tags.Event ?? '') || tags.Variant || !tags.White || !tags.Black || tags.White === tags.Black || Number.isNaN(at) || /Abandoned|Rules/.test(tags.Termination ?? '')) { skipped++; tags = {}; return; }
    const w = Number(tags.WhiteElo), b = Number(tags.BlackElo);
    games.push({ white: tags.White, black: tags.Black, score, at, speed: tc ? speedOf(Number(tc[1]), Number(tc[2])) : 'classical', elo: w > 0 && b > 0 ? [w, b] : null });
    tags = {};
  };
  for await (const line of lines) {
    const m = /^\[(\w+) "(.*)"\]/.exec(line);
    if (m) { if (m[1] === 'Event') flush(); tags[m[1]!] = m[2]!; if (games.length >= max) break; }
  }
  flush();
  games.sort((a, b) => a.at - b.at);
  return { games, skipped, sha256: report().sha256 };
}

export interface System { name: string; expect(g: RatedGame): number; learn(g: RatedGame): void }

/** Elo with K 40 for a player's first 20 games and 20 after, one rating a player (or one for each speed). */
export function elo(name: string, bySpeed = false): System {
  const r = new Map<string, { rating: number; games: number }>();
  const get = (p: string, g: RatedGame) => { const k = bySpeed ? `${p}|${g.speed}` : p; let x = r.get(k); if (!x) r.set(k, x = { rating: 1500, games: 0 }); return x; };
  const E = (a: number, b: number) => 1 / (1 + 10 ** ((b - a) / 400));
  return { name, expect: g => E(get(g.white, g).rating, get(g.black, g).rating), learn(g) {
    const w = get(g.white, g), b = get(g.black, g), d = g.score - E(w.rating, b.rating);
    w.rating += (w.games++ < 20 ? 40 : 20) * d; b.rating -= (b.games++ < 20 ? 40 : 20) * d;
  } };
}

/** Glicko-2 as the site uses it (src/shared/rating.ts), one rating a player; or one for each speed, a new one seeded from the most-played. */
export function glicko(name: string, bySpeed = false): System {
  const all = new Map<string, Map<string, { r: Rated; games: number }>>();
  const key = (g: RatedGame) => (bySpeed ? g.speed : '');
  const get = (p: string, g: RatedGame) => {
    const own = all.get(p), have = own?.get(key(g));
    return have ? have.r : seeded(own ? [...own.values()].sort((a, b) => b.games - a.games)[0]!.r : null);
  };
  const put = (p: string, g: RatedGame, r: Rated) => { let own = all.get(p); if (!own) all.set(p, own = new Map()); own.set(key(g), { r, games: (own.get(key(g))?.games ?? 0) + 1 }); };
  return { name, expect: g => expectedScore(aged(get(g.white, g), g.at), aged(get(g.black, g), g.at)), learn(g) {
    const w = get(g.white, g), b = get(g.black, g);
    put(g.white, g, afterGame(w, b, g.score, g.at)); put(g.black, g, afterGame(b, w, 1 - g.score, g.at));
  } };
}

/** The ratings printed in the file, as the site it came from had them at the time: a reference that knew the players from before. */
export const printed = (name: string): System => ({ name, expect: g => (g.elo ? 1 / (1 + 10 ** ((g.elo[1] - g.elo[0]) / 400)) : 0.5), learn() {} });

export interface Score { name: string; games: number; /** Mean log loss, in bits; lower is better. A coin toss is 1. */ logLoss: number; /** Mean squared error. */ brier: number; low: number; high: number; versusFirst: [number, number] | null }

/** Scores each system on the games after the first `warm` share. The intervals are 95%, by resampling blocks of four hours. */
export function compareSystems(games: RatedGame[], systems: System[], warm = 0.5, seed = 1): Score[] {
  const from = Math.floor(games.length * warm), blocks = new Map<number, { n: number; loss: number[]; sq: number[] }>();
  games.forEach((g, i) => {
    systems.forEach((s, k) => {
      if (i >= from) {
        const p = Math.min(0.999, Math.max(0.001, s.expect(g))), block = Math.floor(g.at / 14_400_000);
        let b = blocks.get(block); if (!b) blocks.set(block, b = { n: 0, loss: systems.map(() => 0), sq: systems.map(() => 0) });
        if (k === 0) b.n++;
        b.loss[k]! -= g.score * Math.log2(p) + (1 - g.score) * Math.log2(1 - p); b.sq[k]! += (g.score - p) ** 2;
      }
      s.learn(g);
    });
  });
  const all = [...blocks.values()], n = all.reduce((t, b) => t + b.n, 0);
  let state = seed >>> 0; const rand = () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const draws = Array.from({ length: 1000 }, () => { let m = 0; const sums = systems.map(() => 0); for (let i = 0; i < all.length; i++) { const b = all[Math.floor(rand() * all.length)]!; m += b.n; systems.forEach((_, k) => { sums[k]! += b.loss[k]!; }); } return sums.map(s => s / m); });
  const span = (xs: number[]): [number, number] => { const s = xs.sort((a, b) => a - b); return [s[25]!, s[974]!]; };
  return systems.map((s, k) => {
    const [low, high] = span(draws.map(d => d[k]!));
    return { name: s.name, games: n, logLoss: all.reduce((t, b) => t + b.loss[k]!, 0) / n, brier: all.reduce((t, b) => t + b.sq[k]!, 0) / n, low, high, versusFirst: k ? span(draws.map(d => d[k]! - d[0]!)) : null };
  });
}
