// Which moves people choose, measured (docs/HUMAN_MODEL.md):
//
//   human-moves  games.pgn[.zst] -> moves.jsonl   one position from each sampled player's side of a rated game, every legal move scored
//   human-fit    moves.jsonl -> report, model     a conditional logit over the features in shared/human.ts, checked on players it has not seen
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, writeSync } from 'node:fs';
import { scoreMoves } from '../engine/human-player.ts';
import type { UciEngine } from '../engine/uci-engine.ts';
import { FEATURES, humanFeatures } from '../shared/human.ts';
import { importPgn } from '../shared/pgn-import.ts';
import { legalMoves, play } from '../shared/variants.ts';
import { plainCastling } from './fairplay.ts';
import { openLines } from './packed.ts';

export const HUMAN_RANGE = { lowest: 600, highest: 2600, band: 200 };
/** One choice: a scrambled name for the player, their rating, the position, the two moves before it, every legal move with its two scores, and which was played. */
export interface HumanMove { w: string; r: number; fen: string; l?: string; o?: string; m: [string, number, number][]; y: number }

export interface Side { player: string; rating: number; black: boolean; key: string; pgn: string }
/** Up to `perBand` players' sides in every band of 200 rating points, chosen by a hash, one game for each player. */
export async function sampleSides(file: string, perBand: number, seed: number, leaveOut: ReadonlySet<string> = new Set(), maxGames = Infinity): Promise<{ sides: Side[]; games: number; sha256: string; bytes: number }> {
  const { lines, report } = openLines(file), bands = new Map<number, Map<string, Side>>();
  let tags: string[] = [], games = 0;
  const tag = (name: string) => tags.find(t => t.startsWith(`[${name} "`))?.slice(name.length + 3, -2) ?? '';
  for await (const line of lines) {
    if (line.startsWith('[')) { tags.push(line); continue; }
    if (!line.startsWith('1.')) continue;
    if (++games > maxGames) break;
    const keep = /^Rated (Blitz|Rapid)/i.test(tag('Event')) && !tag('Variant').replace('Standard', '') && !tag('FEN');
    if (keep) for (const [name, elo, black] of [[tag('White'), tag('WhiteElo'), false], [tag('Black'), tag('BlackElo'), true]] as const) {
      const rating = Number(elo), player = name.toLowerCase();
      if (!player || !(rating >= HUMAN_RANGE.lowest && rating < HUMAN_RANGE.highest) || leaveOut.has(player)) continue;
      const band = Math.floor(rating / HUMAN_RANGE.band), key = createHash('sha256').update(`${seed}:${tag('Site')}:${black}`).digest('hex');
      const all = bands.get(band) ?? bands.set(band, new Map()).get(band)!, had = all.get(player);
      if (!had || key < had.key) all.set(player, { player, rating, black, key, pgn: `${tags.join('\n')}\n\n${line}\n` });
      // Only the smallest keys can be chosen, so the rest need not be held.
      if (all.size > 4 * perBand) for (const [p] of [...all].sort((a, b) => (a[1].key < b[1].key ? -1 : 1)).slice(2 * perBand)) all.delete(p);
    }
    tags = [];
  }
  const r = report();
  return { sides: [...bands].sort((a, b) => a[0] - b[0]).flatMap(([, all]) => [...all.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, perBand)), games: Math.min(games, maxGames), sha256: r.sha256, bytes: r.bytesRead };
}

/** One position of a side's game, at random, with every legal move scored; null if there was no real choice or it cannot be read. */
export async function sampleMove(engine: UciEngine, s: Side, seed: number): Promise<HumanMove | null> {
  const got = importPgn(s.pgn);
  if ('error' in got) return null;
  const { startFen } = got.game, moves = plainCastling(startFen, got.game.moves), own = Math.floor((moves.length - (s.black ? 1 : 0) + 1) / 2);
  if (own < 4) return null;
  const ply = 2 * (Number.parseInt(s.key.slice(0, 8), 16) % own) + (s.black ? 1 : 0);
  let fen = startFen;
  for (const m of moves.slice(0, ply)) { const next = play('standard', fen, m); if (!next) return null; fen = next; }
  const legal = legalMoves('standard', fen);
  if (legal.length < 2) return null;
  const scored = await scoreMoves(engine, fen, legal), y = scored.findIndex(m => m.uci === moves[ply]);
  if (y < 0) return null;
  return { w: createHash('sha256').update(`${seed}:${s.player}`).digest('hex').slice(0, 12), r: s.rating, fen, ...(ply > 0 ? { l: moves[ply - 1]! } : {}), ...(ply > 1 ? { o: moves[ply - 2]! } : {}), m: scored.map(m => [m.uci, m.deep, m.shallow]), y };
}

