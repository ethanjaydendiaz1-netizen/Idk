# UCRN research log

Dated entries, newest last. Every number here was measured in this repository on the hardware stated; nothing is estimated unless it says so.

## 2026-12-09 — Session baseline (milestone 11 WIP, before any change)

**Hardware:** Intel Xeon @ 2.10 GHz, 4 logical cores (AVX2, BMI2, AVX-512, VNNI), 16 GB RAM, no GPU, Linux 6.18, Node 22.23.5. Cloud container; no Cloudflare deployment.

**Source state:** archive `ucrn-milestone-11-wip.zip`, committed unmodified as the first commit. README describes 0.10.0 (milestone 10); the code is further along than the docs: SPRT (`src/shared/sprt.ts`), multi-slot workers (migration 0007), per-experiment threads/hash, Linux network confinement for native engines, and a pinned engine catalogue (`engines/catalog.json`) already exist. The README still lists SPRT as "not built"; that is out of date.

| Check | Command | Result | Time |
|---|---|---|---|
| Typecheck | `npm run typecheck` | pass | 1.0 s |
| Build | `npm run build` | pass (Leela left out: no Maia network) | 0.5 s |
| Unit + API | `npx vitest run --no-file-parallelism` | **271 passed, 1 failed, 1 skipped** (20 files) | 4 m 59 s |
| End-to-end | `npm run test:e2e` | **9 suites passed, 1 skipped** (Leela: no network file) | 5 m 27 s |

- The one failure: `tests/datasets.test.ts` "stores each position once…" timed out at 6.2 s (limit 5 s) in both the full run and a rerun of the file alone. Cause: the test's `count()` helper starts a separate `wrangler d1 execute` process per call (1.6–2.5 s each here) and was called four times. Assertions were not involved. Fix: read both counts in one query (two processes instead of four). After the fix the file passes 13/13 (19.9 s).
- Real engines: obtained with the project's own `scripts/fetch-engines.mjs`, which accepts a file only if its SHA-256 equals the pin in `engines/catalog.json`. All four matched: Stockfish 19 (universal), Stockfish 17.1 (AVX2), Reckless 0.9.0 (AVX2 and generic). With them present, the native and real-engine end-to-end suites ran against the real programs and passed.
- Not available here: GPU; Maia/Lc0 networks (licence unclear, see TECHNICAL_RISKS R2); `api.github.com` (403 through the proxy; release downloads work); `tests.stockfishchess.org` and `storage.lczero.org` (unreachable).

**Training capability at baseline:** none. `experiments.kind` allows `selfplay`, but the coordinator refuses to start it ("not built"). Datasets hold FEN lists only, without labels, splits or game provenance.

**Feasibility probe for a CPU training loop:** `chessops` perft on Kiwipete gave the correct counts (2,039 at depth 2, 97,862 at depth 3) at about 740k leaf nodes/s, so a TypeScript alpha-beta searcher should manage on the order of 10^5 nodes/s. Enough for fixed-node gating matches on 4 cores.

## 2026-12-09 — SPRT audit

Reviewed `src/shared/sprt.ts` (generalised SPRT on pentanomial pair counts, as in fishtest) and `src/api/coordinator.ts` (`stopIfDecided` after each committed game).
- Bounds `ln(β/(1−α))` and `ln((1−β)/α)`, the Elo↔score conversion, and the maximum-likelihood fit under each hypothesis are correct; the existing simulation tests for error rates pass.
- Added an independent check (`tests/sprt.test.ts`): the LLR agrees with the normal approximation `n(s1−s0)(2·mean−s0−s1)/(2·var)` within 2% on four count vectors. It passes.
- **Problem found (not a bug in the test, a property of the setup):** with fixed-node, single-thread engines, a game is a deterministic function of the opening and colours, and pairs that are identical move for move are counted once (`stats.ts`). With the 28 built-in openings a match has at most 28 distinct pairs, so an SPRT with realistic bounds (0, 10 Elo) usually cannot decide, however many games are played. **Fix:** optional `randomPlies` (1–8) for match experiments: each pair starts from its opening plus that many seeded legal moves, both colours from the same position (`extendOpening`, `src/shared/openings.ts`). Without the field, jobs, config and config hash are byte-identical to before (tested in `tests/match.test.ts`: 60 games plain → 28 distinct openings; with `randomPlies: 4` → 30 distinct, one per pair).

## 2026-12-09 — Teacher data: Stockfish 17.1 vs Stockfish 19, 1000 pairs

`node dist/ucrn-train.mjs match --a catalog:stockfish-17.1-avx2 --b catalog:stockfish-19 --limit nodes:1500 --pairs 1000 --seed 101 --random-plies 8 --adjudicate --out runs/v1/sf-games.jsonl` (Threads 1, Hash 16, 4 slots, binaries verified against the pinned SHA-256).

| | |
|---|---|
| Games | 2000 (1000 complete pairs, 1000 distinct, 0 invalid lines, 0 engine failures) |
| Score of 17.1 | 744 W / 192 D / 1064 L = 0.420, pair interval [0.406, 0.434] |
| Elo, 17.1 − 19 | **−56 [−66, −46]** at 1500 nodes per move |
| Adjudicated | 530 of 2000 (win: ≥1000 cp for 4 moves by both; draw: ≤10 cp for 8 moves after move 80) |
| Throughput | 332.6 games/min, 360.8 s wall |

This is a fixed-node result: it compares the two networks and searches at equal node counts, not at equal time, and 1500 nodes is far below normal play. It says Stockfish 19 is stronger under these conditions, nothing more. White scored 0.60 for 17.1 and 0.24 as Black: 8 random plies produce unbalanced starts, which pairing cancels but which makes many pairs 1–1 by colour.

Positions extracted (`extract`, skip first 8 plies, |cp| ≤ 2500): 129,227 from 2000 games.

## 2026-12-09 — Training round 1: Stockfish-labelled data only (`ds-sf`)

Labels: 80,000 positions sampled (seed 5) from the 129,227, labelled by Stockfish 17.1 at 10,000 nodes (deep) and 1,250 nodes (shallow): 515 s, 155 positions/s, 0 failures. Dataset `a45af1cf1f61` (`build --seed 1`): train 62,363 / val 7,595 (96 opening groups) / test 7,984 (104 groups); dropped 2,058 outliers and 68 positions that also occurred in another split. Loss: mean squared error of the expected score against 0.75·teacher + 0.25·game result. Model selection on validation only; test reported once per chosen model.

