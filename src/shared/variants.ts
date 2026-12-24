// Rules for every game mode of the Play page, shared by the browser (local games, bots) and the server (online games, where every
// move is checked here before it is stored). Nine variants come from chessops; fog of war is implemented in this file, because it is
// not a chess position in the usual sense: there is no check, kings can be captured, and each side sees only part of the board.
import { attacks } from 'chessops/attacks';
import { makeSan } from 'chessops/san';
import { makeFen, parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import type { Setup } from 'chessops/setup';
import type { Color, Role, Rules, Square } from 'chessops/types';
import { makeSquare, opposite, parseSquare, parseUci, squareFile, squareRank } from 'chessops/util';
import { normalizeMove, type Position, setupPosition } from 'chessops/variant';

export type VariantId = 'standard' | 'chess960' | 'kingofthehill' | 'threecheck' | 'atomic' | 'antichess' | 'horde' | 'racingkings' | 'crazyhouse' | 'fog';
export interface Variant { id: VariantId; name: string; short: string; rules: Rules | null; description: string }

export const VARIANTS: Variant[] = [
  { id: 'standard', name: 'Standard', short: 'Chess', rules: 'chess', description: 'Ordinary chess.' },
  { id: 'chess960', name: 'Chess960', short: '960', rules: 'chess', description: 'The back rank is shuffled (one of 960 starting positions); castling still puts king and rook on their usual squares.' },
  { id: 'kingofthehill', name: 'King of the Hill', short: 'KotH', rules: 'kingofthehill', description: 'Ordinary chess, but bringing your king to one of the four centre squares also wins.' },
  { id: 'threecheck', name: 'Three-check', short: '3+', rules: '3check', description: 'Give check three times to win.' },
  { id: 'atomic', name: 'Atomic', short: 'Atom', rules: 'atomic', description: 'Every capture explodes, removing all pieces next to it except pawns. Blow up the king to win.' },
  { id: 'antichess', name: 'Antichess', short: 'Anti', rules: 'antichess', description: 'Captures are forced. Lose all your pieces (or be stalemated) to win; the king is an ordinary piece.' },
  { id: 'horde', name: 'Horde', short: 'Horde', rules: 'horde', description: 'White has 36 pawns and no king; Black must capture them all, White must checkmate.' },
  { id: 'racingkings', name: 'Racing Kings', short: 'Race', rules: 'racingkings', description: 'Race your king to the eighth rank. Nobody may give check.' },
  { id: 'crazyhouse', name: 'Crazyhouse', short: 'ZH', rules: 'crazyhouse', description: 'Captured pieces change sides and can be dropped back onto the board as a move.' },
  { id: 'fog', name: 'Fog of war', short: 'Fog', rules: null, description: 'You see only the squares your pieces can move to. There is no check: capture the king to win.' },
];
export const variantOf = (id: string) => VARIANTS.find(v => v.id === id) ?? null;

export interface GameEnd { result: '1-0' | '0-1' | '1/2-1/2'; reason: string }
export const MAX_GAME_PLIES = 600;
const STANDARD_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** The Chess960 starting position with this number (0–959, Scharnagl numbering; 518 is the ordinary start). */
export function chess960Fen(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 959) throw new Error('Chess960 positions are numbered 0 to 959.');
  const rank: (string | null)[] = Array(8).fill(null);
  const free = () => rank.flatMap((p, i) => (p ? [] : [i]));
  rank[[1, 3, 5, 7][n % 4]!] = 'b'; n = Math.floor(n / 4);
  rank[[0, 2, 4, 6][n % 4]!] = 'b'; n = Math.floor(n / 4);
  rank[free()[n % 6]!] = 'q'; n = Math.floor(n / 6);
  const knights = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [1, 3], [1, 4], [2, 3], [2, 4], [3, 4]][n]!;
  const f = free(); rank[f[knights[0]!]!] = 'n'; rank[f[knights[1]!]!] = 'n';
  const [r1, k, r2] = free(); rank[r1!] = 'r'; rank[k!] = 'k'; rank[r2!] = 'r';
  const back = rank.join('');
  const files = 'ABCDEFGH';
  const castling = `${files[r2!]}${files[r1!]}${files[r2!]!.toLowerCase()}${files[r1!]!.toLowerCase()}`;
  return `${back}/pppppppp/8/8/8/8/PPPPPPPP/${back.toUpperCase()} w ${castling} - 0 1`;
}

