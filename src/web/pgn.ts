// PGN is written in the browser from the stored moves, which keeps the slow notation step off the server.
import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { isNormal } from 'chessops/types';
import { parseUci } from 'chessops/util';
import { START_FEN } from '../shared/openings.ts';

export interface Step { san: string; fen: string; from: string; to: string; number: number; white: boolean }

export function steps(startFen: string, moves: string): Step[] {
  const pos = Chess.fromSetup(parseFen(startFen).unwrap()).unwrap();
  const out: Step[] = [];
  for (const uci of moves.split(' ').filter(Boolean)) {
    const move = normalizeMove(pos, parseUci(uci)!);
    if (!isNormal(move) || !pos.isLegal(move)) break;
    const number = pos.fullmoves, white = pos.turn === 'white';
    out.push({ san: makeSanAndPlay(pos, move), fen: makeFen(pos.toSetup()), from: uci.slice(0, 2), to: uci.slice(2, 4), number, white });
  }
  return out;
}

export interface PgnGame { gameNo: number; pairNo: number; startFen: string; moves: string; result: string; termination: string; opening: string; openingPlies: number; playedAt: number }

const tag = (name: string, value: string) => `[${name} "${value.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;

export function pgn(g: PgnGame, event: string, site: string, white: string, black: string): string {
  const tags = [tag('Event', event), tag('Site', site), tag('Date', new Date(g.playedAt).toISOString().slice(0, 10).replaceAll('-', '.')),
    tag('Round', `${g.pairNo + 1}.${(g.gameNo % 2) + 1}`), tag('White', white), tag('Black', black), tag('Result', g.result), tag('Opening', g.opening),
    tag('Termination', g.termination === 'max_plies' ? 'adjudication' : 'normal')];
  if (g.startFen !== START_FEN) tags.push(tag('SetUp', '1'), tag('FEN', g.startFen));
  const words: string[] = [];
  steps(g.startFen, g.moves).forEach((s, i) => {
    if (s.white || i === 0) words.push(`${s.number}${s.white ? '.' : '...'}`);
    words.push(s.san);
    if (i === g.openingPlies - 1) words.push('{end of opening}');
  });
  words.push(`{${g.termination.replaceAll('_', ' ')}}`, g.result);
  return `${tags.join('\n')}\n\n${wrap(words)}\n`;
}

function wrap(words: string[]): string {
  const lines = [''];
  for (const w of words) {
    if (lines.at(-1)!.length + w.length > 79) lines.push(w);
    else lines[lines.length - 1] += (lines.at(-1) ? ' ' : '') + w;
  }
  return lines.join('\n');
}

/** One game from the Play page. `san` is its moves as written by sanMoves; `variant` is the mode's name, left out for ordinary chess. */
export function gamePgn(g: { event: string; site: string; white: string; black: string; result: string; variant: string | null; startFen: string; san: string[]; reason: string | null; at: number }): string {
  const tags = [tag('Event', g.event), tag('Site', g.site), tag('Date', new Date(g.at).toISOString().slice(0, 10).replaceAll('-', '.')), tag('Round', '-'), tag('White', g.white), tag('Black', g.black), tag('Result', g.result)];
  if (g.variant) tags.push(tag('Variant', g.variant));
  if (g.startFen !== START_FEN) tags.push(tag('SetUp', '1'), tag('FEN', g.startFen));
  const [, turn, , , , first] = g.startFen.split(' '), off = turn === 'b' ? 1 : 0, from = Number(first) || 1;
  const words = g.san.flatMap((m, i) => { const n = from + Math.floor((i + off) / 2); return (i + off) % 2 === 0 ? [`${n}.`, m] : i === 0 ? [`${n}...`, m] : [m]; });
  return `${tags.join('\n')}\n\n${wrap([...words, ...(g.reason ? [`{${g.reason.replace(/[{}]/g, '')}}`] : []), g.result])}\n`;
}