| Model | train | val | test | note |
|---|---|---|---|---|
| Constant 0.5 | | | 0.2030 | reference |
| Material 100/320/330/500/900 (champion) | | | 0.0395 | untrained |
| Linear, lr-cp 2 (default) | 0.0286 | 0.0327 | 0.0362 | best epoch 1 |
| **Linear, lr-cp 1** `m-6f4d6d2f9868` | 0.0298 | **0.0324** | **0.0354** | chosen on val (sweep 0.25/0.5/1/2: val 0.03245/0.03244/0.03240/0.03269) |
| MLP 32 `m-c917514a1412` | 0.0094 | 0.0388 | 0.0460 | overfits from epoch 3 |
| MLP 8 | | 0.0331 | 0.0377 | |
| MLP 32/16 + weight decay 1e-4…2e-3 | | 0.039–0.046 | 0.045–0.053 | no help |

Findings:
- The linear model beats material on held-out test positions by 10% (0.0354 vs 0.0395). That is a loss on positions, not strength; strength is decided by the gate below.
- **The MLP does not generalise on this data.** Train loss falls to 0.009 while validation rises. Positions come from ~1000 games, so neighbouring positions in a game are near-duplicates; the split is by opening group, so validation measures generalisation to new games, which the MLP does not achieve with 62k samples. Not promoted to gating.
- **Bug found and fixed:** the hidden `--l2` option added `l2·w` to the gradient before Adam's normalisation. With weights in centipawns (~100) and data gradients ~1e-4, the decay term dominated and drove all weights to zero (val loss 0.18, worse than material). Replaced by decoupled decay (AdamW style: weights multiplied by 1−decay each step). Regression test fails on the old code (0.190 vs bound 0.096) and passes on the new. No earlier result used the option.

## 2026-12-09 — Student self-play data and gate 1

**Self-play** (`match --a mini --b mini --limit nodes:3000 --pairs 300 --seed 202 --random-plies 8 --adjudicate`, material model): 600 games, 0 invalid, 0 failures, 62 games/min, 334 adjudicated. Every pair scored exactly 1–1, and every pair's two games had the same moves hash: a deterministic engine against itself at equal fixed nodes plays the same game with colours swapped. So this checks determinism, not pairing, and half the games were wasted. `match` now prints a warning for that configuration. Extraction kept 34,162 positions (34,572 duplicates, mostly from the repeated games); labelled in 239 s (143 positions/s, 0 failures).

**Does adding the student's own positions help?** Dataset `ds-ab` (Stockfish + self-play labels, seed 1): train 88,421 / val 12,081 / test 11,417. Splits are deterministic by group, so all 7,984 test positions of `ds-sf` are in `ds-ab`'s test split and none in its train split (checked). On that common test set:

| Model | test loss (blended / teacher / result) |
|---|---|
| Material (untrained) | 0.03946 / 0.04416 / 0.06824 |
| Linear, `ds-sf` `m-6f4d6d2f9868` | 0.03540 / 0.03873 / 0.06826 |
| Linear, `ds-ab` `m-5924469c0889` | 0.03551 / 0.03870 / 0.06878 |

No measurable difference from the extra data on positions; the gate below tests play.

**Gate 1: linear `m-6f4d6d2f9868` vs material champion `m-0e5ef04a56f3`.** `gate --limit nodes:5000 --sprt 0,20 --seed 1000` (random plies 4, no adjudication, equal nodes, 4 slots). SPRT accepted **H1** at 67 pairs (LLR 2.95 ≥ 2.94); games in flight brought the total to 70 pairs / 140 games, 70 distinct. Candidate +85 =25 −30, score 0.696, pair interval [0.632, 0.761], **Elo +144 [+94, +201]**, pentanomial 3/3/24/16/24. 200 s, 42 games/min. **Promoted to champion.**

What this supports: the trained piece-square evaluation is stronger than plain material inside this student engine, at 5,000 nodes per move, by at least 20 Elo with 5% error rates. The Elo point estimate is biased upward because the test stopped at a boundary, and says nothing about strength against other engines or at other budgets.

**Gate 2: linear trained on Stockfish + self-play data `m-5924469c0889` vs champion `m-6f4d6d2f9868`.** `gate --limit nodes:5000 --sprt 0,20 --seed 2000`. SPRT accepted **H0** at 160 pairs (LLR −2.98 ≤ −2.94). **Rejected**; champion unchanged. Including games already in flight: 163 distinct pairs / 326 games, +129 =43 −154, score 0.462, pair interval [0.417, 0.507], Elo −27 [−58, +5], pentanomial 29/21/77/18/18. The extra games moved the LLR back to −2.81 (inside the bounds); the decision is the one made at the first crossing, as the test is defined, and the report keeps both (`decidedVerdict` and the final `verdict`).

Reading: positions from the material-only student's own games did not help and may have hurt (the interval just includes 0). A plausible cause, not tested: those positions come from a weak engine's play and shift the training distribution away from the positions that matter in games between the stronger models. On held-out positions the two models were indistinguishable (0.0354 vs 0.0355), which is why acceptance is decided by games.

## 2026-12-09 — Search benchmark

`node dist/ucrn-train.mjs bench` over the 28 positions at the end of the built-in openings, one engine at a time on an otherwise idle machine (4 logical cores). NPS = engine-reported nodes / wall time; EBF = geometric mean of nodes(depth d) / nodes(d−1) over the last iterations; RSS = resident memory of the engine process at the end. Reports: `runs/bench/native.json`, `runs/bench/mini.json` (not committed: `runs/` is ignored).

Native engines, `go nodes 1000000`, Hash 64:

| Engine | Threads | NPS | ×1 thread | Mean depth | EBF | RSS MB |
|---|---|---|---|---|---|---|
| Stockfish 19 | 1 / 2 / 4 | 639k / 1.28M / 2.62M | 1 / 2.00 / 4.09 | 21.8 / 20.0 / 18.6 | 1.28 / 1.27 / 1.34 | 311 / 335 / 382 |
| Stockfish 17.1 AVX2 | 1 / 2 / 4 | 684k / 1.39M / 2.92M | 1 / 2.03 / 4.26 | 22.3 / 20.9 / 19.0 | 1.32 / 1.19 / 1.28 | 306 / 322 / 353 |
| Reckless 0.9.0 AVX2 | 1 / 2 / 4 | 528k / 991k / 2.01M | 1 / 1.87 / 3.81 | 19.4 / 18.1 / 15.9 | 1.24 / 1.23 / 1.29 | 144 / 159 / 195 |
| Stormphrax 7.0.0 AVX2 | 1 / 2 / 4 | 782k / 1.58M / 3.20M | 1 / 2.02 / 4.10 | 19.1 / 19.7 / 20.0 | 1.79 / 1.81 / 2.04 | 200 / 206 / 218 |