/** The position a game starts from. `n960` picks the Chess960 position (random if absent). */
export function startFen(v: VariantId, n960?: number): string {
  if (v === 'chess960') return chess960Fen(n960 ?? Math.floor(Math.random() * 960));
  if (v === 'fog' || v === 'standard' || v === 'kingofthehill' || v === 'atomic') return STANDARD_FEN;
  if (v === 'threecheck') return 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 3+3 0 1';
  if (v === 'antichess') return 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1';
  if (v === 'horde') return 'rnbqkbnr/pppppppp/8/1PP2PP1/PPPPPPPP/PPPPPPPP/PPPPPPPP/PPPPPPPP w kq - 0 1';
  if (v === 'racingkings') return '8/8/8/8/8/8/krbnNBRK/qrbnNBRQ w - - 0 1';
  return 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR[] w KQkq - 0 1'; // crazyhouse
}

function position(v: Variant, fen: string): Position | null {
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const pos = setupPosition(v.rules!, setup.value);
  return pos.isOk ? pos.value : null;
}

const ROLES: Role[] = ['queen', 'rook', 'bishop', 'knight'];
const ROLE_CHAR: Record<Role, string> = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };

/** Every legal move in UCI: e2e4, e7e8q, P@e4 for a drop. Castling is king to destination (e1g1), except in Chess960 (king to rook). */
export function legalMoves(id: VariantId, fen: string): string[] {
  const v = variantOf(id);
  if (!v) return [];
  if (!v.rules) return fogMoves(fen);
  const pos = position(v, fen);
  if (!pos || pos.isEnd()) return [];
  const out: string[] = [];
  const ctx = pos.ctx();
  for (const [from, dests] of pos.allDests(ctx)) {
    const piece = pos.board.get(from)!;
    for (const to of dests) {
      const own = pos.board.get(to);
      if (piece.role === 'king' && own && own.color === piece.color && own.role === 'rook') {
        // Castling is stored by chessops as king takes own rook.
        out.push(id === 'chess960' ? `${makeSquare(from)}${makeSquare(to)}` : `${makeSquare(from)}${makeSquare(to > from ? from + 2 : from - 2)}`);
      } else if (piece.role === 'pawn' && (squareRank(to) === 0 || squareRank(to) === 7)) {
        for (const r of [...ROLES, ...(id === 'antichess' ? ['king' as Role] : [])]) out.push(`${makeSquare(from)}${makeSquare(to)}${ROLE_CHAR[r]}`);
      } else out.push(`${makeSquare(from)}${makeSquare(to)}`);
    }
  }
  if (pos.pockets) {
    const side = pos.pockets[pos.turn];
    for (const role of ['pawn', 'knight', 'bishop', 'rook', 'queen'] as Role[]) {
      if (!side[role]) continue;
      for (const to of pos.dropDests(ctx)) {
        const m = { role, to };
        if (pos.isLegal(m, ctx)) out.push(`${ROLE_CHAR[role].toUpperCase()}@${makeSquare(to)}`);
      }
    }
  }
  return out;
}

/** Plays a move; returns the new FEN, or null if it is not legal. */
export function play(id: VariantId, fen: string, uci: string): string | null {
  const v = variantOf(id);
  if (!v) return null;
  if (!v.rules) return fogPlay(fen, uci);
  if (!legalMoves(id, fen).includes(uci)) return null;
  const pos = position(v, fen)!;
  const move = parseUci(uci);
  if (!move) return null;
  pos.play(normalizeMove(pos, move));
  return makeFen(pos.toSetup());
}

/** The square of the king that is in check, if the mode has check. */
export function checkSquare(id: VariantId, fen: string): string | null {
  const v = variantOf(id);
  const pos = v?.rules ? position(v, fen) : null;
  if (!pos || !pos.isCheck()) return null;
  const king = pos.board.kingOf(pos.turn);
  return king === undefined ? null : makeSquare(king);
}

/**
 * The moves of a game in the notation players read ("Nf3"). A move that is not known (hidden by fog) stays null, and in fog,
 * where the usual notation would give away what the fog hides, moves stay as squares.
 */
export function sanMoves(id: VariantId, start: string, moves: (string | null)[]): (string | null)[] {
  const v = variantOf(id);
  const pos = v?.rules ? position(v, start) : null;
  if (!pos) return moves;
  const out: (string | null)[] = [];
  for (const m of moves) {
    const move = m ? parseUci(m) : undefined;
    if (!move || !pos.isLegal(normalizeMove(pos, move))) return [...out, ...moves.slice(out.length)];
    const legal = normalizeMove(pos, move);
    out.push(makeSan(pos, legal).replace(/^@/, 'P@'));
    pos.play(legal);
  }
  return out;
}

