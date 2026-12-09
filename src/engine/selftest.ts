// What a build can do is established by running it, never assumed from its architecture.
import { summarise } from '../shared/uci.ts';
import { UciEngine, type SearchRequest } from './uci-engine.ts';

const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

export async function selfTest(engine: UciEngine, progress: (step: string) => void, size = { nodes: 100_000, depth: 6, movetime: 200 }) {
  const run = async (label: string, req: Partial<SearchRequest>) => {
    progress(label);
    const r = await engine.analyse({ fen: FEN, limit: { type: 'nodes', value: size.nodes }, ...req }, { wallTimeoutMs: 30_000 });
    if (r.completion !== 'complete' || !r.bestMove) throw new Error(`Self-test failed at "${label}": ${r.error ?? r.completion}`);
    return { ...r, lines: summarise(r.rawLines) };
  };
  const a = await run('Searching by node count', {});
  const b = await run('Repeating the same search', {});
  const multi = await run('Asking for three lines', { multipv: 3 });
  // An engine that ignores "searchmoves" plays its own favourite anyway, so the test must ask for moves it would not choose.
  // Restricting to f8c5 would prove nothing, because f8c5 is what engines play here. A build that fails this is not broken, it just
  // cannot compare "how good is the other engine's move", and the planner then leaves those searches out for it.
  const unlikely = ['h7h6', 'a7a6', 'g7g6', 'b7b6'].filter(m => m !== a.bestMove).slice(0, 2);
  const restricted: { move: string; bestMove: string | null; lines: typeof a.lines }[] = [];
  for (const [i, move] of unlikely.entries()) {
    const r = await run(i === 0 ? 'Restricting the search to one move' : 'Restricting the search to a second move', { searchMoves: [move] });
    restricted.push({ move, bestMove: r.bestMove, lines: r.lines });
  }
  await run('Searching by depth', { limit: { type: 'depth', value: size.depth } });
  await run('Searching by time', { limit: { type: 'movetime', value: size.movetime } });
  // Timing fields differ between identical searches, so compare everything else.
  const fingerprint = (r: typeof a) => JSON.stringify([r.bestMove, r.lines.map(l => [l.score, l.pv, l.depth, l.nodes])]);
  return {
    idName: engine.idName.slice(0, 120),
    uciOptions: engine.options.map(o => o.name).slice(0, 100),
    capabilities: {
      multipv: multi.lines.length === 3,
      searchmoves: restricted.length === 2 && restricted.every(r => r.bestMove === r.move && r.lines.length > 0 && r.lines.every(l => l.pv[0] === r.move)),
      wdl: a.lines.some(l => l.wdl !== undefined),
      limits: ['nodes', 'depth', 'movetime'] as ('nodes' | 'depth' | 'movetime')[],
      repeatable: fingerprint(a) === fingerprint(b) ? ('exact' as const) : ('no' as const),
    },
  };
}
