# UCRN research session report — 2026-12-09

Branch `claude/ucrn-research-mission-skmb8r`, on top of the unmodified milestone 11 WIP archive (first commit `f6d209d`). Every number below is from `docs/research/LOG.md`, which has the commands, seeds and raw counts. Hardware: 4-core Xeon 2.1 GHz (AVX2/AVX-512), 16 GB, **no GPU**, Linux, Node 22.

## A. Implemented

- **Server (backward compatible, no database change):** optional `randomPlies` (1–8) for match experiments: each pair starts from its opening plus seeded random legal moves, both colours from the same position. Fixes an SPRT problem found in the audit (at most 28 distinct pairs with fixed-node engines). Absent field ⇒ identical jobs, config and config hash (tested). UI select on the experiment form.
- **Local training tools** `dist/ucrn-train.mjs`: `match` (paired, seeded, resumable, crash-safe, SPRT, adjudication), `extract`, `label` (deep + shallow teacher search, difficulty), `build` (versioned, checksummed datasets split by opening group, no leakage), `train` (linear / MLP, Adam, early stopping, decoupled weight decay), `champion`, `gate` (promotion only on an SPRT H1 in real games), `bench` (NPS, EBF, depth, RSS, thread scaling), `registry`.
- **Student engine** `dist/ucrn-mini.mjs`: TypeScript UCI alpha-beta engine (TT, quiescence, null move, LMR, killers, history) whose evaluation is a trained model loaded only with a matching SHA-256.
- **Engines:** Stormphrax 7.0.0 (GPL-3.0) pinned in the catalogue.
- **Fixes:** dataset test timeout (baseline failure); decoupled weight decay (coupled L2 zeroed models); torn-line truncation on resume; per-run engine factory in labelling; race in `tests/e2e-datasets.mjs`.
- **Docs:** `docs/TRAINING.md`, `docs/ENGINES.md`, `docs/research/LOG.md`, README, roadmap, security model, API spec.

## B. Engines

Integrated and verified by SHA-256 against `engines/catalog.json`: Stockfish 19, Stockfish 17.1 AVX2, Reckless 0.9.0 (AVX2, generic), **Stormphrax 7.0.0 AVX2 (new)**. Stormphrax and Reckless publish no checksums, so their pins are trust-on-first-download from the official release URL; this is recorded. Investigated and not integrated (see `docs/ENGINES.md`): engines needing network files (Lc0/Maia: network licences unclear), and anything not downloadable from an official release. `api.github.com` and release pages were unreachable (403), so only direct download URLs could be used. Nothing is downloaded and run automatically.

## C. Training

Pipeline run end to end on CPU: 2,000 Stockfish 17.1 vs 19 games → 129,227 positions → Stockfish 17.1 labels (10,000 / 1,250 nodes) → datasets → models → real-game gates.

| Gate (5,000 nodes/move, SPRT [0, 20], α = β = 0.05) | Decision | Pairs | Elo [95%] |
|---|---|---|---|
| 1. Linear (62k Stockfish positions) vs material | **H1, promoted** | 67 (70 played) | +144 [+94, +201] |
| 2. Linear (+ student self-play positions) vs champion | H0, rejected | 160 (163) | −27 [−58, +5] |
| 3. Linear (101k Stockfish positions) vs champion | H0, rejected | 61 (64) | −97 [−143, −55] |

MLPs (8–32 hidden) never beat the linear model on validation data and were not gated. λ (0.5 / 0.75 / 1.0) made no measurable difference. Main finding: **better teacher loss on held-out positions did not mean stronger play** (gate 3); result-only loss moved with strength in gates 2 and 3. No GPU training happened.

## D. Performance (before / after)

- Labelling with one engine factory per run instead of per chunk: 167.9 → 173.9 positions/s (+3.6%, 3 alternated runs each, identical labels).
- SPRT efficiency: without random plies a fixed-node match has ≤ 28 distinct pairs (cannot decide); with them every pair is distinct (Stockfish match: 1000 of 1000).
- Self-play throughput: 333 games/min (Stockfish, 1,500 nodes, 4 slots); 62 games/min (student, 3,000 nodes).
- Search benchmark (1M nodes, 28 positions): Stockfish 19 at 639k NPS (1 thread) → 2.62M (4 threads); Stockfish 17.1 684k → 2.92M; Reckless 528k → 2.01M; Stormphrax 782k → 3.20M (its node limit is per thread). Student engine: 109–131k NPS.
- Test suite: datasets test fixed from timeout (6.2 s) to pass.

