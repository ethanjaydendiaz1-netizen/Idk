# UCRN training pipeline

Status: **built and tested on CPU**, run on one 4-core Linux machine. No GPU was available and none was used. Results are in `docs/research/LOG.md`.

## What it is for

UCRN can now improve an engine and *prove* the improvement in games, end to end, on ordinary hardware:

```
self-play (real engines) → positions → teacher labels → versioned dataset → train → validate → gate by SPRT in real games → registry
```

The engine being improved is **ucrn-mini** (`src/mini/`), a small, deterministic alpha-beta searcher in TypeScript with a pluggable evaluation. It is deliberately weak and simple: it exists so that the *training loop* can be measured honestly on CPU. It is not a competitor to Stockfish and is never presented as one.

## Why this design, and what was rejected

| Option | Decision | Reason |
|---|---|---|
| AlphaZero / Leela-style reinforcement learning (policy-value net + MCTS) | **Rejected for now** | Needs millions of self-play games through a large network; on 4 CPU cores that is weeks for a weak result. The interfaces below (datasets with policy targets, registry, gate) are what a GPU backend would plug into. |
| Transformer evaluation | Rejected | No hardware to train or run it at useful speed; no evidence it would beat a small NNUE-style net at this budget. |
| Supervised distillation from a strong engine into a cheap evaluation (Texel tuning, NNUE-style) | **Chosen** | This is how most strong CPU engines train today (Stockfish's NNUE data comes from search-labelled self-play; Stormphrax and others train from their own search). It is cheap, stable and measurable. |
| Raw game results as the only target | Rejected as sole target | Very noisy per position; blended with the teacher's evaluation (lambda), as in `nnue-pytorch`. |

## Stages and files

| Stage | Command | Code | Output |
|---|---|---|---|
| Self-play / match | `match` | `src/train/match.ts`, `games.ts`, `pool.ts` | `games.jsonl` (one validated game per line), report JSON |
| Extraction | `extract` | `data.ts` `extractPositions` | `positions.jsonl` |
| Labelling | `label` | `stages.ts` `labelFile`, `data.ts` `labelPositions` | `labelled.jsonl` |
| Dataset | `build` | `data.ts` `buildDataset` | `train/val/test.jsonl` + `manifest.json` |
| Dataset from evaluated positions | `import-evals` | `packed.ts` `importEvals` | `train/val/test.bin` (32 bytes a position) + `manifest.json` |
| Dataset from the engine's own search | `visited` | `visited.ts` `visitedPositions` | the same packed form |
| Training | `train` | `stages.ts` `trainModel`, `trainer.ts` | checkpoint in the registry, metrics |
| Gate | `gate` | `stages.ts` `gateModel`, `registry.ts` | decision recorded; champion changes only on H1 |
| Whole loop | `cycle` | `cycle.ts` `runCycles` | `DIR/cycle.json`, `DIR/registry/`, one folder per cycle |
| Benchmark | `bench` | `bench.ts` | NPS, EBF, depth, memory |

All are subcommands of `node dist/ucrn-train.mjs` (built by `npm run build`). `node dist/ucrn-train.mjs --help` lists the options.

### Self-play

- Engines are named by spec: `catalog:<id>` (a binary pinned in `engines/catalog.json`, used only if SHA-256 and size match), `shipped:stockfish-19-lite-single` (the WebAssembly Stockfish 19 lite build this release ships in `public/engines`, run by Node after every file is checked against the hashes in `src/shared/release.ts`; nothing is downloaded, so it works where native binaries cannot be fetched or run) or `mini[:model.json]`.
- Pairings are configurable: an engine against itself, two versions, strong against weak (different node limits), or two different engines.
- Openings: a built-in line chosen by a seeded RNG, then `--random-plies K` uniformly random legal moves. Each opening is played twice with colours swapped. Everything is fixed by `(seed, pair)`, independent of how many pairs ran before.
- One engine thread per process and one slot per core, so the pool never oversubscribes the CPU. A slot keeps its engine processes from game to game (one start, one network load). A binary is read, hashed and privately copied once per run, not once per process.
- Every game is validated (`validateGame`: legal moves, hash, result derived from the moves) before it is written, and again when read. Games are appended one line at a time; an interrupted run resumes and skips games already present. A torn last line is reported and skipped.
- Optional adjudication (`--adjudicate`): win when both sides' scores stay beyond 1000 cp for 4 moves each, draw when within 10 cp for 8 moves after ply 80. Adjudicated games are marked as such, and validation checks the game was still in progress.

### Leagues

`league --engines SPEC,SPEC[,…] --out games.jsonl [--gauntlet] [--limit nodes:N] [--pairs N] [--seed S] [--random-plies K] [--slots N] [--adjudicate] [--report FILE]` plays several engines or models against each other in **one** pool: round robin (every pairing) or `--gauntlet` (the first engine against each of the others, to test one candidate against a field). Every pairing plays the same seeded openings, paired with colours swapped; pairs are scheduled pair 0 of every pairing, then pair 1, … so the table is fair if you stop early, and all cores stay busy until the last game instead of between matches. Same game records, validation and resume as `match` (each pairing is its own run in the file). It prints points per engine, each pairing's paired score and Elo interval (the same statistics as `match`), and one Bradley–Terry rating per engine fitted to all games, relative to the first engine. Ratings hold only for those engines, that limit and those openings; an engine that won or lost every game has none. Adjudication is off unless you ask. `src/train/league.ts`, tests in `tests/league.test.ts`.

### Student engine speed

The student engine searches on its own board (`src/mini/board.ts`): legal moves in exactly chessops' order, make and unmake in place, and an incrementally updated hash. Its search visits the same nodes and returns the same moves, scores and depths as before (same fingerprint over the 28 bench positions; 32 of 32 self-play games identical), about 3.7× faster per node and 3× more self-play games per minute (see `docs/research/LOG.md`). `tests/mini-board.test.ts` checks perft counts on six standard positions, and the move order, positions and hashes against chessops over 150 random games.

- **Self-play of one engine against itself at equal fixed nodes repeats every game:** with a deterministic engine, the colour-swapped game of a pair is the same game (measured: 300 of 300 pairs). Half the games then add nothing; `match` prints a warning. Use different node limits, two different models, or accept the cost.

### Extraction

Keeps positions that suit a static evaluation: after the first 8 engine plies, not in check, the move played was quiet (no capture or promotion), the score was not a mate and was within 2500 cp. Positions are deduplicated by UCRN's position key (`src/shared/positions.ts`, the same key as server datasets). Each position records **every opening group it was reached from**.

### Labelling

A teacher engine searches every position twice: a deep search (the label) and a shallow one (a sixteenth or eighth of the budget). Stored per search: score (cp or mate, White's side), WDL when reported, best move, PV, depth, nodes. Derived:

- `target`: the teacher's expected score for White (WDL if reported, otherwise the logistic of centipawns, mate as 0 or 1).
- `difficulty`: |expected score(deep) − expected score(shallow)| + 0.25 if the best move changed. This measures **how much more search changed the answer**, an uncertainty signal used for sampling. It is a property of the teacher at those budgets, not of chess.

Labelling is resumable and can label a seeded subsample (`--max`). Positions the teacher could not score are counted and listed with the reason. The student engine always finishes depth 1 whatever its node limit, so a small shallow budget still gives a score; when its first iteration could stop early, a busy position at 40 nodes gave no score at all and was dropped (711 of 1,952 positions in the test cycle).

### Datasets and leakage

- **Split by opening group, not by position or game.** The two colour-swapped games of a pair share an opening and their early positions, so a per-game or per-position split would leak. Group = SHA-256 of start position and opening moves; split = SHA-256(seed:group) against the val/test fractions.
- A position reached from groups in different splits is placed in **train only**, so no validation or test position is ever trained on (tested in `tests/train.test.ts`).
- Selection applies to train only: optional cap, optional phase balancing (opening/middlegame/endgame by non-pawn material), and difficulty-weighted sampling (probability ∝ 1 + w·difficulty). Validation and test are never subsampled, so they stay comparable between experiments.
- `manifest.json` records sources with their SHA-256, options, counts per split and phase, dropped counts, teachers, and a SHA-256 of every split file. `version` is the SHA-256 of the manifest body. Loading verifies both and rejects malformed samples or illegal positions. A dataset directory is never overwritten.

### Training

- Models (`src/mini/model.ts`), chosen with `--model`. Checkpoints are plain JSON, validated on load (shape, finite numbers).

  | Kind | What it is |
  |---|---|
  | `linear` | 768 piece-square weights, a bias and a side-to-move term. With only material values it is a plain material count |
  | `tapered` | Two piece-square tables, middlegame and endgame, mixed by the pieces left on the board |
  | `mlp` | 768 sparse inputs → H clipped-ReLU units → 1 |
  | `nnue` | As modern engines do it: each side's view of the board through one shared layer of `--hidden` units, updated move by move, then one of `--buckets` output layers by the number of pieces, plus a piece-square shortcut. Runs in whole numbers, so every machine gives the same score |
- Loss: MSE between sigmoid(score·ln10/400) and `λ·teacher + (1−λ)·result`. Adam, seeded shuffling, early stopping on validation loss; the test split is only reported.
- Optional weight decay (`--l2`) is decoupled (AdamW style: each step multiplies weights, not biases, by 1 − decay). Adding `l2·w` to the gradient was tried first and is wrong here: Adam normalises the gradient, and with weights in centipawns the decay term swamped the data and zeroed the model (see `docs/research/LOG.md`).
- Reported with every model: train/val/test loss against the blended target, the teacher alone and the result alone, plus **reference losses** of the material model and of a constant 0.5, so a loss can be judged.

### Many evaluated positions (`import-evals`)

`import-evals --file FILE[,FILE] --out DIR` turns the Lichess evaluation database (public domain, CC0; https://database.lichess.org/#evals) into a packed dataset. It reads `.jsonl` or `.jsonl.zst`, and the first part of a download is enough: the database is many gigabytes, and a cut last block is left out and recorded.

- It keeps positions with a score from depth 20 or more, not in check, not already decided, and whose best move neither captures nor promotes. Every dropped position is counted by reason in the manifest.
- **Split by pawn structure**, because the database holds many positions from the same analysed game with nearly the same score. All positions that share a pawn structure go to one split.
- These positions have no game results, so `--lambda` and `--select result` do not apply.

### Positions the search itself visits (`visited`)

`visited --data DIR --model FILE --out DIR2 --count N`, then `train --data DIR,DIR2`.

A static evaluation is mostly asked about positions no game reaches: pieces left hanging, exchanges half way through, one side a rook up. A model trained only on positions from games meets those for the first time while playing. The larger the model, the more freely it can be wrong there, and a lower loss on game-like positions hides it. `visited` searches from positions of a dataset with the model as it is, samples the positions it was asked to evaluate, and has a stronger engine score them. Training on both sets together closes the gap. In imitation learning this is dataset aggregation, "DAgger" (Ross, Gordon and Bagnell, 2011, https://arxiv.org/abs/1011.0686). It can be repeated with the new model.

- The split seed and fractions are taken from the source dataset, so a pawn structure is in the same split in both. `train` refuses sets that were split by different rules.
- The teacher is the shipped Stockfish by default. It stops on a few odd positions; it is then started again and the position is left out and counted.

What this measured is in `docs/research/LOG.md`, 2026-12-24.

### Registry and gate

- `registry.json` plus content-addressed checkpoints (`m-<sha256 prefix>.json`). Nothing is overwritten or deleted. The registry file is replaced atomically.
- The first champion is set explicitly (`champion --material` makes the untrained material model the baseline).
- `gate` plays the candidate against the champion: paired, colour-swapped games from seeded random openings, equal node limits, SPRT (default H0 = 0, H1 = 20 Elo, α = β = 0.05). **Only an H1 decision promotes the candidate.** H0 or an inconclusive result rejects it, with the reason and the match report recorded. The former champion keeps its checkpoint and record. If the champion changed while the gate ran, the decision is refused.
- Training loss never promotes a model.

### Two-stage gate, server import and unscored positions

- `gate --confirm-factor N` (default 2) works like the site's two-stage test. After the first SPRT accepts H1, a second match runs with every limit multiplied by N and a seed of its own, and it must also accept H1 before the candidate is promoted. `--confirm-factor 1` gives the old single stage.
- `import-server --server URL --experiment ID[,ID] --out games.jsonl` adds a server's finished match games to a local games file.
  - Each game is rebuilt from its moves and checked with the same validator as self-play games. A game whose moves, result or hash do not agree is refused and counted.
  - Games already in the file are skipped.
  - Imported plies carry no engine scores.
- `extract --allow-unscored` keeps positions that have no score, for example imported games. Label them with `label` before training.

### One command for the whole loop (`cycle`)

`node dist/ucrn-train.mjs cycle --dir DIR [--cycles N]` runs self-play, extraction, labelling, dataset, training and the gate, then starts again with whatever the gate decided is the champion. It needs nothing but the student engine.

- **Resumable.** `DIR/cycle.json` records each step as it finishes. Run the same command again after an interruption and it carries on from the first step not done. A step whose output is already there is never redone.
- **Comparable.** A folder keeps the settings it started with. A run with other settings in the same folder is refused; use a new folder to compare settings. `--slots` is the exception: it changes only speed, so a folder can be resumed with any number. A gate decision already in the registry (the run stopped just after recording it) is taken as it is, not played again.
- **Self-play** is the champion at `--self-play nodes:3000` against itself at twice that, because equal fixed nodes would repeat every game.
- **Labels** come from the champion's own deeper search (`--teacher champion`, deep 20000 / shallow 2000 nodes), or from any engine spec you give.
- **Datasets** use the labelled positions of the last `--window 3` cycles, so each model learns from more than one generation of games. `--hold-out` sets the share of opening groups kept back for validation and again for testing (0.1 each by default). If either holds fewer than 200 positions the cycle stops there, keeps no dataset and says to start a new folder with more `--pairs` or a larger `--hold-out`. The newest cycle's file is read first, so a position labelled again by a later champion keeps the later label.
- **Training** warm-starts from the champion when it is the same kind of model. The anchor applies only to a warm start (a given model, or material values for a linear model); a network trained from random weights is not anchored.
- **The gate** is the same two-stage SPRT gate as `gate` (5000 nodes, then ×2).

Training uses the same defaults as `train` (λ 0.75, early stopping on the blended loss). Three options exist for experiments; each was measured in games, and none is on by default:

| Option | What it does | Measured (cycle 1 labels, 150 paired games vs material, 5000 nodes) |
|---|---|---|
| `--quiet-best` | Drops positions where the teacher's best move captures or promotes, since a static evaluation cannot see the tactic | +33 [+3, +64] vs +23 [−9, +55] without: no reliable difference |
| `--anchor 0.002` | Each step pulls the weights a little back toward the warm start (decoupled, like weight decay, but toward the champion instead of zero) | +66 [+35, +99] vs material, but −21 [−53, +10] head-to-head against the unanchored model: no reliable gain |
| `--select result` | Early stopping on validation loss against game results instead of the blended loss | Chose the same epoch, so the same model, in cycle 1. Validation and test result loss disagreed by 20% in cycle 2: positions from one game share one result, so with a few hundred games this loss is noisy |
| `--lambda 0.5` | More weight on game results in the target | −24 [−58, +10] vs material; with all three options above, −33 [−65, −1]: **worse** |

With the defaults, two cycles in a row were promoted (`docs/research/LOG.md`, 2026-12-13).

## Threat model for training data

Training is a new trust boundary: data and checkpoints may one day come from other computers.

| Threat | Control now | Remaining |
|---|---|---|
| Malformed or malicious game records | Every game re-validated from scratch (legality, hash, result from moves) before use | A fabricated *legal* game with fabricated scores passes. Mitigated locally by producing data on trusted machines only |
| Tampered dataset files | SHA-256 per split and a manifest version hash, checked on load | No signatures: a person who can rewrite both files and manifest can rewrite the dataset |
| Poisoned labels (wrong teacher scores) | Teacher identity (hash) recorded per sample; labelling runs locally | Contributed labels would need replication (two workers, compare), as for analysis jobs. Not built |
| Malicious checkpoint | Checkpoints are JSON numbers, validated for shape and finiteness; nothing in a checkpoint is executed; registry hashes are checked before use | A valid but adversarial model only makes the student play badly, which the gate catches |
| Unknown executables | Engines run only from the pinned catalogue (hash and size), or the project's own student engine | Hash pinning is not sandboxing (see SECURITY_MODEL) |
| Evaluation drift | Gate criteria are fixed in code and recorded with every decision; a candidate cannot change them | |

## Fair-play analysis (`fairplay` command)

`node dist/ucrn-train.mjs fairplay --server URL [--games 50] [--dry-run]` with `UCRN_ADMIN_SECRET` set. It signs in, fetches finished rated games that have no report, analyses them ten at a time and uploads the reports; lines starting `case open` on stderr name accounts that now need review. The last line on stdout is `{analysedGames, engine}`. See [OWNER_GUIDE.md](OWNER_GUIDE.md), "Fair play", for how to use it and [FAIR_PLAY.md](FAIR_PLAY.md) for how the scoring was measured. Keep the default engine and limits, or the reports are not scored.

## Puzzles and the practice partner (`puzzles`, `human-moves`, `human-fit`)

These make two things for the Play side of the site, not for the student engine.

- `puzzles --file lichess_db_puzzle.csv.zst --out DIR` chooses the site's puzzles from the Lichess puzzle database. See [PUZZLES.md](PUZZLES.md).
- `human-moves --pgn games.pgn.zst --out moves.jsonl [--part K/N]` samples one choice from each player in rated blitz and rapid games and scores every legal move with the shipped Stockfish. Names are replaced by a hash. `human-fit --data moves.jsonl [--out FILE]` checks the model on players each fit has not seen, prints the report and writes the weights. See [HUMAN_MODEL.md](HUMAN_MODEL.md).

## Speed of the student engine's search

Most moves no longer need a make-and-test legality check. Move generation finds pinned pieces once per position. It then tests only king moves, en passant, moves made while in check, and moves of pinned pieces. Every other move cannot expose the king. Quiescence generates captures directly instead of filtering a full move list. The search also passes its own check status down, so it is not computed twice.

The output is unchanged. A comparison against the old generator, over 600 random games of up to 120 plies from three start positions, found the same full and captures-only move lists in the same order at every position. `tests/mini-board.test.ts` (perft and chessops order) also passes. The pipeline below was compared with identical seeds; games, positions, labels and dataset splits are identical except for row order, timings and the engine file's hash.

| Stage (4 cores) | Before | After |
|---|---|---|
| `match` mini vs mini, 3000/6000 nodes, 40 pairs | 41.0 s, 31.9 s | 30.8 s, 33.6 s (within noise) |
| `label` deep 20000 / shallow 2000 nodes, 9,733 positions | 71.5 s, 72.0 s | 55.1 s, 59.3 s (about 20% less) |
| Search alone, 4 positions × 600k nodes (best of 3) | 3.04–3.10 s | 2.62–2.69 s (about 13% less) |

The shared machine is noisy (±20% between runs), so these figures are two runs each, not a careful benchmark. The match stage plays short searches, and process start-up is a large part of its time there.

## Not built (honest list)

- GPU training and GPU workers. The `train` stage is the interface a GPU backend would implement: read a manifest-checked dataset, write a validated checkpoint to the registry.
- Policy targets are stored (teacher best move and PV) but no model uses them yet.
- Distributed self-play through the coordinator. Local runs are the source of training data; the server's match experiments (now with distinct openings per pair) can supply games, but there is no export of server games into this pipeline yet.
- Clustering of positions, and active learning beyond difficulty-weighted sampling.
- Contributed (untrusted) training data: needs replication and a reputation design first.