- NPS scales about linearly with threads for all four, on 4 logical cores. Superlinear figures (above 4.0) are within the noise of one run and should not be read as real.
- At a fixed node budget, more threads give *less* depth for Stockfish and Reckless (the budget is shared, and parallel search wastes some of it). Thread scaling of NPS is not thread scaling of strength; that needs matches at fixed time.
- **Stormphrax counts the node limit per thread**: wall time stayed ~35 s at 1, 2 and 4 threads, so at 4 threads it searched ~4× the nodes. Its depth column is therefore not comparable at equal limits. Any fixed-node match involving Stormphrax must use Threads 1 (as all matches here do).
- Different engines count nodes differently, so NPS across engines is not a strength comparison.

Student engine (`dist/ucrn-mini.mjs`, TypeScript, single thread), `go nodes 200000`:

| Model | NPS | Mean depth | EBF | RSS MB |
|---|---|---|---|---|
| Material `m-0e5ef04a56f3` | 131k | 9.1 | 2.13 | 109 |
| Linear (champion) `m-6f4d6d2f9868` | 128k | 6.9 | 2.85 | 118 |
| MLP 32 `m-c917514a1412` | 109k | 7.0 | 2.60 | 119 |

The trained evaluation searches about 2 plies shallower at the same nodes (finer distinctions mean fewer cut-offs and fewer transposition hits) and still won gate 1. The MLP costs 15% NPS, not an obstacle: it was not gated because it did not beat the linear model on validation data. The student engine is about 5× slower per node than the native engines and has no NNUE incremental update; it is a research instrument, not a competitive engine.

## 2026-12-09 — Labelling: one engine factory per run instead of per chunk

`label` used to create a new `EngineFactory` for every chunk of 2,000 positions, which re-read, re-hashed and re-copied the binary and restarted the engines. Now one factory serves the run (hidden flag `--fresh-factory-per-chunk` keeps the old behaviour for this measurement). Same 4,000 positions (`--max 4000 --seed 9`), Stockfish 17.1 teacher, deep 10,000 / shallow 1,250 nodes, 4 slots, runs alternated:

| Mode | positions/s (3 runs) | mean |
|---|---|---|
| Per chunk (before) | 164.2, 169.2, 170.2 | 167.9 |
| One per run (after) | 172.9, 173.7, 175.2 | 173.9 |

+3.6%, and every "after" run was faster than every "before" run. Labels were identical in both modes (4,000 of 4,000 deep results equal), so the change does not affect data. A small gain: most of the time is search, not start-up.

## 2026-12-09 — Engine match: Stormphrax 7.0.0 vs Reckless 0.9.0 at 100 ms per move

`match --a catalog:stormphrax-7.0.0-avx2 --b catalog:reckless-0.9.0-avx2 --limit movetime:100 --pairs 150 --seed 303 --random-plies 8 --adjudicate` (Threads 1, Hash 16, 4 games at once on 4 cores, binaries verified against their pins). Fixed time, not fixed nodes, because the two engines count nodes differently.

300 games, 150 complete and distinct pairs, 0 invalid, 0 engine failures, 217 adjudicated, 28 games/min. Stormphrax +124 =26 −150, score 0.457, pair interval [0.435, 0.478], **Elo −30 [−45, −15]**: Reckless 0.9.0 is stronger under these conditions (one thread, 100 ms per move on this CPU, 8 random opening moves). Only 26 draws: 8 random plies give unbalanced, sharp starts, so most pairs are one win each; pairing cancels the bias, and the interval is over pairs. Strength at longer time controls or more threads was not measured.

## 2026-12-09 — Training round 2: λ ablation and more teacher data

**λ (weight of teacher score vs game result in the target)**, linear, `ds-sf`, lr-cp 1. Blended losses are not comparable across λ (different targets), so teacher-only and result-only losses are shown:

| λ | val teacher / result | test teacher / result |
|---|---|---|
| 0.5 | 0.03475 / 0.05937 | 0.03893 / 0.06785 |
| 0.75 (champion) | 0.03434 / 0.05927 | 0.03873 / 0.06826 |
| 1.0 | 0.03428 / 0.05932 | 0.03888 / 0.06875 |

Differences are within a few parts in a thousand; every run's best epoch was 1. λ is not a lever at this data size; none was gated.

**More data.** Labelled the remaining 49,227 Stockfish-game positions (273 s, 180 positions/s, 0 failures; one shared factory). Dataset `ds-sf-all` `5edf53f286b0`: train 100,687 / val 12,153 (96 groups) / test 13,066 (104 groups). MLPs again did not beat the linear model on validation (MLP 8: val 0.0328, MLP 32: 0.0395, linear 0.0306). On the common test split (13,066 positions; neither model trained on them):

| Model | blended | teacher | result |
|---|---|---|---|
| Material | 0.03957 | 0.04416 | 0.06912 |
| Champion `m-6f4d6d2f9868` (62k train) | 0.03556 | 0.03885 | 0.06897 |
| Linear `m-8c66b862bc25` (101k train) | 0.03503 | 0.03726 | 0.07163 |

Better on the teacher, slightly worse on results. Sent to gate 3.

**Gate 3: `m-8c66b862bc25` (101k train) vs champion `m-6f4d6d2f9868`.** `gate --limit nodes:5000 --sprt 0,20 --seed 3000`. SPRT accepted **H0** at 61 pairs (LLR −2.99). **Rejected.** With games in flight: 64 distinct pairs / 128 games, +36 =21 −71, score 0.363, pair interval [0.305, 0.422], Elo −97 [−143, −55], pentanomial 13/15/32/2/2.

This is the most informative result of the session: **a model that fits the teacher better on held-out positions (teacher loss 0.0373 vs 0.0389) plays clearly worse.** Checked before believing it:
- Not a sign or encoding fault: teacher loss is better, and the average piece values are sensible in order (P 160, N 349, B 413, R 586, Q 1071).
- What changed: the champion's best validation epoch was 1, so it stayed close to material (P 117, N 315, B 337, R 506, Q 909); the new model trained 20 epochs on more data and moved far from it, with a pawn worth almost half a knight, and its result loss got worse (0.0716 vs 0.0690) while its teacher loss got better.
- Likely cause (hypothesis, not tested): the teacher's 10,000-node score includes tactics a static piece-square evaluation cannot represent; chasing it inflates some values, which helps on the loss and hurts in search. The result-only loss moved in the same direction as playing strength in both gates 2 and 3; teacher loss did not.
- Checked in passing: the student engine's Zobrist layout (castling keys 769–784, en passant 785–792, table 800) has no overlap or out-of-range index; one comment there is misleading and was left alone to keep the engine's hash stable across gates.

