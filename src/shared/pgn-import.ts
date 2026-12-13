// Reads one game from PGN text, for review. Only standard chess and Chess960 are accepted, because review covers only those.
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeFen } from 'chessops/fen';
import { makeUci } from 'chessops/util';

export interface ImportedGame { startFen: string; moves: string[]; white: string; black: string; result: string | null; chess960: boolean }

/** The size limit keeps a paste from freezing the page; a long game is well under it. */
export const MAX_PGN_CHARS = 100_000;

export function importPgn(text: string): { game: ImportedGame } | { error: string } {
  if (!text.trim()) return { error: 'Paste a game in PGN first.' };
  if (text.length > MAX_PGN_CHARS) return { error: `That text is too long (over ${MAX_PGN_CHARS.toLocaleString('en')} characters). Paste one game.` };
  const games = parsePgn(text);
  const g = games.find(x => x.moves.children.length > 0) ?? games[0];
  if (!g) return { error: 'No game was found in that text.' };
  const variant = (g.headers.get('Variant') ?? 'Standard').toLowerCase();
  const chess960 = variant === 'chess960' || variant === 'fischerandom' || variant === 'fischer random';
  if (!chess960 && variant !== 'standard' && variant !== 'from position') return { error: `Review covers ordinary chess and Chess960, not ${g.headers.get('Variant')}.` };
  const start = startingPosition(g.headers);
  if (start.isErr) return { error: 'The FEN in that game is not a legal position.' };
  const pos = start.value;
  const startFen = makeFen(pos.toSetup());
  const moves: string[] = [];
  let ply = 0;
  for (const node of g.moves.mainline()) {
    ply++;
    const m = parseSan(pos, node.san);
    if (!m || !('from' in m)) return { error: `Move ${Math.ceil(ply / 2)}${ply % 2 ? '.' : '...'} ${node.san} is not legal in that position.` };
    const target = pos.board.get(m.to);
    const castles = !chess960 && pos.board.get(m.from)?.role === 'king' && target?.role === 'rook' && target.color === pos.turn;
    moves.push(castles ? makeUci({ from: m.from, to: m.to > m.from ? m.from + 2 : m.from - 2 }) : makeUci(m));
    pos.play(m);
  }
  if (!moves.length) return { error: 'That game has no moves to review.' };
  const name = (k: string, d: string) => { const v = g.headers.get(k)?.trim(); return v && v !== '?' ? v.slice(0, 60) : d; };
  const r = g.headers.get('Result');
  return { game: { startFen, moves, white: name('White', 'White'), black: name('Black', 'Black'), result: r && r !== '*' ? r : null, chess960 } };
}
