// UCI front end for ucrn-mini. Usage: node dist/ucrn-mini.mjs [--model FILE [--model-sha256 HEX]]
// Without --model it plays with material values only. With --model-sha256 it refuses a model file whose hash differs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parseUci } from 'chessops/util';
import { isNormal } from 'chessops/types';
import { normalizeMove } from 'chessops/chess';
import { compile, materialModel, validateModel, type EvalModel } from './model.ts';
import { positionHash, Searcher, uciScore } from './search.ts';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const { values } = parseArgs({ options: { model: { type: 'string' }, 'model-sha256': { type: 'string' }, name: { type: 'string' } } });

let model: EvalModel = materialModel();
let modelId = 'material';
if (values.model) {
  const bytes = readFileSync(values.model);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (values['model-sha256'] && values['model-sha256'] !== sha) {
    process.stderr.write(`model ${values.model} has SHA-256 ${sha}, expected ${values['model-sha256']}\n`);
    process.exit(2);
  }
  model = validateModel(JSON.parse(bytes.toString('utf8')));
  modelId = sha.slice(0, 12);
}

let hashMb = 16;
let searcher = new Searcher(compile(model), hashMb * 4096);
let pos: Chess = Chess.fromSetup(parseFen(START).unwrap()).unwrap();
let history: number[] = [];
const out = (s: string) => process.stdout.write(`${s}\n`);

function setPosition(tokens: string[]) {
  let i = 1;
  let fen = START;
  if (tokens[i] === 'startpos') i++;
  else if (tokens[i] === 'fen') { fen = tokens.slice(i + 1, i + 7).join(' '); i += 7; }
  const setup = parseFen(fen);
  if (setup.isErr) return;
  const p = Chess.fromSetup(setup.value);
  if (p.isErr) return;
  pos = p.value;
  history = [];
  if (tokens[i] === 'moves') for (const t of tokens.slice(i + 1)) {
    const m = parseUci(t);
    if (!m || !isNormal(m)) return;
    const n = normalizeMove(pos, m);
    if (!isNormal(n) || !pos.isLegal(n)) return;
    history.push(positionHash(pos));
    pos.play(n);
  }
}

function go(tokens: string[]) {
  const num = (k: string) => { const i = tokens.indexOf(k); return i >= 0 ? Number(tokens[i + 1]) : undefined; };
  const nodes = num('nodes'), depth = num('depth'), movetime = num('movetime');
  let budget = movetime;
  const left = pos.turn === 'white' ? num('wtime') : num('btime');
  const inc = (pos.turn === 'white' ? num('winc') : num('binc')) ?? 0;
  if (budget === undefined && left !== undefined) budget = Math.max(10, Math.min(left / 2, left / 30 + inc * 0.8));
  const result = searcher.go(pos, history, { nodes, depth: depth ?? (nodes || budget ? undefined : 6), movetimeMs: budget }, i => {
    out(`info depth ${i.depth} score ${uciScore(i.score)} nodes ${i.nodes} time ${i.ms} nps ${Math.round(i.nodes * 1000 / Math.max(1, i.ms))} pv ${i.pv.join(' ')}`);
  });
  out(`bestmove ${result.best ?? '(none)'}`);
}

createInterface({ input: process.stdin }).on('line', raw => {
  const tokens = raw.trim().split(/\s+/);
  switch (tokens[0]) {
    case 'uci':
      out(`id name ${values.name ?? `ucrn-mini ${modelId}`}`);
      out('id author UCRN');
      out('option name Hash type spin default 16 min 1 max 256');
      out('option name Threads type spin default 1 min 1 max 1');
      out('uciok');
      break;
    case 'isready': out('readyok'); break;
    case 'setoption': {
      const name = tokens[2], value = Number(tokens[4]);
      if (name === 'Hash' && Number.isInteger(value) && value >= 1 && value <= 256) { hashMb = value; searcher = new Searcher(compile(model), hashMb * 4096); }
      break;
    }
    case 'ucinewgame': searcher.clear(); break;
    case 'position': setPosition(tokens); break;
    case 'go': go(tokens); break;
    case 'd': out(makeFen(pos.toSetup())); break;
    case 'quit': process.exit(0);
  }
});
