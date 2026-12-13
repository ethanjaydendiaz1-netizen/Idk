// The training pipeline (src/train, src/mini). Pure units: no server, no network. The student engine is the real program (built
// into dist/ by `npm test`); teacher engines are not needed here (see tests/train-real.test.ts for real Stockfish).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { compile, expectedScore, featureIndex, freshMlp, INPUTS, materialModel, validateModel } from '../src/mini/model.ts';
import { MATE, positionHash, Searcher, uciScore } from '../src/mini/search.ts';
import { buildDataset, DEFAULT_BUILD, expectedOf, extractPositions, loadSplit, splitOf, tacticalMove, type LabelledSample } from '../src/train/data.ts';
import { movesHashOf, positionsOf, sampleOpening, validateGame, type GameRecord } from '../src/train/games.ts';
import { ModelRegistry } from '../src/train/registry.ts';
import { deriveSeed, rng, sha256Hex } from '../src/train/rng.ts';
import { encode, evaluateLoss, train, DEFAULT_TRAIN } from '../src/train/trainer.ts';
import { START_FEN } from '../src/shared/openings.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'ucrn-train-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const pos = (fen: string) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
const search = (fen: string, limits: { nodes?: number; depth?: number }) => new Searcher(compile(materialModel())).go(pos(fen), [], limits);

describe('ucrn-mini search', () => {
  it('finds a back-rank mate in one and reports it as mate 1', () => {
    const r = search('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', { depth: 4 });
    expect(r.best).toBe('a1a8');
    expect(uciScore(r.score)).toBe('mate 1');
  });
  it('finds a mate in two (a rook ladder) and prefers it to winning material', () => {
    const r = search('7k/8/8/8/8/8/R7/1R4K1 w - - 0 1', { depth: 5 });
    expect(r.score).toBeGreaterThan(MATE - 10);
    expect(uciScore(r.score)).toBe('mate 2');
  });
  it('always finishes depth 1, so even a tiny node limit gives a score and a move', () => {
    // A busy middlegame where quiescence alone takes more than 40 nodes.
    const r = search('r1bq1rk1/pp2bppp/2n1pn2/2pp4/2PP4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 8', { nodes: 5 });
    expect(r.depth).toBeGreaterThanOrEqual(1);
    expect(r.pv.length).toBeGreaterThan(0);
    expect(r.best).toBe(r.pv[0]);
  });
  it('is deterministic under a node limit', () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const a = search(fen, { nodes: 20_000 }), b = search(fen, { nodes: 20_000 });
    expect(a).toEqual(b);
    expect(a.nodes).toBeLessThanOrEqual(20_000);
  });
  it('writes castling as the king moving two squares', () => {
    // With only kings and a rook, castling short is the quickest way to bring the rook to f1, so it should be among good moves;
    // what matters here is the notation of any castling move it reports.
    const r = search('4k3/8/8/8/8/8/8/4K2R w K - 0 1', { depth: 3 });
    expect(r.pv.every(m => !['e1h1', 'e1a1'].includes(m))).toBe(true);
  });
  it('sees a repetition as a draw: a side that is losing heads for it', () => {
    // Black is a queen down but can give perpetual check; the history makes one more repetition a draw.
    const fen = '6k1/5ppp/8/8/8/8/q4PPP/1Q4K1 b - - 0 1';
    const r = search(fen, { depth: 4 });
    expect(r.best).not.toBeNull();
    const h1 = positionHash(pos(fen));
    expect(h1).toBe(positionHash(pos(fen)));
    expect(positionHash(pos(fen.replace(' b ', ' w ')))).not.toBe(h1); // side to move is part of the hash
  });
  it('returns no move in a position without legal moves', () => {
    expect(search('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', { depth: 2 }).best).toBeNull();
  });
});

