// Compare two benchmark result folders as markdown tables.
//   node bench/compare.js v1 v2 [--arena medium]
// Wins and losses are compared with a two-sided two-proportion z-test.
import { readFileSync, existsSync } from 'node:fs';

const [A, B] = process.argv.slice(2, 4);
const ai = process.argv.indexOf('--arena');
const arena = ai > 0 ? process.argv[ai + 1] : null;
const OPPS = ['legacy', 'aggressive', 'defensive', 'random', 'stationary'];

const load = (label, opp) => {
  const f = `bench/results/${label}/${opp}.json`;
  if (!existsSync(f)) return null;
  const j = JSON.parse(readFileSync(f, 'utf8'));
  const s = arena ? j.byArena[arena] : j.overall;
  return s ? { me: s.agent, them: s[opp] } : null;
};

function erf(x) { // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
export function pTwo(k1, n1, k2, n2) {
  const p = (k1 + k2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return 1;
  const z = (k2 / n2 - k1 / n1) / se;
  return 1 - erf(Math.abs(z) / Math.SQRT2);
}
const pct = (v) => (100 * v).toFixed(1) + '%';
const pv = (p) => (p < 0.001 ? '<0.001' : p.toFixed(3));

console.log(`### ${A} → ${B}${arena ? ` (${arena} arena)` : ' (all arenas)'}\n`);
console.log('| Opponent | Win ' + A + ' | Win ' + B + ' | p | Loss ' + A + ' | Loss ' + B + ' | p | Draw ' + B + ' | Accuracy | Self-kill | Shots/round | Power-ups/round |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const opp of OPPS) {
  const a = load(A, opp), b = load(B, opp);
  if (!a || !b) continue;
  const n1 = a.me.rounds, n2 = b.me.rounds;
  const w1 = Math.round(a.me.winRate * n1), w2 = Math.round(b.me.winRate * n2);
  const l1 = Math.round(a.me.lossRate * n1), l2 = Math.round(b.me.lossRate * n2);
  console.log(`| ${opp} | ${pct(a.me.winRate)} | **${pct(b.me.winRate)}** | ${pv(pTwo(w1, n1, w2, n2))} | ${pct(a.me.lossRate)} | **${pct(b.me.lossRate)}** | ${pv(pTwo(l1, n1, l2, n2))} | ${pct(b.me.drawRate)} | ${pct(a.me.accuracy)} → ${pct(b.me.accuracy)} | ${pct(a.me.selfKillRate)} → ${pct(b.me.selfKillRate)} | ${a.me.shotsPerRound.toFixed(1)} → ${b.me.shotsPerRound.toFixed(1)} | ${a.me.powerupsPerRound.toFixed(2)} → ${b.me.powerupsPerRound.toFixed(2)} |`);
}
console.log(`\nRounds per cell: ${load(A, 'legacy')?.me.rounds ?? '?'} (${A}), ${load(B, 'legacy')?.me.rounds ?? '?'} (${B}). Win/loss p-values: two-proportion z-test.`);
