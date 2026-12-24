import { describe, expect, it } from 'vitest';
import { openingName } from '../src/shared/book.ts';
import { legalMoves, play, startFen } from '../src/shared/variants.ts';
import { positionsOf, readGames, withGame, type ComputerGame } from '../src/web/play/computer-games.ts';

const game = (o: Partial<ComputerGame> = {}): ComputerGame => ({ id: 'g1', variant: 'standard', startFen: startFen('standard'), n960: null, moves: ['e2e4', 'e7e5'], you: 'white',
  opponent: { id: 'bot', name: 'Variant bot', level: 1, levelName: 'Casual' }, result: null, reason: null, at: 1000, ...o });

describe('games kept in the browser', () => {
  it('reads back what was written and leaves out what is damaged', () => {
    const g = game();
    expect(readGames(JSON.stringify([g]))).toEqual([g]);
    for (const bad of [null, '', '{', '{}', '3']) expect(readGames(bad)).toEqual([]);
    const broken = [null, 5, { ...g, variant: 'nope' }, { ...g, moves: 'e2e4' }, { ...g, moves: ['a-very-long-move'] }, { ...g, you: 'red' }, { ...g, result: '2-0' }, { ...g, opponent: null }, { ...g, at: null }];
    expect(readGames(JSON.stringify([...broken, g]))).toEqual([g]);
  });
  it('replaces a game by its id and keeps the latest sixty finished and six unfinished', () => {
    expect(withGame([game()], game({ moves: ['d2d4'], at: 2000 }))).toEqual([game({ moves: ['d2d4'], at: 2000 })]);
    let list: ComputerGame[] = [];
    for (let i = 0; i < 100; i++) list = withGame(list, game({ id: `f${i}`, at: i, result: '1-0', reason: 'checkmate' }));
    for (let i = 0; i < 9; i++) list = withGame(list, game({ id: `u${i}`, at: 50 + i }));
    expect(list.filter(g => g.result)).toHaveLength(60);
    expect(list.filter(g => !g.result).map(g => g.id)).toEqual(['u8', 'u7', 'u6', 'u5', 'u4', 'u3']);
    expect(list[0]!.id).toBe('f99');
  });
  it('replays a game, or says that it cannot be', () => {
    expect(positionsOf(game())).toHaveLength(3);
    expect(positionsOf(game({ moves: ['e2e4', 'e2e4'] }))).toBeNull();
  });
});

describe('the opening named beside the board', () => {
  it('follows moves as the board makes them, castling included, and stays once the game leaves the book', () => {
    let fen = startFen('standard');
    const moves: string[] = [];
    for (const m of ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d3', 'd7d6']) { fen = play('standard', fen, m)!; moves.push(m); }
    const castle = legalMoves('standard', fen).filter(m => m === 'e1g1' || m === 'e1h1');
    expect(castle).toEqual(['e1g1']);
    expect(openingName([])).toBeNull();
    expect(openingName(moves.slice(0, 5))).toBe('Italian Game');
    expect(openingName([...moves, ...castle])).toMatch(/^Italian Game/);
    expect(openingName([...moves, 'a2a3', 'h7h6'])).toMatch(/^Italian Game/);
  });
});
