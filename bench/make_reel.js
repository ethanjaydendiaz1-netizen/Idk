// Records candidate rounds and keeps the ones with the best highlights for
// the replay viewer.  node bench/make_reel.js [--per 8] [--keep 6] [--style flex]
import { writeFileSync, mkdirSync } from 'node:fs';
import { recordRound } from './replay.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, a) => (i % 2 ? acc : [...acc, [v.replace(/^--/, ''), a[i + 1]]]), []));
const per = +(args.per || 8), keep = +(args.keep || 6);
const agent = args.style ? `agent:{"style":"${args.style}"}` : 'agent';
const setups = [['legacy', 'medium'], ['legacy', 'pu'], ['aggressive', 'small'], ['defensive', 'large'], ['legacy', 'large'], ['defensive', 'pu']];
const cands = [];
for (const [opp, arena] of setups) {
  for (let k = 0; k < per; k++) {
    const seed = 9000 + k * 7 + opp.length;
    const swap = k % 2 === 1;
    const r = recordRound(swap ? [opp, agent] : [agent, opp], seed, arena);
    r.meta.names = r.meta.names.map((n) => (n.startsWith('agent') ? 'agent' : n));
    const me = r.meta.names.indexOf('agent');
    const won = r.result.winner === me;
    const score = r.highlights.filter((h) => h.tank === me).reduce((s, h) => s + h.score, 0) + (won ? 3 : 0);
    cands.push({ r, score, opp, arena, won });
    process.stdout.write(`${opp}/${arena}/${seed}: ${won ? 'win' : 'no win'} score ${score.toFixed(1)} (${r.highlights.length} highlights)\n`);
  }
}
// best per setup first, then fill by score
cands.sort((a, b) => b.score - a.score);
const chosen = [], used = new Set();
for (const c of cands) if (!used.has(c.opp + c.arena) && chosen.length < keep) { chosen.push(c); used.add(c.opp + c.arena); }
for (const c of cands) if (chosen.length < keep && !chosen.includes(c)) chosen.push(c);
mkdirSync('viewer', { recursive: true });
writeFileSync('viewer/replays.json', JSON.stringify(chosen.map((c) => c.r)));
console.log('kept', chosen.map((c) => `${c.opp}/${c.arena} ${c.score.toFixed(1)}`).join(', '));
