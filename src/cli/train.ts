// UCRN training and research tools, run on a computer you control. See docs/TRAINING.md.
//   node dist/ucrn-train.mjs <command> [options]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { SearchLimit } from '../engine/limits.ts';
import { searchLimitValid } from '../engine/limits.ts';
import { runMatch } from '../train/match.ts';
import { commands } from '../train/commands.ts';

const HELP = `UCRN training and research tools

  match     --a SPEC --b SPEC [--limit nodes:N | --limit-a .. --limit-b ..] --pairs N --seed S --out games.jsonl
            [--random-plies K] [--slots N] [--sprt elo0,elo1[,alpha,beta]] [--adjudicate] [--report FILE] [--run NAME]
            Paired, colour-swapped games. Also the self-play generator (use the same SPEC twice).
${Object.entries(commands).map(([name, c]) => `  ${name.padEnd(9)} ${c.help}`).join('\n')}

Engine SPEC: catalog:<id from engines/catalog.json> (pinned hash, from native/), shipped:stockfish-19-lite-single (the
WebAssembly Stockfish this release ships, pinned hash, run by Node; no download), or mini[:model.json] (UCRN's student engine).
Every random choice comes from --seed, and every output records what produced it.`;

export function parseLimit(text: string): SearchLimit {
  const [type, value] = text.split(':');
  const l = { type, value: Number(value) } as SearchLimit;
  if (!searchLimitValid(l)) throw new Error(`"${text}" is not a search limit; use nodes:N, depth:N or movetime:MS.`);
  return l;
}

export function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === 'help') { console.log(HELP); return; }
  if (cmd === 'match') {
    const { values: v } = parseArgs({ args: rest, options: {
      a: { type: 'string' }, b: { type: 'string' }, limit: { type: 'string' }, 'limit-a': { type: 'string' }, 'limit-b': { type: 'string' },
      pairs: { type: 'string', default: '20' }, seed: { type: 'string', default: '1' }, out: { type: 'string' }, 'random-plies': { type: 'string', default: '0' },
      slots: { type: 'string' }, sprt: { type: 'string' }, adjudicate: { type: 'boolean' }, report: { type: 'string' }, run: { type: 'string' }, hash: { type: 'string', default: '16' },
    } });
    if (!v.a || !v.b || !v.out) throw new Error('match needs --a, --b and --out.');
    const limitA = parseLimit(v['limit-a'] ?? v.limit ?? 'nodes:10000'), limitB = parseLimit(v['limit-b'] ?? v.limit ?? 'nodes:10000');
    const s = v.sprt?.split(',').map(Number);
    const sprt = s ? { elo0: s[0]!, elo1: s[1]!, alpha: s[2] ?? 0.05, beta: s[3] ?? 0.05 } : null;
    if (sprt && !(sprt.elo0 < sprt.elo1)) throw new Error('--sprt needs elo0 < elo1.');
    // A deterministic engine playing itself at equal fixed nodes plays the same game with colours swapped,
    // so the second game of every pair is a repeat (measured: 300 of 300 pairs identical). Say so; do not change the run.
    if (v.a === v.b && JSON.stringify(limitA) === JSON.stringify(limitB) && limitA.type === 'nodes')
      console.error('Note: same engine and same fixed-node limit on both sides: both games of each pair will normally be identical, so half the games add no new positions.');
    mkdirSync(dirname(resolve(v.out)), { recursive: true });
    const report = await runMatch({
      run: v.run ?? `${v.a}|${v.b}|${JSON.stringify([limitA, limitB])}|${v.seed}|${v['random-plies']}`,
      a: v.a, b: v.b, limitA, limitB, pairs: Number(v.pairs), seed: Number(v.seed), randomPlies: Number(v['random-plies']),
      slots: v.slots ? Number(v.slots) : undefined, sprt, out: v.out, options: [['Threads', 1], ['Hash', Number(v.hash)]],
      adjudication: v.adjudicate ? { winCp: 1000, winMoves: 4, drawCp: 10, drawMoves: 8, drawAfter: 80 } : null,
    }, { log: s => console.error(s) });
    const st = report.stats;
    console.log(`${report.games} games (${report.newGames} new, ${report.gamesPerMinute.toFixed(1)}/min). A: +${st.all.wins} =${st.all.draws} -${st.all.losses}, score ${st.all.score?.toFixed(3)}; pairs ${st.pairs.distinct} distinct, ${st.elo ? `Elo ${st.elo.value.toFixed(0)} [${st.elo.low?.toFixed(0)}, ${st.elo.high?.toFixed(0)}]` : st.eloNote}`);
    if (report.sprt) console.log(`SPRT [${sprt!.elo0}, ${sprt!.elo1}]: LLR ${report.sprt.llr.toFixed(2)} in [${report.sprt.lower.toFixed(2)}, ${report.sprt.upper.toFixed(2)}], ${report.sprt.decidedVerdict ? `decided ${report.sprt.decidedVerdict} at ${report.sprt.decidedAtPairs} pairs` : 'inconclusive'}; pentanomial ${report.sprt.counts.join('/')}`);
    if (report.failures.length) console.log(`${report.failures.length} pairs failed: ${report.failures.map(f => f.error).join('; ')}`);
    if (v.report) writeJson(v.report, report);
    return;
  }
  const c = commands[cmd];
  if (!c) throw new Error(`Unknown command "${cmd}". Try --help.`);
  await c.run(rest);
}

main().then(() => process.exit(0), e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
