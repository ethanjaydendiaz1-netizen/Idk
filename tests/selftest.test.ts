// The self-test decides what a build is recorded as being able to do, so it is tested against engines that behave differently.
import { describe, expect, it } from 'vitest';
import { selfTest } from '../src/engine/selftest.ts';
import { UciEngine, type Transport } from '../src/engine/uci-engine.ts';

/**
 * A stand-in UCI program that answers over a transport (it is not a chess engine: the scores are fixed).
 * `honours` says whether it obeys "searchmoves"; `repeats` whether two identical searches give identical output.
 */
function scripted(o: { honours: boolean; repeats?: boolean }): Transport {
  let onLine: (l: string) => void = () => {};
  let multipv = 1;
  let n = 0;
  const own = ['g8f6', 'f8c5', 'd7d6', 'd7d5', 'b8d4'];
  return {
    listen(l) { onLine = l; },
    terminate() {},
    post(c) {
      if (c === 'uci') { onLine('id name Scripted 1'); onLine('option name MultiPV type spin default 1 min 1 max 5'); onLine('uciok'); }
      else if (c === 'isready') onLine('readyok');
      else if (c.startsWith('setoption name MultiPV value ')) multipv = Number(c.split(' ').at(-1));
      else if (c.startsWith('go ')) {
        const asked = c.includes(' searchmoves ') ? c.split(' searchmoves ')[1]!.trim().split(' ') : null;
        const moves = asked && o.honours ? asked : own;
        n += o.repeats === false ? 1 : 0;
        for (let i = 0; i < Math.min(multipv, moves.length); i++) onLine(`info depth 8 seldepth 9 multipv ${i + 1} score cp ${20 - i} nodes ${1000 + n} nps 1000 time 5 pv ${moves[i]}`);
        onLine(`bestmove ${moves[0]}`);
      }
    },
  };
}
const test = async (o: Parameters<typeof scripted>[0]) => {
  const e = new UciEngine(scripted(o));
  await e.init();
  return selfTest(e, () => {}, { nodes: 1000, depth: 4, movetime: 20 });
};

describe('selfTest', () => {
  it('records that an engine which obeys "searchmoves" can restrict a search', async () => {
    const r = await test({ honours: true });
    expect(r.capabilities).toMatchObject({ multipv: true, searchmoves: true, repeatable: 'exact' });
  });

  it('does not record it for an engine that ignores "searchmoves" and plays its own favourite', async () => {
    // Its favourite is f8c5 in the old test position, which is exactly why asking for f8c5 proved nothing.
    const r = await test({ honours: false });
    expect(r.capabilities.searchmoves).toBe(false);
    expect(r.capabilities.multipv).toBe(true);
  });

  it('records a search that is not repeatable as such', async () => {
    expect((await test({ honours: true, repeats: false })).capabilities.repeatable).toBe('no');
  });

  it('reports the option names the engine advertised', async () => {
    expect((await test({ honours: true })).uciOptions).toEqual(['MultiPV']);
  });
});