export async function collectHuman(engine: UciEngine, sides: Side[], out: string, seed: number, log: (s: string) => void): Promise<{ kept: number; dropped: number }> {
  if (existsSync(out)) throw new Error(`${out} already exists. Choose a new file.`);
  const fd = openSync(out, 'w');
  let kept = 0, dropped = 0;
  try {
    for (const s of sides) {
      const m = await sampleMove(engine, s, seed);
      if (!m) { dropped++; continue; }
      writeSync(fd, `${JSON.stringify(m)}\n`);
      if (++kept % 1000 === 0) log(`${kept} of ${sides.length} positions`);
    }
  } finally { closeSync(fd); }
  return { kept, dropped };
}

/** Choices ready to fit: features of every legal move in one array, `k` to a move. */
interface Table { k: number; x: Float64Array; from: Int32Array; y: Int32Array; r: Float64Array; rating: Float64Array; fold: Uint8Array }
const CENTRE = 1600, SCALE = 400;
export function tableOf(rows: { w: string; r: number; y: number; x: number[][] }[], folds = 4): Table {
  const k = rows[0]!.x[0]!.length, from = new Int32Array(rows.length + 1);
  rows.forEach((p, i) => { from[i + 1] = from[i]! + p.x.length; });
  const x = new Float64Array(from[rows.length]! * k);
  rows.forEach((p, i) => p.x.forEach((f, j) => x.set(f, (from[i]! + j) * k)));
  return { k, x, from, y: Int32Array.from(rows, p => p.y), rating: Float64Array.from(rows, p => p.r), r: Float64Array.from(rows, p => (p.r - CENTRE) / SCALE),
    fold: Uint8Array.from(rows, p => Number.parseInt(createHash('sha256').update(p.w).digest('hex').slice(0, 6), 16) % folds) };
}
/** The chance of each move of choice `i` with weights `w`: first those at the centre rating, then their change for each step. */
export function chances(t: Table, w: Float64Array, i: number): Float64Array {
  const a = t.from[i]!, n = t.from[i + 1]! - a, u = new Float64Array(n);
  for (let j = 0; j < n; j++) { let s = 0; for (let c = 0; c < t.k; c++) s += t.x[(a + j) * t.k + c]! * (w[c]! + t.r[i]! * w[t.k + c]!); u[j] = s; }
  const top = Math.max(...u); let sum = 0;
  for (let j = 0; j < n; j++) sum += u[j] = Math.exp(u[j]! - top);
  return u.map(v => v / sum);
}
/** Solves H·s = g for a symmetric positive definite H (overwritten). */
function solve(H: Float64Array, g: Float64Array): Float64Array {
  const n = g.length, s = g.slice();
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let v = H[i * n + j]!;
    for (let c = 0; c < j; c++) v -= H[i * n + c]! * H[j * n + c]!;
    if (i === j) { if (!(v > 0)) throw new Error('the fit has no single best answer'); H[i * n + i] = Math.sqrt(v); } else H[i * n + j] = v / H[j * n + j]!;
  }
  for (let i = 0; i < n; i++) { for (let c = 0; c < i; c++) s[i]! -= H[i * n + c]! * s[c]!; s[i]! /= H[i * n + i]!; }
  for (let i = n - 1; i >= 0; i--) { for (let c = i + 1; c < n; c++) s[i]! -= H[c * n + i]! * s[c]!; s[i]! /= H[i * n + i]!; }
  return s;
}
/** The most likely weights, with a slight pull to zero (`l2`), by Newton's method; a step that does not help is halved. `skip` leaves out one fold. */
export function fit(t: Table, skip = -1, l2 = 1): Float64Array {
  const k = t.k, K = 2 * k, use = [...t.y.keys()].filter(i => t.fold[i] !== skip);
  const value = (w: Float64Array) => use.reduce((s, i) => s + Math.log(chances(t, w, i)[t.y[i]!]!), 0) - (l2 / 2) * w.reduce((s, v) => s + v * v, 0);
  let w = new Float64Array(K), best = value(w);
  for (let step = 0; step < 60; step++) {
    const g = w.map(v => -l2 * v), H = new Float64Array(K * K), mean = new Float64Array(k), h = new Float64Array(k * k);
    for (const i of use) {
      const p = chances(t, w, i), a = t.from[i]! * k, r = t.r[i]!;
      mean.fill(0); h.fill(0);
      for (let j = 0; j < p.length; j++) for (let c = 0, q = a + j * k; c < k; c++) {
        const v = p[j]! * t.x[q + c]!;
        if (!v) continue;
        mean[c]! += v;
        for (let d = 0; d <= c; d++) h[c * k + d]! += v * t.x[q + d]!;
      }
      for (let c = 0; c < k; c++) {
        const e = t.x[a + t.y[i]! * k + c]! - mean[c]!;
        g[c]! += e; g[k + c]! += r * e;
        for (let d = 0; d <= c; d++) {
          const v = h[c * k + d]! - mean[c]! * mean[d]!;
          H[c * K + d]! += v; H[(k + c) * K + k + d]! += r * r * v; H[(k + c) * K + d]! += r * v;
          if (d !== c) H[(k + d) * K + c]! += r * v;
        }
      }
    }
    for (let c = 0; c < K; c++) H[c * K + c]! += l2;
    const s = solve(H, g);
    let size = 1, next = w.map((v, c) => v + s[c]!), now = value(next);
    while (!(now >= best) && size > 1e-4) { size /= 2; next = w.map((v, c) => v + size * s[c]!); now = value(next); }
    if (!(now >= best)) break;
    const gain = now - best;
    w = next; best = now;
    if (gain < 1e-3) break;
  }
  return w;
}

