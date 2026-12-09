// Times the server's check of one game in Node on this machine. Not a Cloudflare measurement.
import { build } from 'esbuild';
const code = (await build({ stdin: { resolveDir: '.', loader: 'ts', contents: `
  export { checkGame, GameState } from './src/shared/game.ts';
  export { START_FEN } from './src/shared/openings.ts';
  import { Chess } from 'chessops/chess'; import { parseFen } from 'chessops/fen'; import { makeSquare } from 'chessops/util';
  export const legalMoves = (fen: string) => { const out: string[] = []; for (const [from, tos] of Chess.fromSetup(parseFen(fen).unwrap()).unwrap().allDests()) for (const to of tos) { const u = makeSquare(from) + makeSquare(to); out.push(u, u + 'q'); } return out; };` },
  bundle: true, platform: 'node', format: 'esm', write: false })).outputFiles[0].text;
const m = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

// Build the sample games first, so that the first timed check below is as cold as a Node process allows.
const samples = [];
let r = 1;
for (const plies of [80, 200, 400]) {
  let moves = [];
  for (let attempt = 0; attempt < 20 && moves.length < plies; attempt++) {
    const g = new m.GameState(m.START_FEN, plies);
    while (!g.ending()) {
      const all = m.legalMoves(g.fen);
      r = (r * 48271) % 2147483647;
      g.play(all[r % all.length]);
    }
    if (g.moves.length > moves.length) moves = [...g.moves];
  }
  samples.push({ setup: { startFen: m.START_FEN, openingMoves: [], maxPlies: plies }, moves });
}
for (const { setup, moves } of samples) {
  let t = performance.now(); const first = m.checkGame(setup, moves); const cold = performance.now() - t;
  if (!first.ok) throw new Error(first.reason);
  const runs = []; for (let i = 0; i < 30; i++) { t = performance.now(); m.checkGame(setup, moves); runs.push(performance.now() - t); }
  runs.sort((a, b) => a - b);
  console.log(`${moves.length} plies (${first.ending.termination}): first ${cold.toFixed(1)} ms, median ${runs[15].toFixed(1)} ms`);
}