/** What each side has taken, most valuable first, and who is ahead by the usual values. Only for modes that start with the ordinary set. */
export function captured(id: VariantId, fen: string): { byWhite: string[]; byBlack: string[]; lead: number } | null {
  if (id !== 'standard' && id !== 'chess960' && id !== 'kingofthehill' && id !== 'threecheck') return null;
  const FULL: Record<string, number> = { q: 1, r: 2, b: 2, n: 2, p: 8 }, VALUE: Record<string, number> = { q: 9, r: 5, b: 3, n: 3, p: 1 };
  const board = fen.split(' ')[0]!;
  const count = (c: string) => board.split(c).length - 1;
  // A promoted pawn is a pawn missing, not a pawn taken: extra pieces of a kind are set against the missing pawns.
  const missing = (letter: (k: string) => string) => {
    const extra = ['q', 'r', 'b', 'n'].reduce((n, k) => n + Math.max(0, count(letter(k)) - FULL[k]!), 0);
    return ['q', 'r', 'b', 'n', 'p'].flatMap(k => Array<string>(Math.max(0, FULL[k]! - count(letter(k)) - (k === 'p' ? extra : 0))).fill(letter(k)));
  };
  const worth = (letter: (k: string) => string) => Object.entries(VALUE).reduce((n, [k, v]) => n + v * count(letter(k)), 0);
  return { byWhite: missing(k => k), byBlack: missing(k => k.toUpperCase()), lead: worth(k => k.toUpperCase()) - worth(k => k) };
}

const repetitionKey = (fen: string) => fen.split(' ').slice(0, 4).join(' ');

/**
 * Whether the game is over after `fens` (every position from the start, the last being the current one): checkmate, stalemate,
 * the variant's own win, insufficient material, threefold repetition, the 50-move rule, or the ply limit.
 */
export function gameEnd(id: VariantId, fens: string[]): GameEnd | null {
  const v = variantOf(id);
  const fen = fens[fens.length - 1];
  if (!v || !fen) return null;
  if (!v.rules) return fogEnd(fen, fens.length - 1);
  const pos = position(v, fen);
  if (!pos) return { result: '1/2-1/2', reason: 'invalid position' };
  const outcome = pos.outcome();
  if (outcome) {
    const result = outcome.winner === 'white' ? '1-0' : outcome.winner === 'black' ? '0-1' : '1/2-1/2';
    const reason = pos.isVariantEnd() ? ({ kingofthehill: 'king reached the hill', threecheck: 'third check', atomic: 'king exploded', antichess: 'no pieces left',
      horde: 'horde destroyed', racingkings: 'king reached the eighth rank', standard: 'variant end', chess960: 'variant end', crazyhouse: 'variant end', fog: 'variant end' } as const)[id]
      : pos.isCheckmate() ? 'checkmate' : pos.isStalemate() ? (id === 'antichess' ? 'stalemate (wins in antichess)' : 'stalemate') : 'insufficient material';
    return { result, reason };
  }
  const key = repetitionKey(fen);
  if (fens.filter(f => repetitionKey(f) === key).length >= 3) return { result: '1/2-1/2', reason: 'threefold repetition' };
  if (pos.halfmoves >= 100) return { result: '1/2-1/2', reason: 'fifty-move rule' };
  if (fens.length - 1 >= MAX_GAME_PLIES) return { result: '1/2-1/2', reason: 'move limit' };
  return null;
}

export const sideToMove = (fen: string): Color => (fen.split(' ')[1] === 'b' ? 'black' : 'white');

// ---------------------------------------------------------------- fog of war

function fogSetup(fen: string): Setup | null { const s = parseFen(fen); return s.isOk ? s.value : null; }

/** Pseudo-legal destinations of the pieces of `color` (as if it were that side's turn): no check rules at all. */
function fogDestinations(s: Setup, color: Color): { from: Square; to: Square; promo: boolean }[] {
  const out: { from: Square; to: Square; promo: boolean }[] = [];
  const own = s.board[color], enemy = s.board[opposite(color)], occ = s.board.occupied;
  for (const from of own) {
    const piece = s.board.get(from)!;
    if (piece.role === 'pawn') {
      const dir = color === 'white' ? 8 : -8, startRank = color === 'white' ? 1 : 6, lastRank = color === 'white' ? 7 : 0;
      const one = from + dir;
      if (one >= 0 && one < 64 && !occ.has(one)) {
        out.push({ from, to: one, promo: squareRank(one) === lastRank });
        const two = one + dir;
        if (squareRank(from) === startRank && !occ.has(two)) out.push({ from, to: two, promo: false });
      }
      for (const to of attacks(piece, from, occ)) if (enemy.has(to) || (s.epSquare === to && s.turn === color)) out.push({ from, to, promo: squareRank(to) === lastRank });
      continue;
    }
    for (const to of attacks(piece, from, occ)) if (!own.has(to)) out.push({ from, to, promo: false });
    if (piece.role === 'king') {
      // Castling without the check rules: rights on the rook's square, the squares between empty.
      for (const rook of s.castlingRights.intersect(own)) {
        if (squareRank(rook) !== squareRank(from)) continue;
        const kingTo = rook > from ? from + 2 : from - 2, step = rook > from ? 1 : -1;
        let clear = true;
        for (let q = from + step; q !== rook; q += step) if (occ.has(q)) clear = false;
        if (clear) out.push({ from, to: kingTo, promo: false });
      }
    }
  }
  return out;
}

