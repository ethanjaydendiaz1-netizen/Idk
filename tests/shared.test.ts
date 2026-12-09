import { describe, expect, it } from 'vitest';
import { canonicalFen, canonicalJson, engineInput, experimentInput, missingConfig, versionInput } from '../src/shared/schemas.ts';

const engine = { name: 'Stockfish', category: 'nnue', license: 'GPL-3.0' };
const file = { path: 'a.wasm', role: 'binary', sizeBytes: 10, sha256: 'a'.repeat(64) };
const build = { label: 'lite', environment: 'browser_wasm', platforms: 'web', provenance: 'npm', status: 'registered', files: [file] };
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const limit = { type: 'nodes', value: 1000 };

describe('engine validation', () => {
  it('accepts a minimal engine', () => expect(engineInput.parse(engine).description).toBe(''));
  it.each([
    ['unknown field', { ...engine, verified: true }],
    ['newline in name', { ...engine, name: 'a\nsetoption' }],
    ['blank name', { ...engine, name: '   ' }],
    ['javascript URL', { ...engine, repositoryUrl: 'javascript:alert(1)' }],
    ['unknown category', { ...engine, category: 'magic' }],
  ])('rejects %s', (_, value) => expect(engineInput.safeParse(value).success).toBe(false));
});

describe('build validation', () => {
  const ok = (b: object) => versionInput.safeParse({ version: '19', build: { ...build, ...b } }).success;
  it('accepts a registered build with a file', () => expect(ok({})).toBe(true));
  it('accepts a planned build without files', () => expect(ok({ status: 'planned', files: [] })).toBe(true));
  it('rejects registered without files', () => expect(ok({ files: [] })).toBe(false));
  it('rejects self-approval', () => expect(ok({ status: 'approved' })).toBe(false));
  it('rejects path traversal', () => expect(ok({ files: [{ ...file, path: '../x' }] })).toBe(false));
  it('rejects a bad hash', () => expect(ok({ files: [{ ...file, sha256: 'ABC' }] })).toBe(false));
  it('rejects duplicate paths', () => expect(ok({ files: [file, file] })).toBe(false));
});

describe('positions and experiments', () => {
  it('canonicalises a FEN', () => expect(canonicalFen(`  ${START}  `)).toBe(START));
  it.each(['nonsense', '8/8/8/8/8/8/8/8 w - - 0 1', 'kk6/8/8/8/8/8/8/K7 w - - 0 1', '4k3/8/8/8/8/8/8/4K2R w KQkq - 0 1x'])('rejects %s', f => expect(() => canonicalFen(f)).toThrow());
  const base = { kind: 'analysis', name: 'n' };
  it('lists what a draft is missing', () => expect(missingConfig(experimentInput.parse(base))).toEqual(['an engine build', 'at least one position']));
  it('is configured when complete', () => expect(missingConfig(experimentInput.parse({ ...base, engines: [{ buildId: 'bld_1', limit }], positions: [START] }))).toEqual([]));
  it('requires two builds and even games for a match', () => expect(missingConfig(experimentInput.parse({ ...base, kind: 'match', games: 3, engines: [{ buildId: 'bld_1', limit }] }))).toHaveLength(2));
  it('rejects an illegal position', () => expect(experimentInput.safeParse({ ...base, positions: ['x'] }).success).toBe(false));
  it('caps search limits', () => expect(experimentInput.safeParse({ ...base, engines: [{ buildId: 'b', limit: { type: 'depth', value: 999 } }] }).success).toBe(false));
  it('hashes independently of key order', () => expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}],"b":1}'));
});
