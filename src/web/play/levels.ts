// The strengths each kind of engine offers on the Play page. A level carries its own search limit, so the name a player picks
// and the search that is run cannot drift apart.
import { BOT_LEVELS } from '../../shared/variant-bot.ts';

export type EngineKind = 'human' | 'stockfish' | 'lc0' | 'pawnocchio' | 'own' | 'student' | 'bot';
/** `detail` is a sentence for the person choosing. */
export interface Level { name: string; detail: string; nodes?: number; ms?: number; /** Plays as people with this rating do. */ rating?: number }

const looks = (nodes: number) => `Looks at ${nodes.toLocaleString('en')} positions before each move.`, thinks = (s: string) => `Thinks for ${s} before each move.`;
/** Ratings from 600 to 2400, all within what the model was measured on. */
const HUMAN: Level[] = Array.from({ length: 10 }, (_, i) => 600 + 200 * i).map(rating => ({ name: `Rated ${rating}`, rating, detail: `Chooses moves the way people rated about ${rating} on Lichess do, mistakes included.` }));
const STOCKFISH: Level[] = [50, 400, 3_000, 30_000].map((nodes, i): Level => ({ name: `Level ${i + 1}`, detail: looks(nodes), nodes })).concat({ name: 'Level 5', detail: thinks('a second'), ms: 1000 });
const STUDENT: Level[] = [['Quick', 2_000], ['Thinking', 20_000], ['Deep', 100_000]].map(([name, nodes]) => ({ name: name as string, detail: looks(nodes as number), nodes: nodes as number }));
/** A visitor's own engine may not stop mid-search (one without threads cannot), so its levels are times it keeps to itself. */
const OWN: Level[] = [
  { name: 'Quick', detail: thinks('a fifth of a second'), ms: 200 }, { name: '1 second', detail: thinks('a second'), ms: 1000 },
  { name: '3 seconds', detail: thinks('3 seconds'), ms: 3000 }, { name: '10 seconds', detail: thinks('10 seconds'), ms: 10_000 },
];

/** The Grandmaster computer (a shop feature): one more level, ten times the search of the strongest free one. */
const GRANDMASTER: Partial<Record<EngineKind, Level>> = {
  stockfish: { name: 'Grandmaster', detail: thinks('10 seconds'), ms: 10_000 },
  pawnocchio: { name: 'Grandmaster', detail: thinks('10 seconds'), ms: 10_000 },
  student: { name: 'Grandmaster', detail: looks(1_000_000), nodes: 1_000_000 },
};

export function levelsOf(kind: EngineKind, grandmaster: boolean): Level[] {
  const free: Level[] = kind === 'human' ? HUMAN : kind === 'stockfish' || kind === 'pawnocchio' ? STOCKFISH : kind === 'student' ? STUDENT : kind === 'own' ? OWN
    : kind === 'lc0' ? [{ name: 'One node', detail: 'Plays the network’s first instinct.', nodes: 1 }] : BOT_LEVELS.map(l => ({ name: l.name, detail: `Looks ${l.o.depth} ${l.o.depth === 1 ? 'turn' : 'turns'} ahead${l.o.noise ? ', and slips now and then' : ''}.` }));
  const extra = grandmaster ? GRANDMASTER[kind] : undefined;
  return extra ? [...free, extra] : free;
}

const KEY = 'ucrn-strength';
const kept = (): Record<string, unknown> => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
/** The strength last played at this kind of engine in this browser, else a gentle one. */
export function usualLevel(kind: EngineKind, levels: Level[]): number {
  const v = kept()[kind];
  return Math.min(levels.length - 1, Number.isInteger(v) && (v as number) >= 0 ? v as number : kind === 'human' ? 2 : 1);
}
export function rememberLevel(kind: EngineKind, level: number) { try { localStorage.setItem(KEY, JSON.stringify({ ...kept(), [kind]: level })); } catch { /* storage off */ } }

/** The search a level asks for. */
export function limitOf(l: Level): { type: 'nodes' | 'movetime'; value: number } {
  if (l.ms !== undefined) return { type: 'movetime', value: l.ms };
  if (l.nodes !== undefined) return { type: 'nodes', value: l.nodes };
  throw new Error(`The level ${l.name} has no search limit.`);
}

/** Search threads for an engine built with WebAssembly threads: this computer's cores but one, for the page, and at most four. */
export const playThreads = () => Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