export interface BandReport { from: number; positions: number; loss: [number, number]; best: [number, number]; blunders: [number, number]; right: number }
export interface HumanReport { positions: number; players: number; logLoss: number; uniform: number; right: number; engineRight: number; topThree: number; bands: BandReport[]; calibration: { said: number; played: number; moves: number }[] }
/** How well moves are predicted when no move of the same player was used for the fit. Pairs are what people did, then what the model expects. */
export function check(t: Table, folds = 4): HumanReport {
  const w = Array.from({ length: folds }, (_, f) => fit(t, f)), loss = FEATURES.indexOf('loss'), first = FEATURES.indexOf('best'), n = t.y.length;
  const bands = new Map<number, BandReport>(), edges = [0, 0.01, 0.03, 0.1, 0.2, 0.4, 0.6, 0.8, 1.0001], cal = edges.slice(1).map(() => [0, 0, 0]);
  let ll = 0, uni = 0, right = 0, engine = 0, three = 0;
  for (let i = 0; i < n; i++) {
    const p = chances(t, w[t.fold[i]!]!, i), y = t.y[i]!, at = (j: number, c: number) => t.x[(t.from[i]! + j) * t.k + c]!, rank = p.filter(v => v > p[y]!).length;
    ll -= Math.log(p[y]!); uni += Math.log(p.length); right += rank === 0 ? 1 : 0; three += rank < 3 ? 1 : 0; engine += at(y, first);
    const from = Math.floor(t.rating[i]! / HUMAN_RANGE.band) * HUMAN_RANGE.band, b = bands.get(from) ?? bands.set(from, { from, positions: 0, loss: [0, 0], best: [0, 0], blunders: [0, 0], right: 0 }).get(from)!;
    b.positions++; b.right += rank === 0 ? 1 : 0; b.loss[0] += at(y, loss); b.best[0] += at(y, first); b.blunders[0] += at(y, loss) > 0.2 ? 1 : 0;
    p.forEach((v, j) => {
      b.loss[1] += v * at(j, loss); b.best[1] += v * at(j, first); b.blunders[1] += at(j, loss) > 0.2 ? v : 0;
      const c = cal[edges.findIndex((e, q) => v >= e && v < edges[q + 1]!)]!; c[0]! += v; c[1]! += j === y ? 1 : 0; c[2]!++;
    });
  }
  const share = (x: [number, number], m: number): [number, number] => [x[0] / m, x[1] / m];
  return { positions: n, players: 0, logLoss: ll / n, uniform: uni / n, right: right / n, engineRight: engine / n, topThree: three / n,
    bands: [...bands.values()].sort((a, b) => a.from - b.from).map(b => ({ from: b.from, positions: b.positions, loss: share(b.loss, b.positions), best: share(b.best, b.positions), blunders: share(b.blunders, b.positions), right: b.right / b.positions })),
    calibration: cal.filter(c => c[2]).map(c => ({ said: c[0]! / c[2]!, played: c[1]! / c[2]!, moves: c[2]! })) };
}

export function readHuman(files: string[]): { rows: { w: string; r: number; y: number; x: number[][] }[]; players: number } {
  const rows = files.flatMap(f => readFileSync(f, 'utf8').trim().split('\n').map((l, i) => {
    const m = JSON.parse(l) as HumanMove;
    if (typeof m.w !== 'string' || !(m.r > 0) || !Array.isArray(m.m) || !m.m[m.y] || m.m.length < 2) throw new Error(`${f} line ${i + 1} is not a scored choice.`);
    return { w: m.w, r: m.r, y: m.y, x: humanFeatures(m.fen, m.m.map(([uci, deep, shallow]) => ({ uci, deep, shallow })), m.l, m.o) };
  }));
  return { rows, players: new Set(rows.map(p => p.w)).size };
}
/** The model as the source file the site is built with. */
export function modelSource(w: Float64Array, moves: number, players: number, from: string): string {
  const k = w.length / 2, list = (a: Float64Array) => `[${[...a].map(v => String(Number(v.toFixed(4)) + 0)).join(', ')}]`;
  return `// How much each feature in human.ts counts when a person chooses a move: at a rating of ${CENTRE}, and how that changes for every ${SCALE} points.
// Fitted to ${moves.toLocaleString('en')} moves by ${players.toLocaleString('en')} players ${from}; docs/HUMAN_MODEL.md has the method and the checks.
/** How many moves it was fitted to. */
export const HUMAN_MOVES = ${moves};
export const HUMAN = {
  /** The ratings it was measured at; anything beyond counts as the nearest of these. */
  lowest: 600, highest: 2500, centre: ${CENTRE}, scale: ${SCALE},
  base: ${list(w.slice(0, k))},
  byRating: ${list(w.slice(k))},
} as const;
`;
}
