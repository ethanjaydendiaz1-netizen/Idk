// The engine behind game review, run in this tab: an approved Stockfish build when the server offers one (two lines per
// position, so "great" moves can be found), else the built-in student engine (one line). The site's engine lock applies:
// while you play an online game, no review runs in any tab of this browser.
import { parseFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { loadEngine } from '../engine/load.ts';
import type { UciEngine } from '../engine/uci-engine.ts';
import { compile, materialModel } from '../mini/model.ts';
import { MATE, MATE_BOUND, Searcher } from '../mini/search.ts';
import { matchPackage } from '../shared/release.ts';
import { terminalEval, type PositionEval } from '../shared/review.ts';
import { summarise } from '../shared/uci.ts';
import type { BuildItem } from './analyse.tsx';
import { api } from './lib.tsx';
import { assertEnginesAllowed, noteEngineUse } from './fairplay.ts';

export interface ReviewEngine { name: string; twoLines: boolean; budget: string; evaluate(fen: string, signal: AbortSignal): Promise<PositionEval>; dispose(): void }

/** Standard review and the Deep review perk: ten times the search, and three lines with Stockfish. */
const BUDGET = { stockfish: { standard: 150_000, deep: 1_500_000 }, student: { standard: 20_000, deep: 200_000 } };

export async function startReviewEngine(deep: boolean, prefer: 'stockfish' | 'student' = 'stockfish'): Promise<ReviewEngine> {
  assertEnginesAllowed();
  if (prefer === 'stockfish') {
    try {
      const { items } = await api<{ items: BuildItem[] }>('/builds');
      const b = items.find(x => x.status === 'approved' && x.runtime && matchPackage(x.runtime.files)?.family === 'stockfish-js');
      if (b) return await stockfish(b, deep);
    } catch { /* offline or no build: the student engine still works */ }
  }
  return student(deep);
}

async function stockfish(b: BuildItem, deep: boolean): Promise<ReviewEngine> {
  const engine: UciEngine = await loadEngine(b.runtime!);
  const nodes = BUDGET.stockfish[deep ? 'deep' : 'standard'];
  return {
    name: `Stockfish ${b.version}`, twoLines: true, budget: `${nodes.toLocaleString()} nodes a position, ${deep ? 3 : 2} lines`,
    async evaluate(fen, signal) {
      assertEnginesAllowed(); noteEngineUse();
      const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
      const end = terminalEval(pos);
      if (end) return end;
      const r = await engine.analyse({ fen, limit: { type: 'nodes', value: nodes }, multipv: deep ? 3 : 2 }, { signal, wallTimeoutMs: 120_000 });
      if (r.completion !== 'complete') throw new Error(`The engine did not finish (${r.completion}).`);
      const lines = summarise(r.rawLines);
      const one = lines[0], two = lines[1];
      if (!one?.score) throw new Error('The engine gave no score.');
      const of = (l: typeof one) => (l.score!.type === 'mate' ? { cp: 0, mate: l.score!.value } : { cp: l.score!.value, mate: null });
      return { ...of(one), best: r.bestMove ?? one.pv[0] ?? null, pv: one.pv, second: two?.score && two.pv[0] ? { move: two.pv[0], ...of(two) } : null };
    },
    dispose() { engine.dispose(); },
  };
}

function student(deep: boolean): ReviewEngine {
  const searcher = new Searcher(compile(materialModel()));
  const nodes = BUDGET.student[deep ? 'deep' : 'standard'];
  return {
    name: 'UCRN Student (material only)', twoLines: false, budget: `${nodes.toLocaleString()} nodes a position, 1 line`,
    async evaluate(fen) {
      assertEnginesAllowed(); noteEngineUse();
      const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
      const end = terminalEval(pos);
      if (end) return end;
      await new Promise(r => setTimeout(r, 0)); // keep the page responsive between positions
      const r = searcher.go(pos, [], { nodes });
      const mate = Math.abs(r.score) >= MATE_BOUND ? Math.sign(r.score) * Math.ceil((MATE - Math.abs(r.score)) / 2) : null;
      return { cp: mate === null ? r.score : 0, mate, best: r.best, pv: r.pv };
    },
    dispose() {},
  };
}