export function fogMoves(fen: string): string[] {
  const s = fogSetup(fen);
  if (!s || fogEnd(fen, 0)) return [];
  return fogDestinations(s, s.turn).flatMap(m => m.promo ? ROLES.map(r => `${makeSquare(m.from)}${makeSquare(m.to)}${ROLE_CHAR[r]}`) : [`${makeSquare(m.from)}${makeSquare(m.to)}`]);
}

export function fogPlay(fen: string, uci: string): string | null {
  const s = fogSetup(fen);
  if (!s || !fogMoves(fen).includes(uci)) return null;
  const from = parseSquare(uci.slice(0, 2))!, to = parseSquare(uci.slice(2, 4))!;
  const piece = s.board.take(from)!;
  const captured = s.board.take(to);
  let ep: Square | undefined;
  if (piece.role === 'pawn') {
    if (to === s.epSquare && !captured) s.board.take(to + (piece.color === 'white' ? -8 : 8));
    if (Math.abs(to - from) === 16) ep = (from + to) / 2;
  }
  if (piece.role === 'king' && Math.abs(to - from) === 2) {
    const rook = [...s.castlingRights.intersect(s.board[piece.color])].find(r => squareRank(r) === squareRank(from) && (to > from ? r > from : r < from));
    if (rook !== undefined) { const r = s.board.take(rook)!; s.board.set(to > from ? to - 1 : to + 1, r); }
  }
  const promo = uci[4] ? ({ q: 'queen', r: 'rook', b: 'bishop', n: 'knight' } as const)[uci[4] as 'q'] : undefined;
  s.board.set(to, promo ? { role: promo, color: piece.color } : piece);
  let rights = s.castlingRights.without(from).without(to);
  if (piece.role === 'king') rights = rights.diff(SquareSet.backrank(piece.color));
  const next: Setup = { ...s, castlingRights: rights, epSquare: ep, turn: opposite(s.turn),
    halfmoves: piece.role === 'pawn' || captured ? 0 : s.halfmoves + 1, fullmoves: s.turn === 'black' ? s.fullmoves + 1 : s.fullmoves };
  return makeFen(next);
}

export function fogEnd(fen: string, plies: number): GameEnd | null {
  const s = fogSetup(fen);
  if (!s) return { result: '1/2-1/2', reason: 'invalid position' };
  const kings = s.board.king;
  if (!kings.intersects(s.board.white)) return { result: '0-1', reason: 'king captured' };
  if (!kings.intersects(s.board.black)) return { result: '1-0', reason: 'king captured' };
  if (s.halfmoves >= 100) return { result: '1/2-1/2', reason: 'fifty-move rule' };
  if (plies >= MAX_GAME_PLIES) return { result: '1/2-1/2', reason: 'move limit' };
  if (fogDestinations(s, s.turn).length === 0) return { result: '1/2-1/2', reason: 'no moves' };
  return null;
}

/** What `color` sees: its own pieces and every square they could move to. Hidden enemy pieces are removed from the FEN. */
export function fogView(fen: string, color: Color): { fen: string; visible: string[] } {
  const s = fogSetup(fen);
  if (!s) return { fen, visible: [] };
  let seen = s.board[color];
  for (const m of fogDestinations({ ...s, turn: color }, color)) seen = seen.with(m.to);
  // A pawn also sees the square in front of it even when blocked, so a blocking piece is never invisible.
  for (const p of s.board.pawn.intersect(s.board[color])) { const f = p + (color === 'white' ? 8 : -8); if (f >= 0 && f < 64) seen = seen.with(f); }
  const board = s.board.clone();
  for (const sq of board[opposite(color)]) if (!seen.has(sq)) board.take(sq);
  // Castling rights and the en passant square of the other side would leak where pieces are, so only one's own are shown.
  const rights = s.castlingRights.intersect(SquareSet.backrank(color));
  const visible = [...seen].map(makeSquare);
  return { fen: makeFen({ ...s, board, castlingRights: rights, epSquare: s.turn === color ? s.epSquare : undefined }), visible };
}

export { squareFile, squareRank };
