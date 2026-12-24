// The parts of the site's shell that need no browser: stored choices, the list of games you have a seat in, and PGN written from a game.
import { describe, expect, it } from 'vitest';
import { START_FEN } from '../src/shared/openings.ts';
import { importPgn } from '../src/shared/pgn-import.ts';
import { sanMoves } from '../src/shared/variants.ts';
import { gamePgn } from '../src/web/pgn.ts';
import { openSeats } from '../src/web/play/seats.ts';
import { DEFAULT_PREFS, readPrefs } from '../src/web/prefs.ts';

describe('stored choices', () => {
  it('keeps valid ones and replaces the rest with the defaults, one by one', () => {
    expect(readPrefs(null)).toEqual(DEFAULT_PREFS);
    for (const bad of ['', 'null', '[]', '7', '{', '"light"']) expect(readPrefs(bad)).toEqual(DEFAULT_PREFS);
    expect(readPrefs('{"theme":"light","volume":3,"calm":true,"sound":"no","extra":1}')).toEqual({ ...DEFAULT_PREFS, theme: 'light', calm: true });
    expect(readPrefs('{"theme":"neon","volume":0}')).toEqual({ ...DEFAULT_PREFS, volume: 0 });
  });
});

describe('games you have a seat in', () => {
  it('lists seats, without finished games or keys that are not seats', () => {
    const keys = ['ucrn-prefs', 'ucrn-play-seat:pg_aa11', 'ucrn-play-seat:pg_bb22', 'ucrn-play-seat:../admin', 'ucrn-play-done'];
    expect(openSeats(keys, ['pg_bb22'])).toEqual(['pg_aa11']);
  });
});

const read = (text: string) => { const r = importPgn(text); if ('error' in r) throw new Error(r.error); return r.game; };

describe('PGN from the Play page', () => {
  const game = (startFen: string, moves: string[], variant: 'standard' | 'chess960' = 'standard') => gamePgn({ event: 'Casual "game"', site: 'https://example.org', white: 'Ada\\Lovelace', black: 'Stockfish 19\n[x "y"]', result: '1-0',
    variant: variant === 'standard' ? null : 'Chess960', startFen, san: sanMoves(variant, startFen, moves).map(m => m!), reason: 'black {resigned}', at: Date.UTC(2026, 0, 5) });

  it('reads back as the same moves', () => {
    const moves = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5c6', 'd7c6', 'e1g1'];
    const text = game(START_FEN, moves);
    expect(text).toContain('[Date "2026.01.05"]');
    expect(text).toMatch(/1\. e4 e5 2\. Nf3 Nc6 3\. Bb5 a6 4\. Bxc6 dxc6 5\. O-O \{black resigned\} 1-0/);
    expect(text.split('\n').filter(l => l.startsWith('['))).toHaveLength(7);
    const back = read(text);
    expect(back.moves.map(m => m === 'e1h1' ? 'e1g1' : m)).toEqual(moves);
  });

  it('starts from a given position with Black to move', () => {
    const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
    const text = game(fen, ['b8c6', 'f1c4']);
    expect(text).toContain(`[FEN "${fen}"]`);
    expect(text).toContain('2... Nc6 3. Bc4');
    expect(read(text).moves).toEqual(['b8c6', 'f1c4']);
  });
});