Consequences: position loss alone must not select models (the gate exists for this reason and did its job); next candidates should regularise toward the champion or material (weight decay toward the start values) and track result loss.

## 2026-12-09 — Final validation

| Check | Command | Result | Time |
|---|---|---|---|
| Typecheck | `npm run typecheck` | pass | |
| Build | `npm run build` | pass (Leela left out: no Maia network) | |
| Unit + API | `npx vitest run --no-file-parallelism` | **311 passed, 1 skipped** (21 files); baseline was 271 passed, 1 failed, 1 skipped | 4 m 43 s |
| End-to-end, first run | `npm run test:e2e` | **failed** in `tests/e2e-datasets.mjs` ("the add form is still offered after freezing"); later suites did not run | |
| End-to-end, after fix | `npm run test:e2e` | **all passed, exit 0**; Leela suite and the Stockfish-vs-Maia step skipped (no `networks/maia-1500.pb`), as at baseline | 5 m 05 s |

The end-to-end failure was a race in the test, present before these changes (neither the test nor `src/web/datasets.tsx` had been changed): after "Freeze", the page shows the success message and *then* reloads the dataset, and the form disappears only with the reload. The test counted the form immediately after the message. It now waits for the form to be removed (up to 10 s) before asserting, so a form that never goes away still fails. The suite then passed alone three times and in the full run.

The skipped vitest test is the same one skipped at baseline: `tests/native.test.ts` "leaves a confined program with no network…", which runs only when `detectConfinement()` finds a confinement method (none in this container). Network confinement of native engines was therefore not exercised here.

## 2026-12-10 — Milestone 12: two-stage tests, breakthroughs, more engines, faster student engine

**Two-stage tests.** An experiment can set `confirm: {factor}` (2–16). When its SPRT accepts H1, the server starts a confirmation experiment once: the limits are multiplied by the factor and the seed is new. If that also accepts H1, a breakthrough is recorded with the Elo interval and credit (accepted games per worker) for everyone who played either stage. "Major" is a label for a confirmation whose 95% interval lies wholly above +30 Elo; it is not a gate. Tests: `tests/breakthroughs.test.ts` 6/6, `tests/e2e-breakthroughs.mjs` passed.

**Engines.** Pinned Viridithas 20.0.0, PlentyChess 8.0.0, Halogen 16 and Koivisto 9.0 (see `docs/ENGINES.md`). None of them was run: running the downloaded binaries was refused by this environment's permission check, so they have no bench and no match.

**Student engine speed.** Evaluation and the position hash now read the board bitboards directly, instead of building a piece list through chessops. Measured with a fixed-node search (100,000 nodes) on the 28 bench positions with model `m-6f4d6d2f9868`, three alternating runs each, nothing else running:

| Version | nodes/s (3 runs) | Fingerprint of (move, score, depth, nodes) |
|---|---|---|
| Before (`HEAD~1`) | 131,952 / 131,152 / 139,429 | `803abeb4e71dcab9` |
| After | 186,589 / 188,295 / 202,301 | `803abeb4e71dcab9` |

About **+43% nodes per second, with an identical search** (same fingerprint). This is speed, not strength: no Elo is claimed. After the change, about 35% of the profile is chessops move generation; a custom move generator is the next large step and was not started.

**Full test run.** `npx vitest run --no-file-parallelism`: 316 passed, 5 skipped, 1 failed. The failure was `tests/api.test.ts` "reports health", which still expected schema version 7 after migration 0008. Fixed; `tests/api.test.ts` then passed 21/21.

## 2026-12-10 — Milestone 12b: proposals ship to a main line

Added the last stage of the pipeline (migration 0009, `src/api/proposals.ts`, Contribute page "Improve an engine"). A proposal is a fork commit; an administrator builds and approves it and links a two-stage match against the engine's main line; when both stages accept H1 and the main line is still the build it was tested against, the candidate becomes the main line by itself. A single conditional `INSERT` decides this, so two proposals finishing at once cannot both ship against the same base; the loser is marked `needs_rebase`. Nothing is fetched or built by the server.

Validation: `tests/proposals.test.ts` 5/5; `tests/e2e-proposals.mjs` passed; full `npx vitest run --no-file-parallelism` **322 passed, 5 skipped, 0 failed** (23 files); `tests/e2e-breakthroughs.mjs` and `tests/e2e-contribute.mjs` passed again. The full `npm run test:e2e` was not rerun.

## 2026-12-10 — Milestone 12c: fork, strict test, upstream, rewards

Replaced 12b's "ships to the main line" with the flow the project owner asked for. The main line is an official Stockfish commit (set by an administrator) that contributors fork or download as a zip; they submit a commit and its bench; a fork owner's first change waits for a reviewer; desktop workers with `--community-patches` build both commits in a bubblewrap sandbox (diff limited to `src/*.cpp|h`, bench checked, networks checked against their hash names) and play a strict two-stage test (default 250 ms/move, SPRT [0, 5], up to 2,000 games, ×4 confirmation); a passed change is linked to its upstream pull request, which the scheduled handler checks; a merge marks it accepted, awards points and moves the main line. Points (results capped at 300/day, 200 per pass, 2,000 per merge) buy cosmetic boards, piece sets, mods and a badge.

What was and was not tested. No real Stockfish was fetched or built: running downloaded engine binaries was not permitted in that environment, so the pipeline was exercised with a toy C++ UCI engine laid out like Stockfish (`tests/toy-engine.ts`) in a local git repository that git's `insteadOf` maps the GitHub addresses to. GitHub's API was a local stand-in. The sandbox test checks that a sandboxed program cannot read a host file, write to the host or open a network connection.

Results: `tests/proposals.test.ts` 9/9; `tests/patch-build.test.ts` 5/5; full `npx vitest run --no-file-parallelism` 330 passed, 5 skipped, 1 failed — the failure was `tests/match.test.ts` still expecting 501 games to be refused, which this milestone changed on purpose (over 500 only with SPRT, up to 2,000); after updating it, 12/12, and the full run is **331 passed, 5 skipped, 0 failed** (24 files). `tests/e2e-proposals.mjs` passed with the real desktop worker CLI (48 accepted results earned 48 points). `e2e`, `e2e-breakthroughs`, `e2e-sprt` first failed on a 403 from the administrator-only reviewer list loading during sign-out; fixed by loading it only when opened, then passed, as did `e2e-contribute`, `e2e-match`, `e2e-lab`, `e2e-datasets`, `e2e-library`, `e2e-native`, `e2e-engines`. `e2e-lc0` skipped (no Maia network), as at baseline.

