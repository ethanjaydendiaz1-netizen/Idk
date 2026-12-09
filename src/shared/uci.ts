// UCI output parsing. Pure functions: no browser or Cloudflare APIs, so the server can reuse them.
import { parseFen, makeFen } from 'chessops/fen';
import { Chess, normalizeMove } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import { isDrop, makeSquare, type NormalMove } from 'chessops';
import { parseUci } from 'chessops/util';

export type Bound = 'exact' | 'lower' | 'upper';
export interface Score { type: 'cp' | 'mate'; value: number }
export interface InfoLine {
  raw: string; depth?: number; seldepth?: number; multipv: number; score?: Score; bound: Bound;
  wdl?: [number, number, number]; nodes?: number; nps?: number; timeMs?: number; pv: string[];
}
const MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/** Returns null for lines that are not search information (including "info string ..."). */
export function parseInfo(raw: string): InfoLine | null {
  const t = raw.trim().split(/\s+/);
  if (t[0] !== 'info' || t[1] === 'string') return null;
  const out: InfoLine = { raw, multipv: 1, bound: 'exact', pv: [] };
  const num = (i: number) => (/^-?\d+$/.test(t[i] ?? '') ? Number(t[i]) : undefined);
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': out.depth = num(++i); break;
      case 'seldepth': out.seldepth = num(++i); break;
      case 'multipv': out.multipv = num(++i) ?? 1; break;
      case 'nodes': out.nodes = num(++i); break;
      case 'nps': out.nps = num(++i); break;
      case 'time': out.timeMs = num(++i); break;
      case 'score': {
        const type = t[++i], value = num(++i);
        if ((type === 'cp' || type === 'mate') && value !== undefined) out.score = { type, value };
        break;
      }
      case 'lowerbound': out.bound = 'lower'; break;
      case 'upperbound': out.bound = 'upper'; break;
      case 'wdl': {
        const w = num(++i), d = num(++i), l = num(++i);
        if (w !== undefined && d !== undefined && l !== undefined) out.wdl = [w, d, l];
        break;
      }
      case 'string': return out.score ? out : null;
      case 'pv': while (MOVE.test(t[i + 1] ?? '')) out.pv.push(t[++i]!); break;
    }
  }
  return out.score || out.pv.length ? out : null;
}

export function parseBestmove(raw: string): { bestMove: string | null } | null {
  const m = raw.match(/^bestmove\s+(\S+)/);
  // A move from a square to itself is a null move: Lc0 sends "a1a1" when there is nothing to play.
  return m ? { bestMove: MOVE.test(m[1]!) && m[1]!.slice(0, 2) !== m[1]!.slice(2, 4) ? m[1]! : null } : null;
}

export interface UciOption { name: string; type: string; default?: string; min?: number; max?: number }
export function parseOption(raw: string): UciOption | null {
  const m = raw.match(/^option name (.+?) type (check|spin|combo|button|string)(.*)$/);
  if (!m) return null;
  const rest = m[3]!;
  const field = (k: string) => rest.match(new RegExp(`\\s${k} (\\S+)`))?.[1];
  return { name: m[1]!, type: m[2]!, default: field('default'), min: field('min') ? Number(field('min')) : undefined, max: field('max') ? Number(field('max')) : undefined };
}

export interface SummaryLine extends InfoLine {
  /** A deeper line existed but was only a bound, so this shallower complete one is shown. */
  deeperBound: boolean;
}
/** One line per MultiPV index: the latest exact score if there is one, else the latest bound. */
export function summarise(rawLines: string[]): SummaryLine[] {
  const exact = new Map<number, InfoLine>(), any = new Map<number, InfoLine>();
  for (const raw of rawLines) {
    const info = parseInfo(raw);
    if (!info?.score) continue;
    any.set(info.multipv, info);
    if (info.bound === 'exact') exact.set(info.multipv, info);
  }
  return [...any.keys()].sort((a, b) => a - b).map(k => {
    const line = exact.get(k) ?? any.get(k)!;
    return { ...line, deeperBound: (any.get(k)!.depth ?? 0) > (line.depth ?? 0) };
  });
}

/** UCI scores are from the side to move. This only changes sign (and swaps win/loss); no rescaling. */
export function fromWhite(line: Pick<InfoLine, 'score' | 'wdl' | 'bound'>, sideToMove: 'w' | 'b') {
  if (sideToMove === 'w') return { score: line.score, wdl: line.wdl, bound: line.bound };
  const flip: Record<Bound, Bound> = { exact: 'exact', lower: 'upper', upper: 'lower' };
  return {
    score: line.score && { type: line.score.type, value: line.score.value === 0 ? 0 : -line.score.value },
    wdl: line.wdl && ([line.wdl[2], line.wdl[1], line.wdl[0]] as [number, number, number]),
    bound: flip[line.bound],
  };
}

export function positionFrom(fen: string): Chess {
  return Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
}

export interface Ply { uci: string; san: string; fen: string; from: string; to: string }
/** Replays a variation, stopping at the first illegal move. `complete` is false if that happened. */
export function replay(fen: string, moves: string[]): { plies: Ply[]; complete: boolean } {
  const pos = positionFrom(fen);
  const plies: Ply[] = [];
  for (const uci of moves) {
    const parsed = parseUci(uci);
    if (!parsed || isDrop(parsed)) return { plies, complete: false };
    const move = normalizeMove(pos, parsed) as NormalMove;
    if (!pos.isLegal(move)) return { plies, complete: false };
    const san = makeSan(pos, move);
    pos.play(move);
    plies.push({ uci, san, fen: makeFen(pos.toSetup()), from: makeSquare(move.from), to: uci.slice(2, 4) || makeSquare(move.to) });
  }
  return { plies, complete: true };
}
