// Game review: classifies every move of a finished game and explains it in plain words, from one engine evaluation per
// position. Pure: the browser runs the engine and calls this; tests call it with hand-made evaluations.
//
// Classes follow the expected-points idea chess.com describes publicly (how much of a win, as a share of one game, a move
// gives away compared with the engine's best move), with thresholds chosen here. The rules for brilliant, great and miss are
// this site's own, written out below; they are not chess.com's code, which is not public.
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { normalizeMove } from 'chessops/chess';
import { parseUci, opposite } from 'chessops/util';
import { bishopAttacks, kingAttacks, knightAttacks, pawnAttacks, rookAttacks } from 'chessops/attacks';
import type { Board } from 'chessops/board';
import type { SquareSet } from 'chessops/squareSet';
import type { Color, NormalMove, Role, Square } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import { bookDepth } from './book.ts';
import { moveAccuracy, winPercent } from './fairplay.ts';

/** One position's evaluation, from the side to move. `mate` > 0: the side to move mates in that many moves; 0: it is mated. */
export interface PositionEval {
  cp: number; mate: number | null; best: string | null;
  /** The second-best move, when the engine reported two lines; needed for "great". */
  second?: { move: string; cp: number; mate: number | null } | null;
  /** The engine's main line from here, for showing; optional. */
  pv?: string[];
}

export type MoveClass = 'brilliant' | 'great' | 'best' | 'excellent' | 'good' | 'book' | 'forced' | 'inaccuracy' | 'mistake' | 'miss' | 'blunder';
export const CLASSES: MoveClass[] = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'];
export const CLASS_INFO: Record<MoveClass, { label: string; symbol: string; text: string }> = {
  brilliant: { label: 'Brilliant', symbol: '!!', text: 'A sacrifice that works: material is offered and the engine still rates the move best or nearly best.' },
  great: { label: 'Great', symbol: '!', text: 'The only good move: the next best is much worse.' },
  best: { label: 'Best', symbol: '★', text: 'The engine’s top choice.' },
  excellent: { label: 'Excellent', symbol: '👍', text: 'Almost as good as the best move.' },
  good: { label: 'Good', symbol: '✓', text: 'A sound move, slightly weaker than the best.' },
  book: { label: 'Book', symbol: '📖', text: 'A known opening move.' },
  forced: { label: 'Forced', symbol: '→', text: 'The only legal move.' },
  inaccuracy: { label: 'Inaccuracy', symbol: '?!', text: 'A weaker move that gives some of the advantage away.' },
  mistake: { label: 'Mistake', symbol: '?', text: 'A clearly worse move.' },
  miss: { label: 'Miss', symbol: '✗', text: 'A chance (a mate, or the punishment of the opponent’s error) was missed.' },
  blunder: { label: 'Blunder', symbol: '??', text: 'A move that throws away a large part of the game.' },
};
/** Expected-points thresholds (share of one game given away). */
export const LOSS = { excellent: 0.02, good: 0.05, inaccuracy: 0.10, mistake: 0.20 } as const;

export interface ReviewedMove {
  ply: number; color: Color; uci: string; san: string; cls: MoveClass;
  /** Winning chances of the mover before (with best play) and after this move, 0–100. */
  before: number; after: number;
  /** Evaluation after the move, from White, in pawns or as mate. */
  evalAfter: { cp: number; mate: number | null };
  best: string | null; bestSan: string | null; cpLoss: number; accuracy: number | null;
  explain: string[];
}
export interface SideSummary { accuracy: number | null; acpl: number | null; counts: Record<MoveClass, number> }
export interface Review {
  opening: string | null; bookPlies: number; moves: ReviewedMove[];
  white: SideSummary; black: SideSummary;
  /** Evaluation of each position from White (cp, capped at ±1000; mates at ±1000), for the graph. */
  graph: number[];
}

const MATE_CP = 10_000, CAP = 1000;
/** A score from the side to move as centipawns; mates are large and ordered by distance. */
export function toCp(e: Pick<PositionEval, 'cp' | 'mate'>): number {
  if (e.mate === null) return e.cp;
  if (e.mate === 0) return -MATE_CP;
  return e.mate > 0 ? MATE_CP - e.mate * 10 : -MATE_CP - e.mate * 10;
}
const VALUE: Record<Role, number> = { pawn: 100, knight: 300, bishop: 300, rook: 500, queen: 900, king: 20_000 };
const NAME: Record<Role, string> = { pawn: 'pawn', knight: 'knight', bishop: 'bishop', rook: 'rook', queen: 'queen', king: 'king' };

