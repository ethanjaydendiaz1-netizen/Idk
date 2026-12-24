import { describe, expect, it } from 'vitest';
import { captured, checkSquare, sanMoves, chess960Fen, fogView, gameEnd, legalMoves, play, startFen, VARIANTS, type VariantId } from '../src/shared/variants.ts';

const run = (v: VariantId, moves: string[], from = startFen(v, 518)) => {
  const fens = [from];
  for (const m of moves) { const next = play(v, fens[fens.length - 1]!, m); expect(next, `${v}: ${m} after ${fens.at(-1)}`).not.toBeNull(); fens.push(next!); }
  return fens;
};

describe('variants', () => {
  it('starts every variant with the right number of moves', () => {
    const counts: Record<VariantId, number> = { standard: 20, chess960: 20, kingofthehill: 20, threecheck: 20, atomic: 20, antichess: 20, horde: 8, racingkings: 21, crazyhouse: 20, fog: 20 };
    for (const v of VARIANTS) expect(legalMoves(v.id, startFen(v.id, 518)).length, v.id).toBe(counts[v.id]);
  });

  it('numbers Chess960 positions like everyone else', () => {
    expect(chess960Fen(518).split(' ')[0]).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR');
    expect(chess960Fen(0).split(' ')[0]!.split('/')[0]).toBe('bbqnnrkr');
    const all = new Set(Array.from({ length: 960 }, (_, i) => chess960Fen(i).split(' ')[0]));
    expect(all.size).toBe(960);
  });

  it('castles in standard chess as e1g1 and in Chess960 as king takes rook', () => {
    const fens = run('standard', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6']);
    expect(legalMoves('standard', fens.at(-1)!)).toContain('e1g1');
    const after = play('standard', fens.at(-1)!, 'e1g1')!;
    expect(after.split(' ')[0]).toContain('RNBQ1RK1');
    const f = run('chess960', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6'], chess960Fen(518)).at(-1)!;
    expect(legalMoves('chess960', f)).toContain('e1h1');
    expect(legalMoves('chess960', f)).not.toContain('e1g1');
    expect(play('chess960', f, 'e1h1')!.split(' ')[0]).toContain('RNBQ1RK1');
  });

  it('ends games by each variant’s rule', () => {
    expect(gameEnd('standard', run('standard', ['f2f3', 'e7e5', 'g2g4', 'd8h4']))).toEqual({ result: '0-1', reason: 'checkmate' });
    expect(gameEnd('kingofthehill', run('kingofthehill', ['e2e3', 'e7e6', 'e1e2', 'e8e7', 'e2d3', 'e7d6', 'd3e4']))?.reason).toBe('king reached the hill');
    expect(gameEnd('threecheck', run('threecheck', ['e2e4', 'e7e5', 'f1c4', 'a7a6', 'c4f7', 'e8f7', 'd1h5', 'g7g6', 'h5g6']))).toEqual({ result: '1-0', reason: 'third check' });
    const atom = run('atomic', ['e2e4', 'e7e5', 'd1h5', 'a7a6', 'h5f7']);
    expect(gameEnd('atomic', atom)).toEqual({ result: '1-0', reason: 'king exploded' });
    const anti = run('antichess', ['e2e3', 'b7b5']);
    expect(legalMoves('antichess', anti.at(-1)!)).toEqual(['f1b5']); // capturing is forced
  });

  it('drops captured pieces in crazyhouse', () => {
    const fens = run('crazyhouse', ['e2e4', 'd7d5', 'e4d5']);
    expect(fens.at(-1)).toContain('[P]');
    const moves = legalMoves('crazyhouse', run('crazyhouse', ['e2e4', 'd7d5', 'e4d5', 'd8d5']).at(-1)!);
    expect(moves).toContain('P@e4');
    expect(moves.filter(m => m.startsWith('P@')).every(m => !/[18]$/.test(m))).toBe(true); // never on the first or last rank
  });

  it('plays fog of war without check, ends on king capture, and hides what a side cannot see', () => {
    const fens = run('fog', ['e2e4', 'f7f6', 'd1h5', 'a7a6']);
    expect(legalMoves('fog', fens.at(-1)!)).toContain('h5e8'); // the king may be left en prise
    const done = run('fog', ['h5e8'], fens.at(-1)!);
    expect(gameEnd('fog', [...fens, done.at(-1)!])).toEqual({ result: '1-0', reason: 'king captured' });
    const start = startFen('fog');
    const view = fogView(start, 'white');
    expect(view.fen.split(' ')[0]).toBe('8/8/8/8/8/8/PPPPPPPP/RNBQKBNR');
    expect(view.fen.split(' ')[2]).toBe('KQ');
    const after = fogView(run('fog', ['e2e4', 'd7d5']).at(-1)!, 'white');
    expect(after.fen.split(' ')[0]).toBe('8/8/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR'); // the pawn that can be captured is seen
  });
});

describe('variant bot', () => {
  it('plays a legal move in every variant, takes a free king in fog, and finds mate in one', async () => {
    const { botMove, BOT_LEVELS } = await import('../src/shared/variant-bot.ts');
    for (const v of VARIANTS) for (const level of BOT_LEVELS.slice(0, 3)) {
      const fen = startFen(v.id, 518);
      const r = botMove(v.id, fen, { ...level.o, seed: 1 });
      expect(legalMoves(v.id, fen), `${v.id} ${level.name}`).toContain(r!.move);
    }
    const fog = run('fog', ['e2e4', 'f7f6', 'd1h5', 'a7a6']).at(-1)!;
    expect(botMove('fog', fog, { depth: 2, noise: 0, maxNodes: 5000 })!.move).toBe('h5e8');
    const mate = run('standard', ['f2f3', 'e7e5', 'g2g4']).at(-1)!;
    expect(botMove('standard', mate, { depth: 2, noise: 0, maxNodes: 20000 })!.move).toBe('d8h4');
  }, 60_000);

  it('plays whole games against itself to a legal end', async () => {
    const { botMove } = await import('../src/shared/variant-bot.ts');
    for (const v of VARIANTS) {
      const fens = [startFen(v.id, 518)];
      let end = null;
      for (let i = 0; i < 160 && !(end = gameEnd(v.id, fens)); i++) {
        const m = botMove(v.id, fens.at(-1)!, { depth: 1, noise: 60, maxNodes: 800, seed: i })!;
        fens.push(play(v.id, fens.at(-1)!, m.move)!);
        expect(fens.at(-1), `${v.id} ply ${i}`).toBeTruthy();
      }
    }
  }, 120_000);
});

describe('what the board shows about a game', () => {
  const START = startFen('standard');
  it('writes moves the way players read them, castling and drops included', () => {
    expect(sanMoves('standard', START, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1g1'])).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O']);
    const n960 = startFen('chess960', 518);
    expect(sanMoves('chess960', n960, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1h1']).at(-1)).toBe('O-O');
    expect(sanMoves('crazyhouse', startFen('crazyhouse'), ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'P@e4']).at(-1)).toBe('P@e4');
    expect(sanMoves('standard', START, ['f2f3', 'e7e5', 'g2g4', 'd8h4']).at(-1)).toBe('Qh4#');
  });
  it('leaves fog moves as squares, hidden ones hidden, and stops at a move it cannot follow', () => {
    expect(sanMoves('fog', startFen('fog'), ['e2e4', null])).toEqual(['e2e4', null]);
    expect(sanMoves('standard', START, ['e2e4', 'e2e4', 'g1f3'])).toEqual(['e4', 'e2e4', 'g1f3']);
  });
  it('finds the king in check, only where the mode has check', () => {
    const fen = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    expect(checkSquare('standard', fen)).toBe('e1');
    expect(checkSquare('standard', START)).toBeNull();
    expect(checkSquare('fog', fen)).toBeNull();
  });
  it('lists what was taken and who is ahead, and does not take a promoted pawn for a captured one', () => {
    expect(captured('standard', START)).toEqual({ byWhite: [], byBlack: [], lead: 0 });
    expect(captured('standard', 'rnb1kbnr/pppp1ppp/8/4p3/8/8/PPPPP2P/RNBQKB1R w KQkq - 0 1')).toEqual({ byWhite: ['q'], byBlack: ['N', 'P', 'P'], lead: 4 });
    // White has promoted: two queens and seven pawns, nothing taken.
    expect(captured('standard', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPP1/RNBQKBNQ w - - 0 1')).toEqual({ byWhite: [], byBlack: ['R'], lead: 3 });
    expect(captured('atomic', START)).toBeNull();
  });
});
