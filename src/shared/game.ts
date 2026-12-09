// Rules for engine games, used by the worker that plays them and by the server that checks them.
// No SAN here: it costs far more CPU than legality, so PGN is written in the browser.
import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { isDrop, isNormal } from 'chessops/types';
import { makeUci, parseUci, squareFile, squareRank } from 'chessops/util';

export const MAX_PLIES = 400;
export type GameResult = '1-0' | '0-1' | '1/2-1/2';
export type Termination = 'checkmate' | 'stalemate' | 'insufficient_material' | 'threefold_repetition' | 'fifty_moves' | 'max_plies';
export interface Ending { result: GameResult; termination: Termination }

export class GameState {
  private pos: Chess;
  private seen = new Map<string, number>();
  readonly moves: string[] = [];

  constructor(startFen: string, private maxPlies = MAX_PLIES) {
    this.pos = Chess.fromSetup(parseFen(startFen).unwrap()).unwrap();
    this.count();
  }

  get fen() { return makeFen(this.pos.toSetup()); }
  get turn() { return this.pos.turn; }

  /** Same board, side to move, castling rights and (only if capturable) en passant square. */
  private key() { return this.fen.split(' ', 4).join(' '); }
  private count() { const k = this.key(); this.seen.set(k, (this.seen.get(k) ?? 0) + 1); }

  /** Plays one UCI move and returns it in canonical form, or null if it is not legal or the game is over. */
  play(uci: string): string | null {
    if (this.ending()) return null;
    const parsed = parseUci(uci);
    if (!parsed || isDrop(parsed)) return null;
    const move = normalizeMove(this.pos, parsed);
    if (!isNormal(move) || !this.pos.isLegal(move)) return null;
    // Castling is always written e1g1 style, so one game cannot be spelled two ways.
    const castles = this.pos.board.getRole(move.from) === 'king' && this.pos.board[this.pos.turn].has(move.to);
    const canonical = castles ? makeUci({ from: move.from, to: squareRank(move.from) * 8 + (squareFile(move.to) > squareFile(move.from) ? 6 : 2) }) : makeUci(move);
    this.pos.play(move);
    this.moves.push(canonical);
    this.count();
    return canonical;
  }

  /** Every legal move in canonical UCI (castling as e1g1), sorted, so a random choice among them is the same everywhere. */
  legalMoves(): string[] {
    const out: string[] = [];
    for (const [from, dests] of this.pos.allDests()) for (const to of dests) {
      const pawn = this.pos.board.getRole(from) === 'pawn';
      const castles = this.pos.board.getRole(from) === 'king' && this.pos.board[this.pos.turn].has(to);
      const target = castles ? squareRank(from) * 8 + (squareFile(to) > squareFile(from) ? 6 : 2) : to;
      const base = makeUci({ from, to: target });
      if (pawn && (squareRank(to) === 0 || squareRank(to) === 7)) for (const p of ['q', 'r', 'b', 'n']) out.push(base + p);
      else out.push(base);
    }
    return out.sort();
  }

  /** Draws by repetition and the fifty-move rule are applied automatically, as in engine matches. */
  ending(): Ending | null {
    const draw = (termination: Termination): Ending => ({ result: '1/2-1/2', termination });
    if (!this.pos.hasDests()) return this.pos.isCheck() ? { result: this.pos.turn === 'white' ? '0-1' : '1-0', termination: 'checkmate' } : draw('stalemate');
    if (this.pos.isInsufficientMaterial()) return draw('insufficient_material');
    if (this.pos.halfmoves >= 100) return draw('fifty_moves');
    if ((this.seen.get(this.key()) ?? 0) >= 3) return draw('threefold_repetition');
    if (this.moves.length >= this.maxPlies) return draw('max_plies');
    return null;
  }
}

export interface GameSetup { startFen: string; openingMoves: string[]; maxPlies: number }

/** Replays a finished game from its start. The result comes from the moves; nothing a worker claims is used. */
export function checkGame(setup: GameSetup, moves: string[]): { ok: false; reason: string } | { ok: true; ending: Ending; all: string[] } {
  const game = new GameState(setup.startFen, setup.maxPlies);
  for (const m of setup.openingMoves) if (!game.play(m)) return { ok: false, reason: 'the opening is not playable' };
  for (let i = 0; i < moves.length; i++) {
    if (game.ending()) return { ok: false, reason: `moves continue after the game had ended (at move ${i + 1})` };
    if (!game.play(moves[i]!)) return { ok: false, reason: `move ${i + 1} (${moves[i]}) is not legal` };
  }
  const ending = game.ending();
  return ending ? { ok: true, ending, all: game.moves } : { ok: false, reason: 'the game is not finished' };
}