function attackersOf(b: Board, sq: Square, by: Color, occ: SquareSet): SquareSet {
  const own = b[by];
  return pawnAttacks(opposite(by), sq).intersect(b.pawn)
    .union(knightAttacks(sq).intersect(b.knight))
    .union(bishopAttacks(sq, occ).intersect(b.bishop.union(b.queen)))
    .union(rookAttacks(sq, occ).intersect(b.rook.union(b.queen)))
    .union(kingAttacks(sq).intersect(b.king))
    .intersect(own).intersect(occ);
}

/**
 * Static exchange evaluation: what `by` wins, in centipawns, by starting a capture sequence on `sq`, each side recapturing
 * with its least valuable piece and free to stop. Pins and checks are ignored, so it is an estimate.
 */
export function see(b: Board, sq: Square, by: Color): number {
  const target = b.get(sq);
  if (!target || target.color === by) return 0;
  let occ = b.occupied;
  const gains: number[] = [];
  let side = by, onSquare = VALUE[target.role];
  for (let d = 0; d < 32; d++) {
    const att = attackersOf(b, sq, side, occ);
    if (att.isEmpty()) break;
    let from: Square | undefined, role: Role | undefined;
    for (const r of ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'] as Role[]) {
      const s = att.intersect(b[r]).first();
      if (s !== undefined) { from = s; role = r; break; }
    }
    // A king may only take last: if the square is still defended, it cannot capture.
    if (role === 'king' && attackersOf(b, sq, opposite(side), occ.without(from!)).nonEmpty()) break;
    gains.push(onSquare);
    onSquare = VALUE[role!];
    occ = occ.without(from!);
    side = opposite(side);
  }
  // Each side stops when continuing would lose: fold from the end.
  let v = 0;
  for (let i = gains.length - 1; i >= 0; i--) v = Math.max(0, gains[i]! - v);
  return v;
}

/** The pieces of `color` (knight or bigger, plus a pawn when nothing guards it) that the other side can win, with the gain. */
function hanging(b: Board, color: Color): Map<Square, number> {
  const out = new Map<Square, number>();
  for (const sq of b[color].diff(b.king)) {
    const g = see(b, sq, opposite(color));
    if (g >= 200 || (g >= 100 && b.getRole(sq) === 'pawn')) out.set(sq, g);
  }
  return out;
}

/** An evaluation from White's side in words: +1.2, or "Black mates in 3". */
export const evalText = (cp: number, mate: number | null) => mate !== null ? (mate === 0 ? 'mate' : `${mate > 0 ? 'White' : 'Black'} mates in ${Math.abs(mate)}`) : `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(1)}`;
const fmt = evalText;
const sideName = (c: Color) => (c === 'white' ? 'White' : 'Black');

