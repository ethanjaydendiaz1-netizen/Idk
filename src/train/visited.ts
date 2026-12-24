// Training positions from the engine's own search. A static evaluation is asked about positions a game never reaches: pieces left
// hanging, one side a rook up, odd exchanges half way through. A model trained only on positions from games meets those for the
// first time while playing, and the larger the model, the less its answers there can be trusted. So: search from positions of
// an existing dataset with the model as it is, take a sample of the positions it was asked about, have a stronger engine score
// them, and train on both sets together. (In imitation learning this is dataset aggregation, "DAgger": Ross, Gordon and
// Bagnell, 2011, https://arxiv.org/abs/1011.0686.)
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { SearchLimit } from '../engine/limits.ts';
import { compile, type EvalModel } from '../mini/model.ts';
import { Searcher } from '../mini/search.ts';
import { summarise } from '../shared/uci.ts';
import { EngineFactory } from './engines.ts';
import { loadPacked, PackedWriter, placementOf, type PackedManifest } from './packed.ts';
import { deriveSeed, rng } from './rng.ts';

export interface VisitedOptions {
  /** A packed dataset whose training positions the searches start from. */ data: string;
  model: EvalModel; /** Names the model in the manifest: its file's SHA-256, or "material". */ modelId: string;
  teacher: string; teacherLimit: SearchLimit;
  /** Nodes of the model's own search from each start, and how many of the positions it asked about are kept. */ nodes: number; perRoot: number;
  /** Positions wanted. */ count: number; seed: number; note: string;
}
const MAX_CP = 3000;

/** The position, if it is one that a game could reach and somebody can move in. */
function playable(placement: string, white: boolean): Chess | null {
  const setup = parseFen(`${placement} ${white ? 'w' : 'b'} - - 0 1`);
  if (setup.isErr) return null;
  const pos = Chess.fromSetup(setup.value);
  return pos.isErr || !pos.value.hasDests() ? null : pos.value;
}

export async function visitedPositions(o: VisitedOptions, dir: string, log: (s: string) => void = () => {}): Promise<PackedManifest> {
  const { manifest: from, data } = loadPacked(o.data, 'train');
  // The same seed and fractions as the source, so a pawn structure is in the same split in both and no test position leaks in.
  const { seed: splitSeed, valFraction, testFraction } = from.options;
  const writer = new PackedWriter(dir, { seed: splitSeed, valFraction, testFraction });
  const evaluate = compile(o.model), random = rng(deriveSeed(o.seed, 'visited'));
  const factory = new EngineFactory();
  let teacher = await factory.start(o.teacher), failures = 0, starts = 0;
  const t0 = Date.now();
  let told = t0;
  try {
    while (writer.kept < o.count) {
      const i = Math.floor(random() * data.n), root = playable(placementOf(data.feats.subarray(data.offsets[i]!, data.offsets[i + 1]!)), !!data.white[i]);
      if (!root) continue;
      starts++;
      // A uniform sample of the positions the search evaluates.
      const sample: { feats: number[]; white: boolean }[] = [];
      let asked = 0;
      new Searcher((feats, n, white) => {
        const slot = asked++ < o.perRoot ? asked - 1 : Math.floor(random() * asked);
        if (slot < o.perRoot) sample[slot] = { feats: [...feats.subarray(0, n)], white };
        return evaluate(feats, n, white);
      }).go(root, [], { nodes: o.nodes });
      try { await teacher.newGame(); } catch { /* restarted below */ }
      for (const p of sample) {
        const placement = placementOf(p.feats);
        if (writer.has(placement, p.white)) { writer.drop('duplicate'); continue; }
        const pos = playable(placement, p.white);
        if (!pos || pos.isCheck()) { writer.drop('not playable'); continue; }
        let lines: string[];
        try { lines = (await teacher.analyse({ fen: `${placement} ${p.white ? 'w' : 'b'} - - 0 1`, limit: o.teacherLimit }, { wallTimeoutMs: 60_000 })).rawLines; } catch (e) {
          // The teacher could not take this position. Start it afresh and leave the position out; many in a row mean something else is wrong.
          if (++failures > 100 + starts / 10) throw new Error(`the teacher failed on ${failures} positions; the last error was: ${(e as Error).message}`);
          writer.drop('teacher failed'); teacher.dispose(); teacher = await factory.start(o.teacher); continue;
        }
        const best = summarise(lines).find(l => l.multipv === 1);
        if (!best?.score) { writer.drop('no score'); continue; }
        const mover = best.score.type === 'cp' ? Math.max(-MAX_CP, Math.min(MAX_CP, best.score.value)) : best.score.value > 0 ? MAX_CP : -MAX_CP;
        writer.add({ feats: p.feats, cp: p.white ? mover : -mover, white: p.white, depth: Math.min(255, best.depth ?? 0), placement });
      }
      if (Date.now() - told >= 30_000) { told = Date.now(); log(`${writer.kept} positions from ${starts} searches (${Math.round(writer.kept / ((Date.now() - t0) / 1000))}/s)`); }
    }
  } finally { teacher.dispose(); factory.dispose(); }
  const id = factory.identity(o.teacher);
  return writer.finish([{ dataset: from.version, model: o.modelId, teacher: o.teacher, teacherSha256: id?.sha256 ?? null, teacherLimit: o.teacherLimit, searches: starts, note: o.note }],
    { seed: splitSeed, valFraction, testFraction, sampleSeed: o.seed, nodes: o.nodes, perRoot: o.perRoot, count: o.count, maxAbsCp: MAX_CP });
}
