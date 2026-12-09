import { describe, expect, it } from 'vitest';
import { exportLine, positionKey } from '../src/shared/positions.ts';

describe('position identity', () => {
  it('ignores the move counters, so one position reached late and early is one position', () => {
    expect(positionKey('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1')).toBe(positionKey('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 17 40'));
  });
  it('drops an en-passant square no pawn can use, and keeps one that can be used', () => {
    const after1e4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    expect(positionKey(after1e4)).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -');
    expect(positionKey('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3')).toBe('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6');
  });
  it('tells apart positions that differ in side to move or castling rights', () => {
    const base = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    expect(new Set([base, base.replace(' w ', ' b '), base.replace('KQkq', 'Kq'), base.replace('KQkq', '-')].map(positionKey)).size).toBe(4);
  });
  it('refuses what is not a legal position', () => {
    expect(() => positionKey('8/8/8/8/8/8/8/8 w - - 0 1')).toThrow();
    expect(() => positionKey('not a fen')).toThrow();
  });
});

describe('export lines', () => {
  it('are one JSON object per line, in a fixed key order, and carry the note as data', () => {
    expect(exportLine({ seq: 2, fen: 'f', key: 'k', note: '' })).toBe('{"seq":2,"fen":"f","key":"k","note":null}\n');
    expect(exportLine({ seq: 1, fen: 'f', key: 'k', note: '{"score":5}' })).toBe('{"seq":1,"fen":"f","key":"k","note":{"score":5}}\n');
  });
});