## 2026-12-10: Milestone 13, Play, stricter patch test, owner guide

**What was added:**
- **Play page:** against the computer, computer vs computer, and online, in ten modes. It includes fog of war with server-side masking.
- **Cinematic intros:** one per opponent, drawn on a canvas.
- **Stricter patch test:**
  - α is 0.025 per stage.
  - No worker may play more than 34% of a stage's games.
  - Each fork owner may have at most 3 changes waiting or under test.
  - Duplicate commits are refused.
  - The owner can pause all submissions.
- **Training:** a two-stage gate, `import-server` and `--allow-unscored`.
- **Cosmetics:** 14 lichess piece sets, vendored with their licences and hashes, plus luxury and 3D cosmetics.
- **Owner guide:** `docs/OWNER_GUIDE.md`.

**Keyless API research:**
- The Poly Haven API (CC0 3D models) and jsDelivr's data API were refused by this environment's network proxy. Neither was used or tested.
- The 3D view is made with CSS perspective, not with downloaded models.

**What was checked:**
- The intros were checked by screenshots at fixed times, with a paused clock, for all five kinds. The Leela and Stockfish intros were only seen in a standalone preview, because no approved Stockfish build or Leela network exists here.

**Results:**
- `npm run typecheck` is clean.
- The full `npx vitest run --no-file-parallelism`: **348 passed, 5 skipped, 0 failed** (27 files).
- Every e2e script passed: e2e, contribute, match, lab, datasets, library, native, engines, sprt, breakthroughs, proposals (rerun with the new policy) and the new play test.
- `e2e-lc0` skipped its Leela parts because there is no Maia network, as at baseline.
- No Elo is claimed for any opponent. The variant bot is a small depth-limited search.

**Follow-up: owner asset fetcher.**
- Added `scripts/fetch-assets.mjs`. It fetches Poly Haven texture boards (CC0, checked by MD5 and JPEG header) and jsDelivr piece sets (checked by SHA-256, with SVG safety checks and a licence allowlist). It is wired into the shop and the build, and the build checks hashes.
- api.polyhaven.com, dl.polyhaven.org, data.jsdelivr.com and cdn.jsdelivr.net are blocked by this environment's proxy. A request to allow them was declined, so no real asset was fetched and nothing new was vendored.
- `tests/fetch-assets.test.ts` (5/5) runs the script against local stand-ins that use the documented response shapes.
- A texture board made locally for testing rendered on the Play board and was then removed.
- Full `npx vitest run --no-file-parallelism`: 353 passed, 5 skipped, 0 failed (28 files). `e2e`, `e2e-proposals` and `e2e-play` passed again.

## 3D board and owner-added models

- Added a three.js 3D board on the Play page. It is a separate bundle loaded on demand, with turned pieces of its own, click-to-move by raycast, an accessible flat board over it, and a fallback without WebGL.
- Added `scripts/add-model.mjs`. The owner gives it a `.glb` they downloaded; it checks the file and licence, guesses piece names, and pins the hash in `assets/models/manifest.json`. Each set becomes the shop item `mod-3dset-<id>`.
- No real model is included. Sketchfab is blocked from this environment, and the user chose to add models themselves.
- `tests/add-model.test.ts` (3/3) uses a generated GLB shaped like a Sketchfab export, with a turned and scaled root and white pieces only.
- Checked in Chromium (software WebGL) with that GLB as a temporary set: it loaded and scaled, black copies were darkened, and a move played. A bug was found and fixed: darkened copies were invisible because a material array was put on geometry without groups.
- `e2e-play` now also checks the procedural 3D board, playing a move from the keyboard.
- Full vitest: 356 passed, 5 skipped, 0 failed (29 files). `e2e`, `e2e-proposals` and `e2e-play` passed.

## 2D luxury looks and ranks

- The user dropped the 3D model plan and asked for better 2D boards and pieces, and perks for hard work. The 3D board stays; it is optional.
- Added seven luxury boards and two earned ones. Their textures are SVG noise filters written for this project (wood grain, ridged marble veins, banded malachite, lapis with gold flecks, leather, brushed gold), inlined as data: URLs by the build. They were checked by screenshots at small and large sizes and tuned: marble went from blotchy to ridged veins, and tile-edge dots were removed with an inset viewBox.
- Added six piece finishes: CSS filters over drawn sets, and colours for the plain pieces. Each finish was checked on four piece sets.
- Added ranks from lifetime points: discounts of 5–25%, items that are earned only (refused by /rewards/buy with `earned_only`), and at most one finish worn at a time (checked by /rewards/equip). The existing shop tests now expect discounted prices, because their accounts have a rank.
- Tests: a new rank test in `tests/proposals.test.ts`, and `e2e-proposals` checks Silver rank, the badge-unlocked items and discounted buying. Full vitest: 357 passed, 5 skipped, 0 failed. `e2e`, `e2e-proposals` and `e2e-play` passed.


## More looks, rated games, a faster student engine, leagues

**Rewards.**
- 32 more boards, from textures generated by `scripts/gen-looks.mjs` (36 SVG files), and 20 more piece finishes. All were checked on contact sheets; that is how three bugs were found. Grandmaster's hall, Art deco and Neon used `cqw` for gap and padding, which on the board itself resolves against an outer container, so the gaps were huge (now `%`). Black pieces on the Neon board were nearly invisible (now light with a glow). The Gunmetal finish made White darker than Black (now swapped).
- Piece finishes are their own kind (`finish`), bought and worn separately from boards and mods, and every item has a category the shop filters by. Old equip requests that send a finish among the mods still work.
- A change that passes both stages earns 2,500 points (was 200), and a merge upstream earns 15,000 (was 2,000).
- Rated online games (migration 0011): both players stake 10–100 points when the second joins, the winner takes both, and a draw or abort returns them. Each game settles once, and stakes never count toward rank. Games against the computer carry no points, because the server cannot see them.
- Tests: `tests/play.test.ts` has a rated-game test (stakes, payout, refund, idempotent settling, no rank effect). `tests/proposals.test.ts` and `e2e-proposals` cover the new amounts (Gold rank at 17,548 points), the finish kind, equipping the old way, and buying a finish from a category.

