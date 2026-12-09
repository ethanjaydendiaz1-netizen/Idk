// Positions in which a game can be scripted to end either way, so tests can make exact results without a chess engine.
// In each, White to move has a mate in one, and also a move after which Black has a mate in one. A script chooses which side wins
// by choosing whether White mates or blunders. These are protocol fixtures: nothing here plays chess.
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeUci } from 'chessops/util';

export interface Forced { fen: string; /** White mates at once. */ mate: string; /** White blunders, then Black mates. */ blunder: [string, string] }

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** `count` different positions, found by searching random placements of two kings, two queens and two rooks. */
export function forcedGames(count: number, seed = 11): Forced[] {
  const random = rng(seed), found: Forced[] = [], seen = new Set<string>();
  while (found.length < count) {
    const squares = new Set<number>();
    while (squares.size < 6) squares.add(Math.floor(random() * 64));
    const [wk, bk, wq, bq, wr, br] = [...squares];
    const board: string[] = Array(64).fill('');
    board[wk!] = 'K'; board[bk!] = 'k'; board[wq!] = 'Q'; board[bq!] = 'q'; board[wr!] = 'R'; board[br!] = 'r';
    const rows: string[] = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = '', empty = 0;
      for (let file = 0; file < 8; file++) { const c = board[rank * 8 + file]!; if (c) { row += (empty || '') + c; empty = 0; } else empty++; }
      rows.push(row + (empty || ''));
    }
    const setup = parseFen(`${rows.join('/')} w - - 0 1`);
    if (setup.isErr) continue;
    const start = Chess.fromSetup(setup.value);
    if (start.isErr) continue; // for example, Black is in check with White to move
    const pos = start.value;
    let mate: string | undefined, blunder: [string, string] | undefined;
    for (const [from, dests] of pos.allDests()) for (const to of dests) {
      const move = { from, to };
      const next = pos.clone(); next.play(move);
      if (next.isCheckmate()) { mate ??= makeUci(move); continue; }
      if (blunder || next.isEnd()) continue;
      for (const [f2, d2] of next.allDests()) for (const t2 of d2) {
        const after = next.clone(); after.play({ from: f2, to: t2 });
        if (after.isCheckmate() && !blunder) blunder = [makeUci(move), makeUci({ from: f2, to: t2 })];
      }
    }
    const fen = makeFen(pos.toSetup());
    if (mate && blunder && !seen.has(fen)) { seen.add(fen); found.push({ fen, mate, blunder }); }
  }
  return found;
}
