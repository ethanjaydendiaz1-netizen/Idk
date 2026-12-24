// Who you can play against on the Play page. Every move an opponent returns is checked against the shared rules before it is
// played; an engine that answers with an illegal move or fails loses the game rather than having its move "fixed".
import { loadEngine } from '../../engine/load.ts';
import type { UciEngine } from '../../engine/uci-engine.ts';
import { playHuman } from '../../engine/human-player.ts';
import { matchPackage } from '../../shared/release.ts';
import { BOT_LEVELS, botMove } from '../../shared/variant-bot.ts';
import { legalMoves, type VariantId } from '../../shared/variants.ts';
import type { BuildItem } from '../analyse.tsx';
import { api } from '../lib.tsx';
import { assertEnginesAllowed, noteEngineUse } from '../fairplay.ts';
import { studentThread } from '../student-search.ts';
import { levelsOf, limitOf, playThreads, type EngineKind, type Level } from './levels.ts';
import { listMyEngines, startMyEngine, type MyEngine } from './my-engines.ts';

export interface OpponentSpec { id: string; name: string; tagline: string; kind: EngineKind; variants: VariantId[] | 'all'; levels: Level[]; build?: BuildItem; own?: MyEngine }
export interface Mover { move(variant: VariantId, startFen: string, moves: string[], fen: string, signal: AbortSignal): Promise<string>; dispose(): void }

/** The opponents this browser can play: approved browser engine builds from the server, plus the two built-in engines. */
export async function availableOpponents(grandmaster = false): Promise<OpponentSpec[]> {
  const out: OpponentSpec[] = [];
  try {
    const { items } = await api<{ items: BuildItem[] }>('/builds');
    for (const b of items) {
      if (b.status !== 'approved' || !b.runtime) continue;
      const pkg = matchPackage(b.runtime.files);
      if (!pkg) continue;
      if (pkg.family === 'stockfish-js') out.push({ id: b.id, name: `Stockfish ${b.version}${pkg.threaded ? ' (multi-threaded)' : ''}`, tagline: `The best-known chess engine, in a small build for browsers.${pkg.threaded ? ` Searches with ${playThreads()} thread${playThreads() === 1 ? '' : 's'} on this computer.` : ''}`, kind: 'stockfish', variants: ['standard', 'chess960'], levels: levelsOf('stockfish', grandmaster), build: b });
      // The practice partner was measured with this Stockfish build, so it plays only where that build is approved.
      if (pkg.id === 'stockfish-19-lite-single') out.push({ id: 'partner', name: 'Practice partner', tagline: 'Plays like a person of the rating you choose, with the good moves and the mistakes that go with it.', kind: 'human', variants: ['standard'], levels: levelsOf('human', false), build: b });
      if (pkg.family === 'wasi-uci') out.push({ id: b.id, name: `pawnocchio ${b.version}${pkg.threaded ? '' : ' (one thread)'}`, kind: 'pawnocchio', variants: ['standard', 'chess960'], levels: levelsOf('pawnocchio', grandmaster), build: b,
        tagline: `A strong engine that learned from nothing but its own games.${pkg.threaded ? ` Searches with ${playThreads()} thread${playThreads() === 1 ? '' : 's'} on this computer.` : ''} A 41 MB download the first time.` });
      if (pkg.family === 'zerofish') out.push({ id: b.id, name: 'Leela (Maia 1500 network)', tagline: 'A neural network that learned from people’s games, and plays like them.', kind: 'lc0', variants: ['standard'], levels: levelsOf('lc0', false), build: b });
    }
  } catch { /* offline or no server: the built-in opponents still work */ }
  for (const m of await listMyEngines()) out.push({ id: `own:${m.id}`, name: m.name, tagline: `Your engine, from ${m.fileName}${m.threads ? `, searching with ${playThreads()} thread${playThreads() === 1 ? '' : 's'}` : ''}. Saved in this browser only; nobody else can see it.`, kind: 'own', variants: m.chess960 ? ['standard', 'chess960'] : ['standard'], levels: levelsOf('own', false), own: m });
  // The ones people know first; the server lists builds in the order they were added.
  const rank: EngineKind[] = ['human', 'stockfish', 'pawnocchio', 'lc0', 'own'];
  out.sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind));
  out.push({ id: 'student', name: 'UCRN Student', tagline: 'The engine this site trains, with help from visitors’ computers.', kind: 'student', variants: ['standard'], levels: levelsOf('student', grandmaster) });
  out.push({ id: 'bot', name: 'Variant bot', tagline: 'Plays every mode on this page. In fog of war it sees only what you would see in its place.', kind: 'bot', variants: 'all', levels: levelsOf('bot', false) });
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
  const chosen = o.levels[level] ?? o.levels[0]!;
  if (chosen.rating !== undefined) {
    const engine = await loadEngine(o.build!.runtime!), rating = chosen.rating;
    return {
      async move(_v, _s, moves, fen, signal) {
        const [uci] = await Promise.all([playHuman(engine, rating, fen, moves, Math.random, signal), new Promise(r => setTimeout(r, 400))]);
        return uci;
      },
      dispose() { engine.dispose(); },
    };
  }
  const limit = limitOf(chosen);
  if (o.id === 'student') {
    const thread = studentThread();
    return {
      async move(_v, _s, _m, fen, signal) {
        const r = await thread.search(fen, limit.type === 'nodes' ? { nodes: limit.value } : { movetimeMs: limit.value }, signal);
        if (!r.best) throw new Error('The student engine found no move.');
        return r.best;
      },
      dispose: thread.dispose,
    };
  }
  const engine: UciEngine = o.own ? await startMyEngine(o.own.id) : await loadEngine(o.build!.runtime!);
  const pkg = o.build?.runtime ? matchPackage(o.build.runtime.files) : undefined;
  if ((o.own?.threads || pkg?.threaded) && engine.options.some(x => x.name === 'Threads')) engine.setOption('Threads', playThreads());
  let chess960 = false;
  return {
    async move(variant, startFen, moves, _fen, signal) {
      if (variant === 'chess960' && !chess960 && engine.options.some(x => x.name === 'UCI_Chess960')) { engine.setOption('UCI_Chess960', true); chess960 = true; }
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