/** Reviews a game. `evals` has one entry per position, from the start to after the last move (length moves + 1). */
export function reviewGame(startFen: string, moves: string[], evals: PositionEval[], opts: { twoLines?: boolean } = {}): Review {
  if (evals.length !== moves.length + 1) throw new Error(`need ${moves.length + 1} evaluations, got ${evals.length}`);
  const pos = Chess.fromSetup(parseFen(startFen).unwrap()).unwrap();
  const book = bookDepth(moves, startFen);
  const out: ReviewedMove[] = [];
  const graph: number[] = [];
  const whiteCp = (i: number, color: Color) => (color === 'white' ? 1 : -1) * toCp(evals[i]!);
  graph.push(Math.max(-CAP, Math.min(CAP, whiteCp(0, pos.turn))));
  for (let i = 0; i < moves.length; i++) {
    const mover = pos.turn, e = evals[i]!, next = evals[i + 1]!;
    const raw = parseUci(moves[i]!) as NormalMove | undefined;
    const move = raw && (normalizeMove(pos, raw) as NormalMove);
    if (!move || !pos.isLegal(move)) throw new Error(`illegal move ${moves[i]} at ply ${i}`);
    const san = makeSan(pos, move);
    let legal = 0;
    for (const [, d] of pos.allDests()) legal += d.size();
    const sanOf = (u: string | null | undefined) => { if (!u) return null; const m = parseUci(u); const n = m && normalizeMove(pos, m); return n && pos.isLegal(n) ? makeSan(pos, n) : null; };
    const bestSan = sanOf(e.best), secondSan = sanOf(e.second?.move);
    const boardBefore = pos.board.clone();
    const hangBefore = hanging(boardBefore, mover);
    const threatsBefore = hanging(boardBefore, opposite(mover));
    const moved = pos.board.get(move.from)!;
    const castle = moved.role === 'king' && pos.board.get(move.to)?.color === mover;
    const target = pos.board.get(move.to);
    const captured = castle ? undefined : target ?? (moved.role === 'pawn' && move.from % 8 !== move.to % 8 ? { role: 'pawn' as Role, color: opposite(mover) } : undefined);
    pos.play(move);
    const mated = pos.isCheckmate();
    const before = winPercent(toCp(e)), after = winPercent(-toCp(next));
    const loss = Math.max(0, before - after) / 100;
    const cpLoss = Math.max(0, Math.min(CAP, toCp(e)) - Math.max(-CAP, Math.min(CAP, -toCp(next))));
    const isBest = moves[i] === e.best || mated;

    // Pieces newly left en prise by this move, and new threats against the opponent.
    const hangAfter = hanging(pos.board, mover), threatsAfter = hanging(pos.board, opposite(mover));
    const newlyHanging = [...hangAfter].filter(([sq]) => !hangBefore.has(sq) || sq === move.to);
    const sacrifice = newlyHanging.some(([sq, g]) => g >= 200 && VALUE[pos.board.getRole(sq)!] >= 300);
    const newThreats = [...threatsAfter].filter(([sq]) => !threatsBefore.has(sq));

    let cls: MoveClass;
    if (legal === 1) cls = 'forced';
    else if (i < book.plies) cls = 'book';
    else if (isBest || loss <= 0.0001) cls = 'best';
    else if (loss < LOSS.excellent) cls = 'excellent';
    else if (loss < LOSS.good) cls = 'good';
    else if (loss < LOSS.inaccuracy) cls = 'inaccuracy';
    else if (loss < LOSS.mistake) cls = 'mistake';
    else cls = 'blunder';
    const prev = out[i - 1];
    const prevMove = prev ? (parseUci(prev.uci) as NormalMove | undefined) : undefined;
    const recapture = !!captured && !!prevMove && prevMove.to === move.to;
    if ((cls === 'best' || cls === 'excellent') && sacrifice && after >= 45 && before <= 97 && !mated) cls = 'brilliant';
    else if (cls === 'best' && opts.twoLines && e.second && !recapture && before >= 30
      && before - winPercent(toCp(e.second)) >= 15) cls = 'great';
    const hadMate = e.mate !== null && e.mate > 0, keepsMate = mated || (next.mate !== null && next.mate < 0) || next.mate === 0;
    if (hadMate && !keepsMate && cls !== 'forced' && cls !== 'book') cls = 'miss';
    else if ((cls === 'mistake' || cls === 'blunder') && prev && ['mistake', 'blunder', 'miss'].includes(prev.cls) && before >= 60) cls = 'miss';

    // Plain-words explanation.
    const say: string[] = [];
    const sq = (s: Square) => makeSquare(s);
    if (cls === 'book') say.push(book.name ? `A known move in the ${book.name}.` : 'A known opening move.');
    if (cls === 'forced') say.push('The only legal move.');
    if (move.promotion) say.push(`Promotes the pawn to a ${NAME[move.promotion]}.`);
    if (castle) say.push(`Castles ${move.to % 8 > move.from % 8 ? 'kingside' : 'queenside'}, tucking the king away and bringing a rook toward the centre.`);
    else if (captured) say.push(`Takes the ${NAME[captured.role]} on ${sq(move.to)}${recapture ? ', recapturing' : ''}.`);
    else if (i < 24 && (moved.role === 'knight' || moved.role === 'bishop') && Math.floor(move.from / 8) === (mover === 'white' ? 0 : 7)) say.push(`Develops the ${NAME[moved.role]}.`);
    else if (moved.role === 'pawn' && i < 16 && [3, 4].includes(move.to % 8) && !captured) say.push('Claims space in the centre.');
    if (mated) say.push('Checkmate.');
    else if (pos.isCheck()) say.push('Gives check.');
    for (const [s] of newThreats.slice(0, 2)) say.push(`Attacks the ${NAME[pos.board.getRole(s)!]} on ${sq(s)}.`);
    if (cls === 'brilliant') {
      const [s] = newlyHanging.find(([x, g]) => g >= 200 && VALUE[pos.board.getRole(x)!] >= 300)!;
      say.push(`Offers the ${NAME[pos.board.getRole(s)!]} on ${sq(s)}, and the engine finds it works.`);
    } else if (newlyHanging.length && cls !== 'best' && cls !== 'book' && cls !== 'forced') {
      const [s, g] = newlyHanging.sort((a, b) => b[1] - a[1])[0]!;
      say.push(`Leaves the ${NAME[pos.board.getRole(s)!]} on ${sq(s)} where ${sideName(opposite(mover))} can win ${g >= 800 ? 'a queen’s worth' : g >= 450 ? 'a rook’s worth' : g >= 250 ? 'a piece' : 'a pawn'}.`);
    }
    if (cls === 'great') say.push(`The only good move: the next best${secondSan ? `, ${secondSan},` : ''} is much worse.`);
    if (hadMate && !keepsMate) say.push(`Missed mate in ${e.mate}${bestSan ? ` starting with ${bestSan}` : ''}.`);
    else if (next.mate !== null && next.mate > 0 && !mated) say.push(`Allows ${sideName(opposite(mover))} to mate in ${next.mate}.`);
    else if (cls === 'miss') say.push(`Missed the chance to punish ${sideName(opposite(mover))}’s error${bestSan ? ` with ${bestSan}` : ''}.`);
    if (['excellent', 'good', 'inaccuracy', 'mistake', 'blunder', 'miss'].includes(cls) && bestSan) {
      const sg = mover === 'white' ? 1 : -1;
      const was = fmt(e.cp * sg, e.mate === null ? null : sg * e.mate), now = fmt(-next.cp * sg, next.mate === null ? null : -sg * next.mate);
      say.push(cls === 'excellent' || cls === 'good' ? `${bestSan} was a little stronger.` : `${bestSan} was better: the evaluation goes from ${was} to ${now} (from White’s side).`);
    }
    if (cls === 'best' && !mated && !say.some(x => x.startsWith('Offers'))) say.push(`The engine’s top choice${before >= 90 ? ', keeping a winning position' : before <= 10 ? ', though the position is lost' : ''}.`);
    if (!say.length) say.push(CLASS_INFO[cls].text);

    // From White: a mated side to move (mate 0) means the other side won.
    // A finished mate shows as ±1000 (no "mate in"); otherwise mates keep their distance, signed from White.
    const whiteAfter = { cp: Math.max(-CAP, Math.min(CAP, (pos.turn === 'white' ? 1 : -1) * toCp(next))),
      mate: next.mate === null || next.mate === 0 ? null : (pos.turn === 'white' ? next.mate : -next.mate) };
    out.push({ ply: i, color: mover, uci: moves[i]!, san, cls, before, after, evalAfter: whiteAfter, best: e.best, bestSan, cpLoss,
      accuracy: cls === 'forced' || cls === 'book' ? null : moveAccuracy(before, after), explain: say });
    graph.push(whiteAfter.mate !== null ? (whiteAfter.mate > 0 ? CAP : -CAP) : whiteAfter.cp);
  }
  const summary = (c: Color): SideSummary => {
    const mine = out.filter(m => m.color === c);
    const counts = Object.fromEntries(CLASSES.map(k => [k, mine.filter(m => m.cls === k).length])) as Record<MoveClass, number>;
    const scored = mine.filter(m => m.accuracy !== null);
    return { counts, accuracy: scored.length ? Math.round(scored.reduce((s, m) => s + m.accuracy!, 0) / scored.length * 10) / 10 : null,
      acpl: scored.length ? Math.round(scored.reduce((s, m) => s + m.cpLoss, 0) / scored.length) : null };
  };
  return { opening: book.name, bookPlies: book.plies, moves: out, white: summary('white'), black: summary('black'), graph };
}

/** The evaluation of a finished position (no legal moves), without an engine. */
export function terminalEval(pos: Chess): PositionEval | null {
  if (pos.isCheckmate()) return { cp: -MATE_CP, mate: 0, best: null };
  if (pos.isStalemate() || pos.isInsufficientMaterial()) return { cp: 0, mate: null, best: null };
  return null;
}
