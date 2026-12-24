import { describe, expect, it, vi } from 'vitest';
import { fromWhite, parseBestmove, parseInfo, parseOption, replay, summarise } from '../src/shared/uci.ts';
import { UciEngine, type Transport } from '../src/engine/uci-engine.ts';
import { matchPackage, RELEASE_PACKAGES } from '../src/shared/release.ts';

// Lines below are copied from Stockfish 19 Lite output.
const EXACT = 'info depth 13 seldepth 12 multipv 1 score cp -20 wdl 8 952 40 nodes 200022 nps 445483 hashfull 62 time 449 pv g8f6 d2d3 f8b4';
const BOUND = 'info depth 17 seldepth 22 multipv 1 score cp -18 lowerbound wdl 9 954 37 nodes 200002 nps 546453 hashfull 70 time 366 pv f8c5 e1g1';
const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

describe('parser', () => {
  it('reads every field', () => expect(parseInfo(EXACT)).toMatchObject({ depth: 13, multipv: 1, score: { type: 'cp', value: -20 }, bound: 'exact', wdl: [8, 952, 40], nodes: 200022, timeMs: 449, pv: ['g8f6', 'd2d3', 'f8b4'] }));
  it('flags bounds', () => expect(parseInfo(BOUND)?.bound).toBe('lower'));
  it('reads mate 0 with no variation', () => expect(parseInfo('info depth 0 score mate 0')).toMatchObject({ score: { type: 'mate', value: 0 }, pv: [] }));
  it.each(['info string Network replica 1: score cp 5', 'readyok', 'info', 'info currmove e2e4', ''])('ignores %j', l => expect(parseInfo(l)).toBeNull());
  it('survives malformed values', () => expect(parseInfo('info depth x score cp nope nodes pv zz99')).toBeNull());
  it('reads bestmove, including none', () => {
    expect(parseBestmove('bestmove g8f6 ponder d2d3')).toEqual({ bestMove: 'g8f6' });
    expect(parseBestmove('bestmove (none)')).toEqual({ bestMove: null });
    expect(parseBestmove(EXACT)).toBeNull();
  });
  it('reads options with spaces in names', () => expect(parseOption('option name Move Overhead type spin default 10 min 0 max 5000')).toEqual({ name: 'Move Overhead', type: 'spin', default: '10', min: 0, max: 5000 }));
  it('prefers the last exact line over a later bound, and says so', () => expect(summarise([EXACT, BOUND])[0]).toMatchObject({ depth: 13, bound: 'exact', deeperBound: true }));
  it('falls back to a bound when nothing is exact', () => expect(summarise([BOUND])[0]).toMatchObject({ bound: 'lower', deeperBound: false }));
  it('flips perspective for Black without rescaling', () => expect(fromWhite(parseInfo(BOUND)!, 'b')).toEqual({ score: { type: 'cp', value: 18 }, wdl: [37, 954, 9], bound: 'upper' }));
  it('writes SAN and handles both castling notations', () => {
    for (const castle of ['e1g1', 'e1h1']) expect(replay(FEN, ['f8c5', castle]).plies.map(p => p.san)).toEqual(['Bc5', 'O-O']);
  });
  it('stops at an illegal move', () => expect(replay(FEN, ['f8c5', 'a1a8'])).toMatchObject({ complete: false, plies: [{ san: 'Bc5' }] }));
});

/** A scripted engine. `go` decides what a search does. */
function fake(go: (say: (l: string) => void, fail: (r: string) => void) => void = say => say('bestmove g8f6'), onStop?: (say: (l: string) => void) => void) {
  const sent: string[] = [];
  let say: (l: string) => void, fail: (r: string) => void, terminated = false;
  const t: Transport = {
    listen(l, f) { say = l; fail = f; },
    terminate() { terminated = true; },
    post(c) {
      sent.push(c);
      queueMicrotask(() => {
        if (c === 'uci') ['id name Fake', 'option name MultiPV type spin default 1 min 1 max 256', 'uciok'].forEach(say);
        else if (c === 'isready') say('readyok');
        else if (c.startsWith('go')) go(say, fail);
        else if (c === 'stop') onStop?.(say);
      });
    },
  };
  return { engine: new UciEngine(t), sent, terminated: () => terminated };
}
const req = { fen: FEN, limit: { type: 'nodes' as const, value: 100 } };