**Student engine speed.** Its own board, `src/mini/board.ts`, replaces chessops inside the search. It generates legal moves in chessops' exact order, so the stable move sort, and therefore the search, is unchanged. Moves are made and unmade in place, and the hash is updated incrementally. It is checked by perft on six standard positions (all counts match), and over 150 random games against chessops on move order, position and hash (`tests/mini-board.test.ts`).

Fixed 100,000 nodes on each of the 28 bench positions, model `m-6f4d6d2f9868`, fresh searcher per position, runs alternated, same machine:

| Version | nodes/s (3 runs) | Fingerprint of (move, score, depth, nodes) |
|---|---|---|
| Before (`b4d4041`) | 196,703 / 196,624 / 214,865 | `774d4c0974d0d4fa` |
| After | 725,873 / 755,987 / 858,569 | `774d4c0974d0d4fa` |

That is about **3.7× nodes per second, with an identical search**. In self-play (`match --a mini --b mini --limit nodes:20000 --pairs 16 --seed 7 --random-plies 8 --slots 4`), games per minute went from 17.0 and 15.5 to 51.0 and 46.4, alternating, and all 32 games were identical move for move. This is speed, not strength: no Elo is claimed. The same search also runs the browser's Play opponent.

**Leagues.** `league` plays several engines in one pool, as a round robin or a gauntlet. It is resumable, and pairs are scheduled across pairings so the table stays fair if the run stops early. It reports points, the paired Elo interval for each pairing, and Bradley–Terry ratings relative to the first engine (`tests/league.test.ts`: the schedule, the rating fit on results with a known answer, and a real three-model league of the student engine that resumes). A demonstration league (the gated linear model, plain material, and material with 400-point knights; 5,000 nodes, 20 pairs per pairing, 4 random plies) played 120 games in 47 s. The pairwise intervals were wide, for example linear against material +191 [102, 311]. It shows the tool working and is not a result to rely on.

Also: one shared exit hook for engine processes. A league keeps several engines per slot, and that had tripped Node's listener-count warning.

**Checks.** Typecheck clean. Full `npx vitest run --no-file-parallelism`: 369 passed, 5 skipped, 0 failed (31 files). `e2e`, `e2e-proposals` and `e2e-play` passed. The rated-game controls on the Play page are covered by the API test, not by a browser test.

## Ratings, fair stakes, titles and features, sculpted pieces

**Ratings.** Every reward key has an Elo rating for online games (`src/shared/rating.ts`): start 1500, expected score 1/(1+10^((opponent−you)/400)), K 40 for the first 20 rated games and 20 after, floor 100. A rated game needs a clock and both keys. Settling is one D1 batch: payout, both rating updates, one `rating_history` row per player, then `settled = 1`. Every statement is guarded by `settled = 0`, so a game settles once however many requests arrive (migration 0012).

**Fair stakes.** The pot is twice the stake, and each player puts in round(pot × expected score). The winner takes the pot and a draw splits it, so each player's expected net is zero when the ratings are right, and the favourite wins less and loses more. Checked in `tests/play.test.ts`: at a 400-point gap and a 50-point stake the shares are 91 and 9; the underdog's win moves the ratings by ±18.2 (K 20) and the balances to 909 and 1091. With provisional players at 1480 and 1520 and a 10-point stake, the shares are 9 and 11, and a draw moves each rating by 2.3 towards the other.

