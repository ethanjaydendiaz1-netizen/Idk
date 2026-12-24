// The strengths each kind of engine offers on the Play page. A level carries its own search limit, so the name a player picks
// and the search that is run cannot drift apart.
import { BOT_LEVELS } from '../../shared/variant-bot.ts';

export type EngineKind = 'stockfish' | 'lc0' | 'pawnocchio' | 'own' | 'student' | 'bot';
export interface Level { name: string; detail: string; nodes?: number; ms?: number }

const STOCKFISH: Level[] = [
  { name: 'Level 1', detail: '50 nodes a move', nodes: 50 }, { name: 'Level 2', detail: '400 nodes', nodes: 400 },
  { name: 'Level 3', detail: '3,000 nodes', nodes: 3_000 }, { name: 'Level 4', detail: '30,000 nodes', nodes: 30_000 },
  { name: 'Level 5', detail: '1 second a move', ms: 1000 },
];
const STUDENT: Level[] = [
  { name: 'Quick', detail: '2,000 nodes', nodes: 2_000 }, { name: 'Thinking', detail: '20,000 nodes', nodes: 20_000 }, { name: 'Deep', detail: '100,000 nodes', nodes: 100_000 },
];
/** A visitor's own engine may not stop mid-search (one without threads cannot), so its levels are times it keeps to itself. */
const OWN: Level[] = [
  { name: 'Quick', detail: '0.2 seconds a move', ms: 200 }, { name: '1 second', detail: '1 second a move', ms: 1000 },
  { name: '3 seconds', detail: '3 seconds a move', ms: 3000 }, { name: '10 seconds', detail: '10 seconds a move', ms: 10_000 },
];

/** The Grandmaster computer (a shop feature): one more level, ten times the search of the strongest free one. */
const GRANDMASTER: Partial<Record<EngineKind, Level>> = {
  stockfish: { name: 'Grandmaster', detail: '10 seconds a move', ms: 10_000 },
  pawnocchio: { name: 'Grandmaster', detail: '10 seconds a move', ms: 10_000 },
  student: { name: 'Grandmaster', detail: '1,000,000 nodes', nodes: 1_000_000 },
};

export function levelsOf(kind: EngineKind, grandmaster: boolean): Level[] {
  const free: Level[] = kind === 'stockfish' || kind === 'pawnocchio' ? STOCKFISH : kind === 'student' ? STUDENT : kind === 'own' ? OWN
    : kind === 'lc0' ? [{ name: 'One node', detail: 'the network’s first instinct', nodes: 1 }] : BOT_LEVELS.map(l => ({ name: l.name, detail: `depth ${l.o.depth}` }));
  const extra = grandmaster ? GRANDMASTER[kind] : undefined;
  return extra ? [...free, extra] : free;
}

/** The search a level asks for. */
export function limitOf(l: Level): { type: 'nodes' | 'movetime'; value: number } {
  if (l.ms !== undefined) return { type: 'movetime', value: l.ms };
  if (l.nodes !== undefined) return { type: 'nodes', value: l.nodes };
  throw new Error(`The level ${l.name} has no search limit.`);
}

/** Search threads for an engine built with WebAssembly threads: this computer's cores but one, for the page, and at most four. */
export const playThreads = () => Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
