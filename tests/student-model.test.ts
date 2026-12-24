// The model the Student plays with in the browser is the one its record describes, and it is better than counting material on
// positions where material is level.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { describe, expect, it } from 'vitest';
import { compile, validateModel } from '../src/mini/model.ts';
import { Searcher } from '../src/mini/search.ts';
import { STUDENT_MODEL, STUDENT_RESULTS } from '../src/shared/student.ts';

const text = readFileSync(new URL('../engines/student/model.json', import.meta.url), 'utf8');
const model = validateModel(JSON.parse(text));
const search = (fen: string, nodes = 3000) => new Searcher(compile(model)).go(Chess.fromSetup(parseFen(fen).unwrap()).unwrap(), [], { nodes });

describe('the Student’s network', () => {
  it('is the file its record names', () => {
    expect(createHash('sha256').update(text).digest('hex')).toBe(STUDENT_MODEL.sha256);
    expect(`m-${STUDENT_MODEL.sha256.slice(0, 12)}`).toBe(STUDENT_MODEL.id);
    const parts = Object.values(model).filter((v): v is number[] => Array.isArray(v));
    expect(parts.reduce((n, v) => n + v.length, 0)).toBe(STUDENT_MODEL.weights);
  });
  it('scores a position and its mirror image the same for the side to move', () => {
    const a = search('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'), b = search('rnbqk2r/pppp1ppp/5n2/2b1p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R b KQkq - 4 4');
    expect(a.score).toBeCloseTo(b.score, 6);
  });
  it('sees more than material: the same knight is worth more in the centre than in the corner, and a won ending is won', () => {
    const ending = (rank5: string, rank1: string) => search(`4k3/pp3ppp/2p5/${rank5}/4P3/8/PPP2PPP/${rank1} b - - 0 1`).score;
    expect(-ending('4N3', '4K3')).toBeGreaterThan(-ending('8', '4K2N') + 20);
    expect(search('8/8/8/3k4/8/8/4Q3/4K3 w - - 0 1').score).toBeGreaterThan(400);
  });
  it('finds a mate in one and takes a hanging queen', () => {
    expect(search('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1').best).toBe('a1a8');
    expect(search('rnb1kbnr/pppp1ppp/8/4p1q1/3PP3/5N2/PPP2PPP/RNBQKB1R w KQkq - 1 4').best).toMatch(/^(f3|c1)g5$/);
  });
  it('keeps its results consistent: the Elo figure is the one its score gives', () => {
    for (const r of STUDENT_RESULTS) {
      expect(Math.abs(400 * Math.log10(r.score / (1 - r.score)) - r.elo)).toBeLessThan(1);
      expect(r.low).toBeLessThan(r.elo); expect(r.high).toBeGreaterThan(r.elo);
    }
  });
});