**Fair matchmaking.** `POST /play/quick` joins the open rated game with the same variant, clock and stake whose host is closest in rating, within min(600, the host's limit), or opens one that accepts players within 200. Creators can set a limit; joins outside it get 409 `rating_gap`. The lobby shows each host's rating, title and your win/lose amounts.

**Perks that are not looks.** Titles (bought: 2,000–8,000, prestige 25,000 and 60,000; earned: rating peaks 1600/1800/2000/2300, Gold and Grandmaster rank, an upstream merge) and features (Rating history 2,500, Board designer 4,000, Grandmaster computer 6,000). Each feature does something real and is enforced on the server where it can be. The designer's colours are refused without the feature (409), and history is refused without it (409). The Grandmaster computer is a browser-side level, so it is a convenience perk, not a security boundary.

**Pieces.** Drawn pieces are lit as solids with SVG lighting filters (bevel from the alpha channel, diffuse and specular light, contact shadow) in `src/web/piece-filters.ts`. Three material finishes add procedural texture: boxwood and ebony grain, Carrara and Nero veins, brushed silver and iron. The filters use `primitiveUnits="objectBoundingBox"` so the bevel and shadow scale with the piece; they were checked by screenshots at 96 px and 28 px, in Chromium only. The free Flat pieces mod turns the lighting off.

**A bug the browser tests caught.** The first version put an inline `style` attribute on the injected SVG. The page's Content Security Policy refused it, and `e2e` and `e2e-proposals` failed on the console error. It was removed; the wrapper's class positions it.

**Checks.** Typecheck clean. Full `npx vitest run --no-file-parallelism`: 370 passed, 5 skipped, 0 failed (31 files). `e2e`, `e2e-proposals` and `e2e-play` passed. Not checked: Firefox and Safari rendering of the lighting filters.

## 2026-12-11: fair play (round 5)

- Method: per-move engine match, hard-position match, centipawn loss, think-time evenness and time/difficulty correlation, page blur; binomial z with design effect 2 against a rating-band baseline; human review only. This is a statistical screen, not a copy of any commercial system (those are not public), and not proof.
- Synthetic results (tests/fairplay.test.ts, simulated players only): honest 0/200 flagged; one-third engine use 20/20 flagged at 40 games; full engine use all flagged; automation reports flag at once; too few moves never opens a case. No real-player rates exist yet.
- End to end (tests/fairplay-api.test.ts): a real 30-ply rated game, analysed by the real command with the student engine at 3000/300 nodes, opened a case; closing repaid 25 points and 1 rating change once (idempotent on repeat).
- Limits: a web page cannot detect an engine on another device; page reports can be forged, so they only count against their sender. Firefox and Safari rendering of the new piece filters was not checked.

## 2026-12-11: game review, anti-cheat round 6, faster labelling

- Game review: every move is classed by expected-points loss (Lichess win% formula). The classes are best, excellent < 2%, good < 5%, inaccuracy < 10%, mistake < 20%, blunder. Brilliant, great, miss, book and forced have their own rules in `src/shared/review.ts`. Each move gets a plain-language explanation. These are this site's own rules, not chess.com's (theirs are not public). The review engine is the approved Stockfish build when there is one; otherwise it is the student engine, which counts material only and is weak (in a test game it called 2.Qh5 "best").
- Anti-cheat: new streak, near-perfect, instant-on-hard and sudden-jump z-scores, page tamper signs, opponent reports, and a per-game inspector. Synthetic players only (tests/fairplay.test.ts):
  - honest players: 0/200 flagged;
  - engine on one move in three: 20/20 flagged;
  - "second device" (engine on half the moves, no page flags): 20/20 flagged on statistics alone;
  - engine on one move in five, over 50 games: 20/20 flagged.
  There are still no real-player rates.
- Browser check (Playwright): Playwright's own automation was reported on every move, as it should be. A seated player's report reached the queue. A 22-ply rated game was analysed and shown move by move in the inspector.
- Training speed: label stage about 20% faster with identical outputs (see TRAINING.md). The match stage was within noise.

## 2026-12-13: review engine settings, multi-threaded Stockfish

- A second shipped package, `stockfish-19-lite`, is the threaded build from the same npm package (stockfish 19.0.1), with its hashes pinned. It runs only on a cross-origin isolated page; the site already sends COOP and COEP.
- Game review now has settings (Deep review caps: 8 threads, 512 MB hash) for the engine, threads, hash, search limit (nodes, depth or time) and lines. The settings are limited by the build (threads only on the threaded build), the device (cores) and the caps; Deep review raises the caps.
- Browser check (`tests/e2e-review.mjs`, headless Chromium, 4 cores): both builds passed the self-test and were approved. A 13-move game was reviewed with 2 threads, 48 MB hash, depth 12 and 2 lines in about 3.7 s. Nxe5 was classed brilliant and Bxd1 a blunder. No speed comparison between 1 and 2 threads was measured.

## 2026-12-13: perks for money, points for playing

- Money can buy items (Stripe Checkout, off unless the owner sets `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`); it never buys points, since points can be staked. `feature-premove` and earned items are never sold. Items are granted only by a webhook with a valid signature and matching amount, currency and account; a full refund revokes the item unless it was also bought with points.
- New ways to earn without engine work: 20 points per finished rated game of at least 20 plies (5 a day, once a day per opponent, different networks, not for closed accounts) and seven one-off milestones. Both count toward rank. Migration 0015.
- What is locked did not change: Deep review and the other features stay perks; play, standard review, the eval bar where allowed and Analyse stay free.
- Tests: `tests/pay.test.ts` (9 tests: signature checks, price validation, milestones, checkout against a local stand-in for Stripe, signed and forged webhooks, amount/account mismatch, idempotent grants, partial and full refunds, a refund not taking an item also bought with points, provider failure, payments off by default; points for playing with same network, too-short game, repeat opponent, daily cap and closed account) and `tests/e2e-pay.mjs` (Chromium: the rewards page with payments off and on, the item appears after the signed webhook). Full vitest: 404 passed, 5 skipped (environment-dependent, as before).
- Later the same day: the local stand-in for Stripe was removed from the tests. Webhooks are tested with events signed by the endpoint secret against the real endpoint; starting a checkout is tested against the real Stripe API only when `STRIPE_TEST_SECRET_KEY` (a test-mode key) is set, and is otherwise reported as skipped. Without a key the tests check that a provider failure gives 502 `payment_provider` and records nothing. Checkout has not yet been run against Stripe test mode.

## 2026-12-13: training cycles, and which training settings help

Machine: one 4-core Linux container, shared. Student engine (`mini`) only, plus the shipped WebAssembly Stockfish 19 lite as an optional teacher; no native engine was run. Every Elo figure below comes from paired, colour-swapped games with seeded openings (4 random plies), never from losses.

**The `cycle` command** runs self-play → positions → labels → dataset → train → two-stage SPRT gate, then repeats from the new champion. Seed 7, 150 self-play pairs (champion at 3000 vs 6000 nodes), labels from the champion's own search (deep 20000 / shallow 2000 nodes), dataset from the last 3 cycles, gate at 5000 nodes then 10000.

Wall times are rough: the runs shared the four cores with each other and with browser tests.

| Run | Cycle | Gate result | Wall time |
|---|---|---|---|
| Training settings λ 0.75, blended early stopping (the `train` defaults) | 1 | promoted: screen +81 [+38, +127], confirm +89 [+46, +134] | 21 min for both cycles |
| same | 2 | promoted over cycle 1: confirm +66 [+30, +104] | |
| λ 0.5, anchor 0.002, quiet-best, result-loss early stopping (first proposed as new defaults) | 1 | rejected: inconclusive after 300 pairs, +7 [−16, +30] | 17 min for both cycles |
| same | 2 | rejected: H0 after 76 pairs, −85 [−134, −40] | |
| λ 0.75 defaults, teacher `shipped:stockfish-19-lite-single` | 1 | promoted: screen +91 [+47, +137], confirm +153 [+101, +212] | 23 min |

SPRT stops early when a run of games goes well, so the Elo it reports on stopping is biased upward. Every model was therefore also played at fixed length, on the same 150 opening pairs (seed 77, 5000 nodes, 300 games each):

| Model | Opponent | Elo |
|---|---|---|
| cycle 1 (λ 0.75) | material | +23 [−9, +55] |
| cycle 2 (λ 0.75) | material | +78 [+46, +112] |
| cycle 2 | cycle 1 | **+43 [+11, +74]** |
| cycle 1, Stockfish-lite teacher | material | +71 [+40, +103] |
| cycle 1, Stockfish-lite teacher | cycle 1, self-taught | +2 [−30, +34] |
| cycle 1 at 10000 nodes | material | +66 [+34, +100] |
| cycle 2 at 10000 nodes | material | +113 [+81, +148] |

**Ablation** on the cycle-1 labels (identical in both runs apart from the teacher's file path, checked field by field). Each change was applied alone to the λ 0.75 settings, then played against material on the same openings:

| Change | Elo vs material |
|---|---|
| none | +23 [−9, +55] |
| quiet-best datasets | +33 [+3, +64] |
| anchor 0.002 | +66 [+35, +99] (but −21 [−53, +10] head-to-head against "none") |
| quiet-best + anchor | +36 [+5, +67] (+29 [−5, +62] head-to-head against "none") |
| λ 0.5 | −24 [−58, +10] |
| result-loss early stopping | identical model to "none" (best epoch 1 either way) |
| all four | −33 [−65, −1] |

Conclusions:
- Cycles compound: cycle 2 beat cycle 1 by +43 in a fixed-length match, and the gap to material grows with search depth (+78 at 5000 nodes, +113 at 10000).
- λ 0.5 (more weight on game results) is the change that hurt. With about 300 games a cycle, each game's single result is shared by about 130 positions, so the result signal is mostly noise; validation and test result loss differed by 20% in cycle 2.
- Anchor and quiet-best showed no reliable gain once played head-to-head. They stay as options, off by default; the `cycle` defaults went back to the `train` defaults.
- No loss tracked strength. The Stockfish-taught candidate had a *worse* held-out result loss than material (0.0951 vs 0.0856) and still beat it; the old cycle-1 model's teacher loss was worse than material's too. Only games decide.
- The shipped Stockfish lite teacher is not clearly better than self-labelling after one cycle (+2 head-to-head) and takes about twice as long, so the default teacher stays the champion itself.

Bugs found while doing this, all fixed with tests:
- The student engine could stop inside its first iteration under a small node limit and report no score, so 711 of 1,952 positions in a small cycle were silently dropped. Depth 1 now always finishes.
- A cycle could not resume after a stop between the gate's decision and saving `cycle.json`.
- A cycle could not resume with a different `--slots`.
- Too small a hold-out was found only after labelling, and then blocked the folder for good.
- The replay window kept the oldest label of a repeated position.

## 2026-12-24: player ratings measured, larger models, positions from the engine's own search

**Player ratings.** `rating-check` replays the January 2013 file of the Lichess open database (121,332 games, 60,666 scored). Log loss in bits: Glicko-2 with one rating 0.8923, by speed 0.8989, the old Elo rule 0.9124, Elo by speed 0.9169. The site moved to Glicko-2 with one rating. Method and intervals: `docs/RATINGS.md`.

**A larger dataset.** `import-evals` turns the Lichess evaluation database (CC0) into a packed dataset. From the first 300 MiB: 1,973,646 training positions, dataset `5cd20b196f05…`. New model kinds `tapered` and `nnue` (see `docs/TRAINING.md`). Same data, same schedule, test loss and then games:

| Model | Test loss |
|---|---|
| material values | 0.0396 |
| `linear` `m-6fd242aa67f1` | 0.0287 |
| `tapered` `m-99c26dc9c1ef` | 0.0273 |
| `nnue`, 64 units `m-d64a011aeb50` | 0.0172 |
| `nnue`, 128 units `m-24e07ac101d4` | 0.0163 |

League, 360 games, 5,000 nodes, 6 random plies, seed 11:

| Pairing | Elo |
|---|---|
| nnue 64 v nnue 128 | **+70 [+23, +121]** |
| nnue 64 v tapered | +9 [−45, +63] |
| nnue 128 v tapered | −17 [−69, +34] |

The networks cut the loss by more than a third against the tables and were **not** measurably stronger, and the larger network, with the lowest loss of all, lost to the smaller one. Loss did not track strength here either.

**Why.** An evaluation is asked about the positions a search visits, not about positions from games. Mean squared error in expected score against a 4,000-node Stockfish-lite search:

| Model | Visited by the tapered model's search (720) | Visited by the 64-unit network's search (720) | Dataset test positions (698) |
|---|---|---|---|
| material | 0.0784 | 0.0735 | 0.0335 |
| linear | 0.0774 | 0.0755 | 0.0250 |
| tapered | 0.0760 | 0.0734 | 0.0243 |
| nnue 64 | 0.0677 | 0.0604 | 0.0151 |
| nnue 128 | 0.0683 | 0.0650 | 0.0154 |

Errors are two to four times larger where the search actually looks, and most of what training gained on the test positions is gone there. The 128-unit network is worse than the 64-unit one on both sets of visited positions, as in the games.

**The fix tried.** `visited` samples positions from the model's own searches and has a stronger engine score them, the idea of DAgger (Ross, Gordon and Bagnell, 2011, <https://arxiv.org/abs/1011.0686>). 12,537 searches of `m-d64a011aeb50`, 288,065 training positions scored by the shipped Stockfish lite at 1,000 nodes (dataset `4a3dc9bfd85b…`). A 64-unit network trained from scratch on both sets, same schedule: `m-525d1ef923fd`, test loss on the joined set 0.0222 (material 0.0449). Its loss on the first dataset alone was not the thing to look at, so it went straight to games, 240 a pairing, seed 21, decided before the match started:

| `m-525d1ef923fd` against | Limit | Score | Elo |
|---|---|---|---|
| `m-d64a011aeb50` (same network, first dataset only) | 5,000 nodes | 55.6% | **+39 [+4, +75]** |
| `m-99c26dc9c1ef` (tapered) | 5,000 nodes | 53.7% | +26 [−9, +62] |
| material | 5,000 nodes | 66.2% | **+117 [+78, +159]** |
| material | 100 ms, 120 games, seed 31 | 60.4% | **+73 [+25, +125]** |
| `m-99c26dc9c1ef` (tapered) | 100 ms, 120 games, seed 31 | 47.1% | −20 [−73, +32] |

Conclusions:
- Training on positions from the engine's own search made the same network stronger, where a larger network and a lower loss had not. One round, one seed: a second round is worth trying, and so is a different seed.
- The network searches about half as many positions a second as material values. That costs it part of its lead at equal time, and all of its lead over the tables. A faster network evaluation in `src/mini/model.ts` would be worth more here than a lower loss.
- `m-525d1ef923fd` now plays as the UCRN Student in the browser (`engines/student/`). It beat the material values used until now at both limits. `mini` on the command line still starts from material, so earlier commands and experiments mean what they did.

**Fair play measured.** The scoring now comes from 6,112 Lichess games of June 2025 instead of assumed distributions; method, figures and limits are in `docs/FAIR_PLAY.md`. Two mistakes found on the way:
- The spread between players of one rating was first estimated by regression on the size of each account's sum. All accounts had about the same number of moves, so the estimate was unstable (negative for one test). Pairs of games by the same player give it directly.
- One average over all moves hid an engine used only at the critical moments (2% caught after 24 games). Testing those moves alone as well finds 62%.

**An opponent that errs like people.** The practice partner is fitted to 21,749 moves by Lichess players rated 600 to 2600; method, figures and limits are in `docs/HUMAN_MODEL.md`. Noted on the way:
- With win chance alone, every move in a won position scores the same and the partner wandered for hundreds of moves. Adding how much of the lead a move keeps, in pawns, fixed most of it. Games are still long.
- Newton's method diverged on the first fit. Halving any step that does not improve the likelihood is enough.
- The higher of two settings 400 points apart scored 65% to 74% over 42 games a pair, where the rating formula expects 91% between people. The setting is whose choices are copied, not a strength.
