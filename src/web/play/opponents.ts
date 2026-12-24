// Who you can play against on the Play page. Every move an opponent returns is checked against the shared rules before it is
// played; an engine that answers with an illegal move or fails loses the game rather than having its move "fixed".
import { parseFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { loadEngine } from '../../engine/load.ts';
import type { UciEngine } from '../../engine/uci-engine.ts';
import { compile, materialModel } from '../../mini/model.ts';
import { Searcher } from '../../mini/search.ts';
import { matchPackage } from '../../shared/release.ts';
import { BOT_LEVELS, botMove } from '../../shared/variant-bot.ts';
import { legalMoves, type VariantId } from '../../shared/variants.ts';
import type { BuildItem } from '../analyse.tsx';
import { api } from '../lib.tsx';
import { assertEnginesAllowed, noteEngineUse } from '../fairplay.ts';
import { listMyEngines, startMyEngine, type MyEngine } from './my-engines.ts';

export type EngineKind = 'stockfish' | 'lc0' | 'pawnocchio' | 'own' | 'student' | 'bot';
export interface Level { name: string; detail: string }
export interface OpponentSpec { id: string; name: string; tagline: string; kind: EngineKind; variants: VariantId[] | 'all'; levels: Level[]; build?: BuildItem; own?: MyEngine }
export interface Mover { move(variant: VariantId, startFen: string, moves: string[], fen: string, signal: AbortSignal): Promise<string>; dispose(): void }

const STOCKFISH_LEVELS = [
  { name: 'Level 1', detail: '50 nodes a move', nodes: 50 }, { name: 'Level 2', detail: '400 nodes', nodes: 400 },
  { name: 'Level 3', detail: '3,000 nodes', nodes: 3_000 }, { name: 'Level 4', detail: '30,000 nodes', nodes: 30_000 },
  { name: 'Level 5', detail: '1 second a move', ms: 1000 },
];
/** A visitor's own engine may not stop mid-search (one without threads cannot), so its levels are times it keeps to itself. */
const OWN_LEVELS = [
  { name: 'Quick', detail: '0.2 seconds a move', ms: 200 }, { name: '1 second', detail: '1 second a move', ms: 1000 },
  { name: '3 seconds', detail: '3 seconds a move', ms: 3000 }, { name: '10 seconds', detail: '10 seconds a move', ms: 10_000 },
];
const STUDENT_LEVELS = [{ name: 'Quick', detail: '2,000 nodes', nodes: 2_000 }, { name: 'Thinking', detail: '20,000 nodes', nodes: 20_000 }, { name: 'Deep', detail: '100,000 nodes', nodes: 100_000 }];

/** Search threads for an engine built with WebAssembly threads: this computer's cores but one, for the page, and at most four. */
export const playThreads = () => Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 2) - 1));

/** The Grandmaster computer feature (shop): one more level, ten times the strongest free one, searched on this computer. */
const GM_STOCKFISH = { name: 'Grandmaster', detail: '10 seconds a move', ms: 10_000 };
const GM_STUDENT = { name: 'Grandmaster', detail: '1,000,000 nodes', nodes: 1_000_000 };

/** The opponents this browser can play: approved browser engine builds from the server, plus the two built-in engines. */
export async function availableOpponents(grandmaster = false): Promise<OpponentSpec[]> {
  const out: OpponentSpec[] = [];
  try {
    const { items } = await api<{ items: BuildItem[] }>('/builds');
    for (const b of items) {
      if (b.status !== 'approved' || !b.runtime) continue;
      const pkg = matchPackage(b.runtime.files);
      if (!pkg) continue;
      if (pkg.family === 'stockfish-js') out.push({ id: b.id, name: `Stockfish ${b.version}${pkg.threaded ? ' (multi-threaded)' : ''}`, tagline: `Alpha-beta search with an NNUE network: millions of positions, pruned to a handful of lines.${pkg.threaded ? ` Searches with ${playThreads()} thread${playThreads() === 1 ? '' : 's'} on this computer.` : ''}`, kind: 'stockfish', variants: ['standard', 'chess960'], levels: grandmaster ? [...STOCKFISH_LEVELS, GM_STOCKFISH] : STOCKFISH_LEVELS, build: b });
      if (pkg.family === 'wasi-uci') out.push({ id: b.id, name: `pawnocchio ${b.version}${pkg.threaded ? '' : ' (one thread)'}`, kind: 'pawnocchio', variants: ['standard', 'chess960'], levels: grandmaster ? [...STOCKFISH_LEVELS, GM_STOCKFISH] : STOCKFISH_LEVELS, build: b,
        tagline: `An NNUE engine written in Zig, its network trained from zero on its own games.${pkg.threaded ? ` Searches with ${playThreads()} thread${playThreads() === 1 ? '' : 's'} on this computer.` : ''} A 41 MB download the first time.` });
      if (pkg.family === 'zerofish') out.push({ id: b.id, name: 'Leela (Maia 1500 network)', tagline: 'A neural network trained on human games, guiding a tree search.', kind: 'lc0', variants: ['standard'], levels: [{ name: 'One node', detail: 'the network’s first instinct' }], build: b });
    }
  } catch { /* offline or no server: the built-in opponents still work */ }
  for (const m of await listMyEngines()) out.push({ id: `own:${m.id}`, name: m.name, tagline: `Your engine, from ${m.fileName}${m.threads ? `, searching with ${playThreads()} thread${playThreads() === 1 ? '' : 's'}` : ''}. Saved in this browser only; nobody else can see it.`, kind: 'own', variants: m.chess960 ? ['standard', 'chess960'] : ['standard'], levels: OWN_LEVELS, own: m });
  out.push({ id: 'student', name: 'UCRN Student', tagline: 'The engine this network trains: alpha-beta search over a learned evaluation (here, material values).', kind: 'student', variants: ['standard'], levels: grandmaster ? [...STUDENT_LEVELS, GM_STUDENT] : STUDENT_LEVELS });
  out.push({ id: 'bot', name: 'Variant bot', tagline: 'A small search that knows every mode on this page, fog of war included, and never peeks through the fog.', kind: 'bot', variants: 'all', levels: BOT_LEVELS.map(l => ({ name: l.name, detail: `depth ${l.o.depth}` })) });
  return out;
}