## E. Playing strength (statistically supported only)

- Stockfish 17.1 vs Stockfish 19, 1,500 nodes/move, 1000 distinct pairs: **−56 [−66, −46]** Elo.
- Stormphrax 7.0.0 vs Reckless 0.9.0, 100 ms/move, 1 thread, 150 distinct pairs: **−30 [−45, −15]** Elo.
- Student engine: trained linear evaluation vs material, 5,000 nodes: SPRT H1 (≥ 20 Elo better at 5% error rates); point estimate +144 is biased upward by the early stop.

All are paired, colour-swapped games from seeded random openings, under the stated conditions only. No Elo is claimed from loss, depth, NPS or single positions.

## F. Tests run

| Command | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run build` | pass (Leela omitted: no Maia network) |
| `npx vitest run --no-file-parallelism` | 311 passed, 1 skipped (network-confinement test: no confinement method in this container) |
| `npm run test:e2e` (first run) | failed: race in `e2e-datasets.mjs` (pre-existing, fixed) |
| `npm run test:e2e` (after fix) | all passed, exit 0; Leela suite and Stockfish-vs-Maia step skipped (no network file) |
| `npx vitest run tests/train.test.ts` | 28 passed (includes the weight-decay regression test, verified to fail on the old code) |

Baseline for comparison: 271 passed, 1 failed, 1 skipped.

## G. Files changed

Server and UI: `src/api/coordinator.ts`, `src/api/registry.ts`, `src/shared/{game,openings,schemas}.ts`, `src/web/experiments.tsx`. New: `src/mini/{model,search,uci-main}.ts`, `src/train/{bench,commands,data,engines,games,match,pool,registry,rng,trainer}.ts`, `src/cli/train.ts`. Build/config: `build.mjs`, `tsconfig.json`, `tsconfig.cli.json`, `.gitignore`, `engines/catalog.json`. Tests: `tests/{datasets,game,match,sprt}.test.ts`, `tests/train.test.ts` (new), `tests/e2e-datasets.mjs`. Docs: README, `docs/{API_SPECIFICATION,DEVELOPMENT_ROADMAP,SECURITY_MODEL}.md`, `docs/{TRAINING,ENGINES}.md` (new), `docs/research/{LOG,SESSION-REPORT-2026-12-09}.md` (new). No binaries, models or datasets are committed (`runs/` and `native/` are ignored).

## H. Limitations

- Nothing deployed; the server changes are tested locally only.
- **Commits are not pushed**: GitHub returns 403 for this repository from this session (the Claude GitHub App or connection needs to be set up).
- No GPU; all training is CPU and small (≤ 101k positions from ~1000 games, highly correlated).
- The student engine is far weaker than the engines it learns from and has no incremental NNUE; strength results about it say nothing about the native engines.
- Gate Elo estimates after an SPRT stop are biased; only the decision is reliable.
- Network confinement of native engines was not exercised (skipped test).
- Stormphrax/Reckless pins are trust-on-first-download; Stormphrax's node limit is per thread.
- Self-play of one deterministic engine against itself at equal nodes repeats every game (warning added, not prevented).
- Server-side self-play experiments, training upload to the server, and position clustering are not built.

## I. Next priorities

1. Regularise training toward the start model (decay toward material or the champion, not zero) and select on result loss or a small gate, since teacher loss misled in gate 3.
2. More diverse data: many more openings/games rather than more positions per game; labels from the champion's own games once it is stronger than material.
3. Incremental (accumulator) evaluation in the student engine so MLPs are cheap, then revisit MLPs with ≥ 10× data.
4. Fixed-time gates alongside fixed-node gates when candidates differ in speed.
5. Server-side self-play kind and an import path for local training results, with the same validation.
6. Restore GitHub access and push this branch.

## J. Status

Pipeline, statistics, benchmarks and documentation are complete and tested; all local test suites pass. One model was promoted by a real-game SPRT; two were rejected by it. The work is committed on the local branch and **awaiting a successful push** to `origin/claude/ucrn-research-mission-skmb8r`.
