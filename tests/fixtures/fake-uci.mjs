#!/usr/bin/env node
// A stand-in engine for tests: a small program that speaks just enough UCI. It is NOT a chess engine.
// It reports how it was started so the tests can check what the worker passed it.
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
// A test may create this file to learn when each search of each process began and ended (to show searches overlapped).
const TRACE = '/tmp/ucrn-fake-uci-trace.log';
const trace = what => { if (existsSync(TRACE)) appendFileSync(TRACE, `${what} ${process.pid} ${Date.now()}\n`); };
const out = s => process.stdout.write(`${s}\n`);
const options = {};
const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  const [cmd, ...rest] = line.trim().split(/\s+/);
  if (cmd === 'uci') {
    out('id name FakeUCI 1');
    out('option name Threads type spin default 1 min 1 max 512');
    out('option name Hash type spin default 16 min 1 max 4096');
    out('option name MultiPV type spin default 1 min 1 max 5');
    out('option name UCI_ShowWDL type check default false');
    out('uciok');
  } else if (cmd === 'isready') out('readyok');
  else if (cmd === 'setoption') { const i = rest.indexOf('value'); options[rest.slice(1, i).join(' ')] = rest.slice(i + 1).join(' '); }
  else if (cmd === 'go') {
    // The score tells a test how the process was started: 0 means no environment variables, no arguments, one thread, a 16 MB hash,
    // and a working folder the worker made.
    const env = Object.keys(process.env).length, args = process.argv.length - 2;
    const nodes = Number(rest[rest.indexOf('nodes') + 1]) || 1;
    const bad = env * 100 + args * 10 + (options.Threads === '1' || options.Threads === undefined ? 0 : 1000) + (options.Hash === '16' || options.Hash === undefined ? 0 : 2000) + (process.cwd().includes('ucrn-native-') ? 0 : 4000);
    // Big searches take a moment, so a test can see whether two of them ran at the same time.
    const delay = nodes >= 10_000 ? Math.min(nodes / 1000, 3000) : 0;
    trace('start');
    setTimeout(() => {
      out(`info depth 1 multipv 1 score cp ${bad} nodes ${nodes} time 1 pv e2e4`);
      out('bestmove e2e4');
      trace('end');
    }, delay);
  } else if (cmd === 'quit') process.exit(0);
});