describe('engine host', () => {
  it('initialises, resets state and searches', async () => {
    const f = fake(say => { say(EXACT); say('bestmove g8f6'); });
    await f.engine.init();
    expect(f.engine.idName).toBe('Fake');
    expect(await f.engine.analyse(req)).toMatchObject({ bestMove: 'g8f6', completion: 'complete' });
    expect(f.sent.slice(2)).toEqual(['isready', 'setoption name MultiPV value 1', 'ucinewgame', 'isready', `position fen ${FEN}`, 'go nodes 100']);
  });
  it('asks whether the engine is ready before anything that follows a search', async () => {
    const f = fake(); await f.engine.init(); f.sent.length = 0;
    await f.engine.analyse({ ...req, keepState: true });
    expect(f.sent).toEqual(['isready', 'setoption name MultiPV value 1', `position fen ${FEN}`, 'go nodes 100']);
  });
  it('refuses input that is not a legal position, move or limit', async () => {
    const f = fake(); await f.engine.init();
    const before = f.sent.length;
    await expect(f.engine.analyse({ ...req, fen: 'startpos\nquit' })).rejects.toThrow();
    await expect(f.engine.analyse({ ...req, searchMoves: ['e2e4\nquit'] })).rejects.toThrow('not a legal move');
    await expect(f.engine.analyse({ ...req, limit: { type: 'depth', value: 1000 } })).rejects.toThrow('out of range');
    expect(f.sent.length).toBe(before);
  });
  it('stops on request and reports an unfinished search', async () => {
    const f = fake(() => {}, say => say('bestmove g8f6'));
    await f.engine.init();
    const c = new AbortController();
    const p = f.engine.analyse(req, { signal: c.signal });
    setTimeout(() => c.abort(), 20);
    expect(await p).toMatchObject({ completion: 'stopped' });
    expect(f.engine.dead).toBe('');
  });
  it('marks a search that exceeds the time limit', async () => {
    const f = fake(() => {}, say => say('bestmove g8f6'));
    await f.engine.init();
    expect(await f.engine.analyse(req, { wallTimeoutMs: 20 })).toMatchObject({ completion: 'timeout' });
  });
  it('terminates an engine that ignores stop', async () => {
    vi.useFakeTimers();
    const f = fake(() => {});
    await f.engine.init();
    const p = f.engine.analyse(req, { wallTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toMatchObject({ completion: 'timeout', bestMove: null });
    expect(f.terminated()).toBe(true);
    vi.useRealTimers();
  });
  it('reports a crash and will not reuse the engine', async () => {
    const f = fake((_s, fail) => fail('boom'));
    await f.engine.init();
    expect(await f.engine.analyse(req)).toMatchObject({ completion: 'error', error: 'boom' });
    await expect(f.engine.analyse(req)).rejects.toThrow('boom');
  });
  it('gives up on an engine that never answers the handshake', async () => {
    const f = new UciEngine({ post() {}, listen() {}, terminate() {} });
    await expect(f.init(20)).rejects.toThrow('did not answer');
  });
});

describe('release packages', () => {
  const files = RELEASE_PACKAGES[0]!.files;
  const of = (...roles: string[]) => files.filter(f => roles.includes(f.role));
  it('matches loader and binary exactly', () => expect(matchPackage(of('loader', 'binary'))?.id).toBe('stockfish-19-lite-single'));
  it('rejects a changed hash', () => expect(matchPackage([of('loader')[0]!, { ...of('binary')[0]!, sha256: 'a'.repeat(64) }])).toBeUndefined());
  it('rejects a missing binary or an extra file', () => {
    expect(matchPackage(of('loader', 'license'))).toBeUndefined();
    expect(matchPackage([...files, { path: 'x.js', sha256: 'a'.repeat(64), sizeBytes: 1 }])).toBeUndefined();
  });
});
