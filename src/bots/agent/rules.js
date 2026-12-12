// Rule adapter: reads the live game rules (custom rules, chaos modifiers, overtime) and readjusts a bot.
// The measure is the threat ratio: shell speed relative to tank speed. Fast shells or slow tanks mean
// escapes are rarer and narrower.
//
// Measured (A/B, 8 runs x 8 matches over fast, railgun and glacier):
//  - Keeping more distance (standoff, spacing, point-blank zone x ratio) made bots WORSE in every form
//    tried (linear, square root, distance-only, clearance-only): kills fell by up to a third and deaths
//    barely moved, because the planner already simulates the real shell speed. It stays opt-in
//    (P.ruleDistance) for experiments.
//  - Searching harder when trapped (doom-boost search x ratio) made bots better: 304 kills / 298 deaths
//    vs 245 / 315; Flexer 138 / 79 vs 82 / 101. That is the default.
const BASE = { bulletSpeed: 175, tankSpeed: 80, bulletRadius: 2.5 };
const SCALED = ['standoff', 'minStandoff', 'spaceDist', 'pbDist', 'pressMinDist', 'retreatDist'];

export function threatRatio(cfg) {
  const shell = (cfg.bulletSpeed || BASE.bulletSpeed) / BASE.bulletSpeed;
  const tank = Math.max(0.4, (cfg.tankSpeed || BASE.tankSpeed) / BASE.tankSpeed);
  return Math.max(0.75, Math.min(1.8, shell / tank));
}

export function adaptToRules(P, base, cfg) {
  const r = threatRatio(cfg);
  // The last-resort escape search (planner doom boost) grows with the ratio.
  P.ruleBoost = r > 1 ? r : 1;
  if (!P.ruleDistance) return r;
  const d = Math.pow(r, P.ruleExp ?? 0.5);
  for (const k of (P.ruleKeys || SCALED)) if (typeof base[k] === 'number') P[k] = base[k] * d;
  if (P.ruleClear === false) return r;
  if (typeof base.comfort === 'number') P.comfort = base.comfort * Math.sqrt(r);
  if (typeof base.safety === 'number') P.safety = base.safety + Math.max(0, (cfg.bulletRadius || BASE.bulletRadius) - BASE.bulletRadius) * 0.5 + (r > 1 ? (r - 1) * 1.5 : 0);
  return r;
}

export function ruleBase(P) {
  const out = {};
  for (const k of [...SCALED, 'comfort', 'safety']) if (typeof P[k] === 'number') out[k] = P[k];
  return out;
}
