// Search-efficiency benchmark: nodes per second, effective branching factor, time to depth, thread scaling and memory, for any
// engine spec, on a fixed licence-free position set (the final positions of UCRN's built-in openings). These measure computation,
// not playing strength: a faster engine is not a stronger one, and NPS is not comparable across engines that count nodes differently.
import { execFileSync } from 'node:child_process';
import { GameState } from '../shared/game.ts';
import { OPENINGS, START_FEN } from '../shared/openings.ts';
import { parseInfo } from '../shared/uci.ts';
import type { SearchLimit } from '../engine/limits.ts';
import { EngineFactory } from './engines.ts';
import { hardware } from './match.ts';

export const BENCH_POSITIONS: string[] = OPENINGS.map(([, moves]) => { const g = new GameState(START_FEN); for (const m of moves.split(' ')) g.play(m); return g.fen; });

/** Resident memory (MB) of this process's child processes, from ps. Linux and macOS; null where ps is unavailable. */
export function childRssMb(): number | null {
  try {
    const out = execFileSync('ps', ['-o', 'rss=', '--ppid', String(process.pid)], { encoding: 'utf8' });
    return out.split('\n').filter(Boolean).reduce((a, l) => a + Number(l.trim()), 0) / 1024;
  } catch { return null; }
}

export interface BenchRow {
  spec: string; threads: number; hashMb: number; limit: SearchLimit; positions: number;
  nodes: number; ms: number; nps: number;
  /** Geometric mean over positions of (nodes at the last depth / nodes at the depth before), from the engine's own info lines. */
  ebf: number | null; meanDepth: number; rssMb: number | null;
}

export async function bench(spec: string, o: { threads: number; hashMb: number; limit: SearchLimit; positions?: string[]; factory?: EngineFactory }): Promise<BenchRow> {
  const factory = o.factory ?? new EngineFactory();
  const positions = o.positions ?? BENCH_POSITIONS;
  const engine = await factory.start(spec, [['Threads', o.threads], ['Hash', o.hashMb]]);
  try {
    let nodes = 0, ms = 0, depthSum = 0, logEbf = 0, ebfCount = 0;
    let rss: number | null = null;
    for (const fen of positions) {
      const r = await engine.analyse({ fen, limit: o.limit }, { wallTimeoutMs: 120_000 });
      if (r.completion !== 'complete') throw new Error(`${spec}: search ${r.completion}`);
      const infos = r.rawLines.map(parseInfo).filter(i => i && i.multipv === 1 && i.depth !== undefined && i.nodes !== undefined && i.bound === 'exact');
      const byDepth = new Map<number, number>();
      for (const i of infos) byDepth.set(i!.depth!, i!.nodes!);
      const depths = [...byDepth.keys()].sort((a, b) => a - b);
      const last = infos[infos.length - 1];
      // Use the engine's own final node count where it reports one; otherwise the limit.
      nodes += last?.nodes ?? (o.limit.type === 'nodes' ? o.limit.value : 0);
      ms += last?.timeMs ?? r.wallMs;
      depthSum += depths[depths.length - 1] ?? 0;
      if (depths.length >= 3) {
        const d = depths[depths.length - 1]!, p = depths[depths.length - 2]!;
        const ratio = byDepth.get(d)! / Math.max(1, byDepth.get(p)!);
        if (ratio > 0) { logEbf += Math.log(ratio); ebfCount++; }
      }
      rss = Math.max(rss ?? 0, childRssMb() ?? 0) || rss;
    }
    return { spec, threads: o.threads, hashMb: o.hashMb, limit: o.limit, positions: positions.length, nodes, ms, nps: Math.round(nodes * 1000 / Math.max(1, ms)),
      ebf: ebfCount ? Math.round(Math.exp(logEbf / ebfCount) * 100) / 100 : null, meanDepth: Math.round(depthSum / positions.length * 10) / 10, rssMb: rss === null ? null : Math.round(rss) };
  } finally { engine.dispose(); }
}

export { hardware };