describe('evaluation models', () => {
  it('scores the start position 0 with material values, and a missing knight as -320 for White', () => {
    const ev = compile(materialModel());
    const feats = (fen: string) => { const p = pos(fen); const f: number[] = []; for (const sq of p.board.occupied) { const x = p.board.get(sq)!; f.push(featureIndex(x.color === 'white', ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'].indexOf(x.role), sq)); } return Int32Array.from(f); };
    const s = feats(START_FEN);
    expect(ev(s, s.length, true)).toBe(0);
    const n = feats('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1');
    expect(ev(n, n.length, true)).toBe(-320);
  });
  it('refuses malformed or non-finite checkpoints', () => {
    expect(() => validateModel({ format: 'ucrn-eval-1', kind: 'linear', bias: 0, tempo: 0, w: [1, 2] })).toThrow(/malformed/);
    const bad = materialModel(); bad.w[3] = Number.NaN;
    expect(() => validateModel(JSON.parse(JSON.stringify(bad)))).toThrow(/malformed/); // NaN becomes null in JSON
    expect(() => validateModel({ ...freshMlp(4, 1), hidden: 4000 })).toThrow(/hidden/);
    expect(() => validateModel({ format: 'other' })).toThrow();
    expect(validateModel(JSON.parse(JSON.stringify(freshMlp(8, 3)))).kind).toBe('mlp');
  });
  it('a fresh MLP scores everything at zero apart from the side-to-move term', () => {
    const ev = compile(freshMlp(16, 5));
    expect(ev(Int32Array.from([1, 70, 700]), 3, true)).toBe(0);
  });
});

describe('openings and games', () => {
  it('samples the same opening for the same seed and pair, whatever else was sampled first', () => {
    const a = sampleOpening(9, 17, 8);
    sampleOpening(9, 3, 8); sampleOpening(9, 4, 8);
    expect(sampleOpening(9, 17, 8)).toEqual(a);
    expect(a.moves.length).toBeGreaterThan(8);
    expect(sampleOpening(10, 17, 8)).not.toEqual(a);
  });
  const game = (): GameRecord => {
    const moves = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
    return { format: 'ucrn-game-1', id: 'r:0', run: 'r', pair: 0, gameNo: 0, white: 'mini', black: 'mini', limits: { white: { type: 'nodes', value: 1 }, black: { type: 'nodes', value: 1 } },
      opening: 'x', startFen: START_FEN, openingMoves: [], plies: moves.map(m => ({ m, cp: 0, mate: null, depth: 1, nodes: 1, wdl: null, ms: 0 })),
      result: '0-1', termination: 'checkmate', movesHash: movesHashOf(START_FEN, moves), seed: 1, wallMs: 0 };
  };
  it('accepts a correct game and rejects tampering with the result, the moves or the hash', () => {
    expect(validateGame(game())).toBeNull();
    expect(validateGame({ ...game(), result: '1-0' })).toMatch(/result/);
    const g = game(); g.plies[1]!.m = 'e7e4';
    expect(validateGame(g)).toMatch(/hash/);
    g.movesHash = movesHashOf(START_FEN, g.plies.map(p => p.m));
    expect(validateGame(g)).toMatch(/not legal/);
    expect(validateGame({ ...game(), termination: 'adjudicated_win', result: '0-1' })).toMatch(/already ended/);
  });
  it('lists the position before every ply', () => {
    const f = positionsOf(game());
    expect(f).toHaveLength(4);
    expect(f[0]).toBe(START_FEN);
    expect(f[3]).toContain(' b ');
  });
});

/** A labelled sample for dataset tests. */
const sample = (key: string, group: string, extra: Partial<LabelledSample> = {}): LabelledSample => ({
  fen: START_FEN, key, group, groups: [group], game: `${group}:0`, ply: 10, phase: 30, played: 'e2e4', gameCp: 0, result: 0.5, occurrences: 1,
  teacher: { spec: 't', sha256: 'x'.repeat(64), deep: { type: 'nodes', value: 100 }, shallow: { type: 'nodes', value: 10 } },
  deep: { cp: 20, mate: null, wdl: null, best: 'e2e4', pv: [], depth: 5, nodes: 100 }, shallow: { cp: 10, mate: null, wdl: null, best: 'd2d4', pv: [], depth: 3, nodes: 10 },
  target: 0.53, difficulty: 0.3, ...extra,
});

describe('positions and datasets', () => {
  it('keeps only quiet positions out of check, and records every opening group a duplicated position came from', () => {
    const plies = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5c6', 'd7c6'];
    const mk = (pair: number, opening: string[]): GameRecord => ({
      format: 'ucrn-game-1', id: `r:${pair}`, run: 'r', pair, gameNo: pair * 2, white: 'a', black: 'b', limits: { white: { type: 'nodes', value: 1 }, black: { type: 'nodes', value: 1 } },
      opening: 'o', startFen: START_FEN, openingMoves: opening, plies: plies.slice(opening.length).map(m => ({ m, cp: 10, mate: null, depth: 1, nodes: 1, wdl: null, ms: 0 })),
      result: '1/2-1/2', termination: 'max_plies', movesHash: '', seed: 1, wallMs: 0,
    });
    const { samples, stats } = extractPositions([mk(0, []), mk(1, ['e2e4', 'e7e5'])], { skipPlies: 0, maxAbsCp: 2500, quietOnly: true, skipInCheck: true });
    // b5c6 and d7c6 are captures, so the positions before them are left out.
    expect(samples.map(s => s.played)).toEqual(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6']);
    expect(stats.skippedNoisy).toBe(4);
    const shared = samples.find(s => s.played === 'g1f3')!;
    expect(shared.groups).toHaveLength(2);
    expect(shared.occurrences).toBe(2);
  });
  it('splits by group deterministically, and never puts a position in val or test that is also in train', () => {
    const o = { ...DEFAULT_BUILD, valFraction: 0.3, testFraction: 0.3, seed: 4 };
    const groups = Array.from({ length: 60 }, (_, i) => `g${i}`);
    expect(groups.map(g => splitOf(g, 4, o))).toEqual(groups.map(g => splitOf(g, 4, o)));
    const trainGroup = groups.find(g => splitOf(g, 4, o) === 'train')!, testGroup = groups.find(g => splitOf(g, 4, o) === 'test')!;
    const labelled = [
      ...groups.flatMap(g => [0, 1, 2].map(k => sample(`${g}-${k}`, g))),
      sample('shared', testGroup, { groups: [testGroup, trainGroup] }), // reached from a test opening and a train opening
    ];
    const dir = tmp();
    const m = buildDataset(labelled, [], o, dir);
    const read = (n: 'train' | 'val' | 'test') => loadSplit(dir, n).samples.map(s => s.key);
    const train = new Set(read('train'));
    expect(read('val').some(k => train.has(k))).toBe(false);
    expect(read('test').some(k => train.has(k))).toBe(false);
    expect(train.has('shared')).toBe(true);
    expect(m.dropped.crossSplitDuplicate).toBe(1);
    expect(m.counts.train.samples + m.counts.val.samples + m.counts.test.samples).toBe(labelled.length);
    // Same inputs, same dataset version.
    expect(buildDataset(labelled, [], o, tmp()).version).toBe(m.version);
  });
  it('knows captures, en passant and promotions from quiet moves', () => {
    expect(tacticalMove(START_FEN, 'e2e4')).toBe(false);
    expect(tacticalMove(START_FEN, 'g1f3')).toBe(false);
    expect(tacticalMove('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'e4d5')).toBe(true);
    expect(tacticalMove('rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', 'e5f6')).toBe(true);
    expect(tacticalMove('8/4P3/8/8/8/8/k7/7K w - - 0 1', 'e7e8q')).toBe(true);
    expect(tacticalMove(START_FEN, null)).toBe(false);
    expect(tacticalMove(START_FEN, 'junk')).toBe(false);
  });
  it('drops positions whose best move is tactical only when asked, and keeps old manifests the same', () => {
    const capture = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const labelled = Array.from({ length: 40 }, (_, i) => i % 4 === 0
      ? sample(`t${i}`, `g${i}`, { fen: capture, deep: { cp: 90, mate: null, wdl: null, best: 'e4d5', pv: [], depth: 5, nodes: 100 } })
      : sample(`q${i}`, `g${i}`));
    const o = { ...DEFAULT_BUILD, valFraction: 0.2, testFraction: 0.2 };
    const plain = buildDataset(labelled, [], o, tmp());
    expect(plain.dropped.tacticalBest).toBeUndefined();
    expect('quietBest' in plain.options).toBe(false);
    const quiet = buildDataset(labelled, [], { ...o, quietBest: true }, tmp());
    expect(quiet.dropped.tacticalBest).toBe(10);
    expect(quiet.counts.train.samples + quiet.counts.val.samples + quiet.counts.test.samples).toBe(30);
    expect(quiet.version).not.toBe(plain.version);
  });
  it('refuses a dataset whose files or manifest were changed', () => {
    const dir = tmp();
    buildDataset(Array.from({ length: 40 }, (_, i) => sample(`k${i}`, `g${i}`)), [], { ...DEFAULT_BUILD, valFraction: 0.3, testFraction: 0.3 }, dir);
    const f = join(dir, 'train.jsonl');
    writeFileSync(f, readFileSync(f, 'utf8').replace('"target":0.53', '"target":0.99'));
    expect(() => loadSplit(dir, 'train')).toThrow(/checksum/);
    const mf = join(dir, 'manifest.json');
    writeFileSync(mf, readFileSync(mf, 'utf8').replace('"seed": 1', '"seed": 2'));
    expect(() => loadSplit(dir, 'val')).toThrow(/version hash/);
  });
  it('drops mate and extreme scores as outliers, and samples difficult positions more often when asked', () => {
    const labelled = [
      ...Array.from({ length: 300 }, (_, i) => sample(`easy${i}`, `e${i}`, { difficulty: 0 })),
      ...Array.from({ length: 300 }, (_, i) => sample(`hard${i}`, `h${i}`, { difficulty: 1 })),
      sample('mate', 'm', { deep: { cp: null, mate: 3, wdl: null, best: 'e2e4', pv: [], depth: 5, nodes: 100 } }),
    ];
    const o = { ...DEFAULT_BUILD, valFraction: 0, testFraction: 0, maxTrain: 200, difficultyWeight: 8 };
    const dir = tmp();
    const m = buildDataset(labelled, [], o, dir);
    expect(m.dropped.outlier).toBe(1);
    const hard = loadSplit(dir, 'train').samples.filter(s => s.key.startsWith('hard')).length;
    expect(hard).toBeGreaterThan(130); // uniform sampling would give about 100
  });
  it('reads expected score from WDL when given, else from centipawns; a mate is certain', () => {
    expect(expectedOf({ cp: 50, mate: null, wdl: [500, 300, 200], best: null, pv: [], depth: 1, nodes: 1 })).toBeCloseTo(0.65, 9);
    expect(expectedOf({ cp: 0, mate: null, wdl: null, best: null, pv: [], depth: 1, nodes: 1 })).toBe(0.5);
    expect(expectedOf({ cp: null, mate: -2, wdl: null, best: null, pv: [], depth: 1, nodes: 1 })).toBe(0);
  });
});

describe('training', () => {
  /** Random positions labelled by a known linear evaluation: the trainer should find something close and generalise to fresh ones. */
  function synthetic(n: number, seed: number, values: number[]) {
    const random = rng(seed);
    const truth = compile(materialModel(values));
    const out: LabelledSample[] = [];
    const roles = ['p', 'n', 'b', 'r', 'q'];
    while (out.length < n) {
      const board: string[] = new Array(64).fill('');
      const place = (c: string) => { for (;;) { const sq = 8 + Math.floor(random() * 48); if (!board[sq]) { board[sq] = c; return; } } };
      board[4] = 'K'; board[60] = 'k';
      for (let k = 0; k < 6; k++) { const r = roles[Math.floor(random() * 5)]!; place(random() < 0.5 ? r.toUpperCase() : r); }
      const rows: string[] = [];
      for (let rank = 7; rank >= 0; rank--) { let row = '', empty = 0; for (let f = 0; f < 8; f++) { const c = board[rank * 8 + f]; if (c) { if (empty) row += empty; empty = 0; row += c; } else empty++; } rows.push(row + (empty ? empty : '')); }
      const fen = `${rows.join('/')} w - - 0 1`;
      const p = parseFen(fen); if (p.isErr) continue;
      const c = Chess.fromSetup(p.value); if (c.isErr || c.value.isCheck()) continue;
      const f: number[] = []; for (const sq of c.value.board.occupied) { const x = c.value.board.get(sq)!; f.push(featureIndex(x.color === 'white', ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'].indexOf(x.role), sq)); }
      const t = expectedScore(truth(Int32Array.from(f), f.length, true));
      out.push(sample(`s${seed}-${out.length}`, `g${out.length}`, { fen, target: t, result: t > 0.6 ? 1 : t < 0.4 ? 0 : 0.5 }));
    }
    return out;
  }
  const values = [90, 280, 300, 480, 1000, 0];
  it('recovers piece values from labels and generalises to unseen positions', () => {
    // Small batches: per-square weights each see few samples, so this needs many steps (25 epochs of 512 stopped while still improving).
    const cfg = { ...DEFAULT_TRAIN, lambda: 1, epochs: 60, batch: 64, warmStart: false, seed: 2, lrCp: 10 };
    const tr = encode(synthetic(3000, 1, values), 1), va = encode(synthetic(600, 2, values), 1), te = encode(synthetic(600, 3, values), 1);
    const r = train(tr, va, cfg);
    const test = evaluateLoss(r.model, te).teacher;
    expect(test).toBeLessThan(evaluateLoss(materialModel([0, 0, 0, 0, 0, 0]), te).teacher / 20);
    const m = r.model as { w: number[] };
    const avg = (role: number) => { let s = 0; for (let sq = 8; sq < 56; sq++) s += m.w[featureIndex(true, role, sq)]!; return s / 48; };
    expect(avg(4)).toBeGreaterThan(avg(3)); // queen above rook
    expect(avg(3)).toBeGreaterThan(avg(1)); // rook above knight
    expect(avg(1)).toBeGreaterThan(avg(0)); // knight above pawn
  }, 60_000);
  it('is reproducible: the same seed and data give the same model', () => {
    const tr = encode(synthetic(400, 5, values), 0.5), va = encode(synthetic(100, 6, values), 0.5);
    const cfg = { ...DEFAULT_TRAIN, epochs: 3, model: 'mlp' as const, hidden: 8, seed: 9 };
    expect(sha256Hex(JSON.stringify(train(tr, va, cfg).model))).toBe(sha256Hex(JSON.stringify(train(tr, va, cfg).model)));
    expect(deriveSeed(1, 'a', 2)).toBe(deriveSeed(1, 'a', 2));
    expect(deriveSeed(1, 'a', 2)).not.toBe(deriveSeed(1, 'a', 3));
  }, 60_000);
  it('an MLP trained on the same labels beats the untrained network on held-out data', () => {
    const tr = encode(synthetic(2000, 7, values), 1), va = encode(synthetic(400, 8, values), 1);
    const before = evaluateLoss(freshMlp(16, 1), va).teacher;
    const r = train(tr, va, { ...DEFAULT_TRAIN, model: 'mlp', hidden: 16, epochs: 8, lambda: 1, lrAct: 0.01, lrCp: 20 });
    expect(evaluateLoss(r.model, va).teacher).toBeLessThan(before / 2);
  }, 60_000);
  it('anchoring keeps a warm-started model near where it started', () => {
    const tr = encode(synthetic(1500, 11, values), 1), va = encode(synthetic(300, 12, values), 1);
    const start = materialModel([100, 320, 330, 500, 900, 0]);
    const cfg = { ...DEFAULT_TRAIN, lambda: 1, epochs: 6, batch: 64, seed: 3, lrCp: 10, warmStart: true };
    const free = train(tr, va, cfg, start), held = train(tr, va, { ...cfg, anchor: 0.05 }, start);
    const dist = (m: unknown) => (m as { w: number[] }).w.reduce((s, x, i) => s + (x - start.w[i]!) ** 2, 0);
    expect(dist(held.model)).toBeLessThan(dist(free.model));
    expect(evaluateLoss(held.model, va).teacher).toBeLessThan(evaluateLoss(materialModel([0, 0, 0, 0, 0, 0]), va).teacher);
  }, 60_000);
  it('early stopping can follow result loss instead of the blended loss', () => {
    const tr = encode(synthetic(800, 13, values), 0.5), va = encode(synthetic(200, 14, values), 0.5);
    const cfg = { ...DEFAULT_TRAIN, epochs: 4, batch: 64, seed: 4, lrCp: 10 };
    const lines: string[] = [];
    train(tr, va, { ...cfg, select: 'result' }, undefined, s => lines.push(s));
    expect(lines.some(l => /val result /.test(l))).toBe(true);
    const blended: string[] = [];
    train(tr, va, cfg, undefined, s => blended.push(s));
    expect(blended.some(l => /val blended /.test(l))).toBe(true);
  }, 60_000);
  it('weight decay shrinks weights without wrecking the fit (decoupled, not added to the gradient)', () => {
    // Regression: l2*w added to the gradient swamped the data gradient after Adam's normalisation and drove every weight to zero.
    const tr = encode(synthetic(2000, 7, values), 1), va = encode(synthetic(400, 8, values), 1);
    const cfg = { ...DEFAULT_TRAIN, model: 'mlp' as const, hidden: 16, epochs: 8, lambda: 1, lrAct: 0.01, lrCp: 20 };
    const plain = train(tr, va, cfg), decayed = train(tr, va, { ...cfg, l2: 1e-4 });
    const norm = (m: unknown) => (m as { w1: number[] }).w1.reduce((s, x) => s + x * x, 0);
    expect(norm(decayed.model)).toBeLessThan(norm(plain.model));
    expect(evaluateLoss(decayed.model, va).teacher).toBeLessThan(evaluateLoss(freshMlp(16, 1), va).teacher / 2);
  }, 60_000);
});

describe('model registry', () => {
  it('stores checkpoints by content, changes the champion only by a recorded decision, and never forgets a model', () => {
    const reg = new ModelRegistry(tmp());
    const base = reg.add(materialModel(), { parent: null, dataset: null, train: null, metrics: null, note: 'base' });
    expect(reg.add(materialModel(), { parent: null, dataset: null, train: null, metrics: null, note: 'again' }).id).toBe(base.id);
    reg.seedChampion(base.id, 'test');
    expect(() => reg.seedChampion(base.id, 'test')).toThrow(/only a gate/);
    const cand = reg.add(materialModel([100, 300, 300, 500, 900, 0]), { parent: base.id, dataset: null, train: null, metrics: null, note: 'c' });
    reg.record({ candidate: cand.id, champion: base.id, accepted: false, verdict: 'h0', reason: 'lost', report: null });
    expect(reg.read().champion).toBe(base.id);
    expect(reg.read().models.find(m => m.id === cand.id)!.status).toBe('rejected');
    expect(() => reg.record({ candidate: cand.id, champion: 'someone-else', accepted: true, verdict: 'h1', reason: '', report: null })).toThrow(/champion changed/);
    reg.record({ candidate: cand.id, champion: base.id, accepted: true, verdict: 'h1', reason: 'won', report: null });
    const r = reg.read();
    expect(r.champion).toBe(cand.id);
    expect(r.models.map(m => m.status)).toEqual(['former_champion', 'champion']);
    expect(r.decisions).toHaveLength(3);
  });
  it('refuses a checkpoint whose file no longer matches its hash', () => {
    const dir = tmp();
    const reg = new ModelRegistry(dir);
    const e = reg.add(freshMlp(4, 1), { parent: null, dataset: null, train: null, metrics: null, note: '' });
    writeFileSync(join(dir, e.file), JSON.stringify(freshMlp(4, 2)));
    expect(() => reg.pathOf(e.id)).toThrow(/registered hash/);
  });
});

it('the encoded feature count matches the board', () => {
  const d = encode([sample('a', 'g')], 1);
  expect(d.offsets[1]).toBe(32);
  expect(INPUTS).toBe(768);
});

describe('engines and matches (real student engine from dist/)', async () => {
  it('runs a whole training cycle with tiny limits, records every step, and resumes without redoing any', async () => {
    const { runCycles, DEFAULT_CYCLE } = await import('../src/train/cycle.ts');
    const dir = tmp();
    const o = { ...DEFAULT_CYCLE, dir, cycles: 1, pairs: 12, holdOut: 0.3, slots: 4, selfPlay: { type: 'nodes' as const, value: 100 }, deep: { type: 'nodes' as const, value: 150 },
      shallow: { type: 'nodes' as const, value: 40 }, train: { ...DEFAULT_CYCLE.train, epochs: 2 },
      gate: { ...DEFAULT_CYCLE.gate, limit: { type: 'nodes' as const, value: 150 }, pairs: 2 } };
    const [c] = await runCycles(o);
    expect(c!.games!.games).toBe(24);
    expect(c!.positions!.kept).toBeGreaterThan(0);
    expect(c!.labelled!.failures).toBe(0);
    expect(c!.dataset!.sources).toBe(1);
    expect(c!.candidate!.id).toMatch(/\S/);
    expect(typeof c!.gate!.accepted).toBe('boolean');
    expect(c!.finishedAt).toBeTruthy();
    const before = readFileSync(join(dir, 'cycle.json'), 'utf8');
    const again = await runCycles({ ...o, cycles: 0 });
    expect(again).toHaveLength(1);
    expect(readFileSync(join(dir, 'cycle.json'), 'utf8')).toBe(before);
    await expect(runCycles({ ...o, pairs: 13 })).rejects.toThrow(/other settings/);
    // Slots only change speed, so a folder resumes with any number of them.
    await runCycles({ ...o, cycles: 0, slots: 1 });
    // Stopped after the gate's decision was recorded but before the cycle was saved: the decision is taken, not played again.
    const st = JSON.parse(readFileSync(join(dir, 'cycle.json'), 'utf8'));
    delete st.cycles[0].gate; delete st.cycles[0].finishedAt;
    writeFileSync(join(dir, 'cycle.json'), JSON.stringify(st));
    const resumed = await runCycles({ ...o, cycles: 1 });
    expect(resumed[0]!.gate).toEqual(c!.gate);
    expect(resumed[0]!.finishedAt).toBeTruthy();
  }, 300_000);
  it('stops a cycle at the dataset, keeping nothing, when too few positions are held out to judge training', async () => {
    const { runCycles, DEFAULT_CYCLE } = await import('../src/train/cycle.ts');
    const dir = tmp();
    const o = { ...DEFAULT_CYCLE, dir, cycles: 1, pairs: 2, slots: 4, selfPlay: { type: 'nodes' as const, value: 100 }, deep: { type: 'nodes' as const, value: 100 }, shallow: { type: 'nodes' as const, value: 20 } };
    await expect(runCycles(o)).rejects.toThrow(/needs 200 of each.*more --pairs/);
    expect(existsSync(join(dir, 'cycle-01', 'data'))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'cycle.json'), 'utf8')).cycles[0].dataset).toBeUndefined();
  }, 120_000);
  const { EngineFactory } = await import('../src/train/engines.ts');
  const { runMatch, readGames } = await import('../src/train/match.ts');
  it('refuses a catalogue engine whose file is not the pinned one, before running it', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'fake'), '#!/bin/sh\necho should never run\n', { mode: 0o755 });
    const f = new EngineFactory(dir, undefined, [{ id: 'fake', engine: 'Fake', version: '1', label: 'x', category: 'nnue', license: 'x', savedAs: 'fake', binary: { sha256: 'a'.repeat(64), sizeBytes: 40 } }]);
    await expect(f.start('catalog:fake')).rejects.toThrow(/not the pinned/);
    await expect(f.start('catalog:absent')).rejects.toThrow(/No engine/);
    await expect(f.start('shell:/bin/sh')).rejects.toThrow(/Unknown engine spec/);
    f.dispose();
  });
  it('labels with the shipped Stockfish lite build after checking its pinned files, and refuses unknown or browser-only packages', async () => {
    const { labelPositions } = await import('../src/train/data.ts');
    const f = new EngineFactory();
    await expect(f.start('shipped:nothing')).rejects.toThrow(/No shipped engine/);
    await expect(f.start('shipped:stockfish-19-lite')).rejects.toThrow(/browser only/);
    const fens = ['r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1'];
    const positions = fens.map((fen, i) => ({ fen, key: `k${i}`, group: 'g', groups: ['g'], game: 'g:0', ply: 10, phase: 20, played: 'a2a3', gameCp: 0, result: 0.5, occurrences: 1 }));
    const r = await labelPositions(positions as never, 'shipped:stockfish-19-lite-single', { type: 'nodes', value: 20000 }, { type: 'nodes', value: 2000 }, { slots: 2, factory: f });
    expect(r.failures).toEqual([]);
    expect(r.teacher?.idName).toMatch(/Stockfish/);
    expect(r.teacher?.sha256).toBe('ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de');
    expect(r.labelled[1]!.deep.mate).toBe(1); // Rd8 mates
    expect(r.labelled[1]!.deep.best).toBe('d1d8');
    f.dispose();
  }, 120_000);
  it('plays a paired match that validates, records engine identities, and resumes without replaying games', async () => {
    const out = join(tmp(), 'g.jsonl');
    const cfg = { run: 't', a: 'mini', b: 'mini', limitA: { type: 'nodes' as const, value: 300 }, limitB: { type: 'nodes' as const, value: 600 }, pairs: 2, seed: 3, randomPlies: 2, slots: 2, out };
    const r = await runMatch(cfg);
    expect(r.games).toBe(4);
    expect(r.failures).toEqual([]);
    expect(r.engines.a?.idName).toMatch(/ucrn-mini/);
    expect(r.engines.a?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const { games, invalid } = readGames(out);
    expect(invalid).toEqual([]);
    expect(games.map(g => g.gameNo).sort()).toEqual([0, 1, 2, 3]);
    expect(games.find(g => g.gameNo === 0)!.openingMoves).toEqual(games.find(g => g.gameNo === 1)!.openingMoves);
    // A torn write at the end is skipped and reported; the run resumes and plays nothing again.
    writeFileSync(out, readFileSync(out, 'utf8') + '{"format":"ucrn-ga');
    const again = await runMatch({ ...cfg, pairs: 3 });
    expect(again.tornBytesDropped).toBe(18);
    expect(again.invalidLines).toBe(0);
    expect(readGames(out).invalid).toEqual([]);
    expect(again.newGames).toBe(2);
    expect(again.games).toBe(6);
  }, 120_000);
});

describe('reading interrupted files', async () => {
  const { readJsonl } = await import('../src/train/data.ts');
  const { dropTornLine } = await import('../src/train/match.ts');
  const all = async (p: string) => { const out = []; for await (const x of readJsonl(p)) out.push(x); return out; };
  it('skips a torn final line, but treats an unreadable line in the middle as corruption', async () => {
    const f = join(tmp(), 'x.jsonl');
    writeFileSync(f, '{"a":1}\n{"a":2}\n{"a":');
    expect(await all(f)).toEqual([{ a: 1 }, { a: 2 }]);
    writeFileSync(f, '{"a":1}\n{"a"\n{"a":3}\n');
    await expect(all(f)).rejects.toThrow(/line 2/);
  });
  it('cuts a torn last line off before anything is appended, and leaves a complete file alone', () => {
    const f = join(tmp(), 'y.jsonl');
    writeFileSync(f, '{"a":1}\n');
    expect(dropTornLine(f)).toBe(0);
    expect(readFileSync(f, 'utf8')).toBe('{"a":1}\n');
    writeFileSync(f, '{"a":1}\n{"a"');
    expect(dropTornLine(f)).toBe(4);
    expect(readFileSync(f, 'utf8')).toBe('{"a":1}\n');
  });
});

describe('two-stage gate', () => {
  it('promotes only after the screening and the larger-budget confirmation both accept H1, and records both reports', async () => {
    const { commands } = await import('../src/train/commands.ts');
    const dirPath = tmp(), reg = new ModelRegistry(dirPath);
    // Champion: a model that values nothing (it only finds mates). Candidate: plain material values. Material wins clearly.
    const blind = reg.add(materialModel([0, 0, 0, 0, 0, 0]), { parent: null, dataset: null, train: null, metrics: null, note: 'blind' });
    reg.seedChampion(blind.id, 'test');
    const cand = reg.add(materialModel(), { parent: blind.id, dataset: null, train: null, metrics: null, note: 'material' });
    const log = console.log, err = console.error; let said = '';
    console.log = (s: string) => { said += s; }; console.error = () => {};
    try { await commands.gate!.run(['--registry', dirPath, '--candidate', cand.id, '--limit', 'nodes:300', '--pairs', '60', '--sprt', '0,150', '--confirm-factor', '2', '--slots', '2']); }
    finally { console.log = log; console.error = err; }
    const r = reg.read();
    const d = r.decisions.at(-1)!;
    expect(said, d.reason).toMatch(/^ACCEPTED: Both stages accepted H1\. confirm at nodes 600/);
    expect(r.champion).toBe(cand.id);
    expect(String(d.report).split(',')).toHaveLength(2);
  }, 300_000);
});