export const plays = (o: OpponentSpec, v: VariantId) => o.variants === 'all' || o.variants.includes(v);

/** Starts an opponent at a level. Engines load once and are reused for the whole game. */
export async function startOpponent(o: OpponentSpec, level: number): Promise<Mover> {
  assertEnginesAllowed();
  const mover = await startMover(o, level);
  // Every search checks again: a rated game started in another tab switches the site's engines off at once.
  return { move: (...a) => { assertEnginesAllowed(); noteEngineUse(); return mover.move(...a); }, dispose: () => mover.dispose() };
}

async function startMover(o: OpponentSpec, level: number): Promise<Mover> {
  if (o.id === 'bot') {
    const lv = BOT_LEVELS[level] ?? BOT_LEVELS[1]!;
    return {
      async move(variant, _s, _m, fen) {
        await new Promise(r => setTimeout(r, 250)); // let the board draw the last move first
        const r = botMove(variant, fen, lv.o);
        if (!r) throw new Error('The bot found no move.');
        return r.move;
      },
      dispose() {},
    };
  }
  if (o.id === 'student') {
    const lv = STUDENT_LEVELS[level] ?? STUDENT_LEVELS[0]!;
    const searcher = new Searcher(compile(materialModel()));
    return {
      async move(_v, _s, _m, fen) {
        await new Promise(r => setTimeout(r, 120));
        const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
        const r = searcher.go(pos, [], { nodes: lv.nodes });
        if (!r.best) throw new Error('The student engine found no move.');
        return r.best;
      },
      dispose() {},
    };
  }
  const engine: UciEngine = o.own ? await startMyEngine(o.own.id) : await loadEngine(o.build!.runtime!);
  const pkg = o.build?.runtime ? matchPackage(o.build.runtime.files) : undefined;
  if ((o.own?.threads || pkg?.threaded) && engine.options.some(x => x.name === 'Threads')) engine.setOption('Threads', playThreads());
  const lv: { ms?: number; nodes?: number } | undefined = (o.own ? OWN_LEVELS : STOCKFISH_LEVELS)[level];
  let chess960 = false;
  return {
    async move(variant, startFen, moves, _fen, signal) {
      if (variant === 'chess960' && !chess960 && engine.options.some(x => x.name === 'UCI_Chess960')) { engine.setOption('UCI_Chess960', true); chess960 = true; }
      const limit = o.kind === 'lc0' ? { type: 'nodes' as const, value: 1 } : lv?.ms ? { type: 'movetime' as const, value: lv.ms } : { type: 'nodes' as const, value: lv?.nodes ?? 400 };
      const r = await engine.analyse({ fen: startFen, moves, limit }, { signal, wallTimeoutMs: 60_000 });
      if (r.completion !== 'complete' || !r.bestMove) throw new Error(`${o.name} did not finish its search (${r.completion}).`);
      return r.bestMove;
    },
    dispose() { engine.dispose(); },
  };
}

/** Checks an opponent's move; Chess960 engines and the student may spell castling the other way, which is translated, never guessed. */
export function checkedMove(variant: VariantId, fen: string, uci: string): string | null {
  const legal = legalMoves(variant, fen);
  if (legal.includes(uci)) return uci;
  // e1g1 for king-to-square or e1h1 for king-takes-rook: same castle, the other spelling.
  const pairs: Record<string, string> = { e1g1: 'e1h1', e1c1: 'e1a1', e8g8: 'e8h8', e8c8: 'e8a8', e1h1: 'e1g1', e1a1: 'e1c1', e8h8: 'e8g8', e8a8: 'e8c8' };
  const alt = pairs[uci];
  return alt && legal.includes(alt) ? alt : null;
}
