// The student engine in its own thread, so a long search (a depth or time limit, or many nodes) never freezes the page and
// Stop can end it at once (the page terminates this worker). One search at a time; each reply carries the request's id.
import { parseFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { compile, validateModel } from '../mini/model.ts';
import { Searcher, type SearchLimits } from '../mini/search.ts';
import model from '../../engines/student/model.json' with { type: 'json' };

const searcher = new Searcher(compile(validateModel(model)));
self.onmessage = (e: MessageEvent<{ id: number; fen: string; limits: SearchLimits }>) => {
  const { id, fen, limits } = e.data;
  try {
    const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
    const r = searcher.go(pos, [], limits);
    self.postMessage({ id, score: Math.round(r.score), best: r.best, pv: r.pv });
  } catch (x) { self.postMessage({ id, error: (x as Error).message }); }
};
