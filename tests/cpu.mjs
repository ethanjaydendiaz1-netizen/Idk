// Times the server's per-request chess work in Node on this machine. Not a Cloudflare measurement.
import { build } from 'esbuild';
const code = (await build({ stdin: { resolveDir: '.', loader: 'ts', contents: `
  export { validateAnalysis } from './src/shared/validate.ts';
  export { summarise, replay, positionFrom } from './src/shared/uci.ts';
  export { analysisOutput } from './src/shared/schemas.ts';
  export { loadNodeEngine } from './src/cli/node-engine.ts';
  export { RELEASE_PACKAGES } from './src/shared/release.ts';` }, bundle: true, platform: 'node', format: 'esm', write: false })).outputFiles[0].text;
const m = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const engine = await m.loadNodeEngine(m.RELEASE_PACKAGES[0].files.map(f => ({ path: f.path, sha256: f.sha256, size: f.sizeBytes })).filter(Boolean), 'public/engines');
const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
const real = await engine.analyse({ fen, limit: { type: 'nodes', value: 5_000_000 }, multipv: 5 });
engine.dispose();
const output = { bestMove: real.bestMove, completion: 'complete', rawLines: real.rawLines };
const body = JSON.stringify(output);
const time = (label, fn) => {
  let t = performance.now(); fn(); const cold = performance.now() - t;
  const runs = []; for (let i = 0; i < 30; i++) { t = performance.now(); fn(); runs.push(performance.now() - t); }
  runs.sort((a, b) => a - b);
  console.log(`${label}: first ${cold.toFixed(1)} ms, median ${runs[15].toFixed(2)} ms`);
};
console.log(`real output at 5M nodes, 5 lines: ${real.rawLines.length} lines, ${body.length} bytes`);
time('validate one submission', () => { const o = m.analysisOutput.parse(JSON.parse(body)); const r = m.validateAnalysis(o, { fen, multipv: 5 }); if (r) throw new Error(r); });
const page = n => () => { for (let i = 0; i < n; i++) { const o = JSON.parse(body); m.replay(fen, [o.bestMove]); m.summarise(o.rawLines); } };
time('results page of 50 such results', page(50));
time('results page of 20 such results', page(20));
