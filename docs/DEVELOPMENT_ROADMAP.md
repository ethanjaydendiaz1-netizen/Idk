# UCRN Development Roadmap

Each milestone ends with: files changed, tests actually run, failures, limitations, and anything mocked. A milestone is not done until its exit test passes.

| M | Builds | Main files | Exit test | Main regression or dependency risk |
|---|---|---|---|---|
| 0 | Audit, spikes, these documents | `docs/` | Schema SQL executes; constraint checks pass | none |
| 1 | Shell, navigation, design tokens, API base, migration 0001, health, engine and experiment registry, admin session | `src/api`, `src/web`, `src/shared`, `migrations/0001` | Create engine and experiment, restart, still there; unauthenticated write refused | Auth mistakes; Worker and Vite config |
| 2 | UCI parser, Stockfish adapter, local analysis view | `src/shared/uci`, `src/engine`, `public/engines` | Real search in Chromium: bounds, mate, timeout, stop, crashed-worker recovery; `searchmoves` tested | Parser edge cases; licence files must ship |
| 3 | Jobs, leases, heartbeats, retry, submit, validation, migration 0002 | `src/api/coordinator`, `src/shared/jobs` | Duplicate, expiry, wrong owner, malformed, two simultaneous claims | CPU limit; write quota |
| 4 | Opt-in contributor page | `src/web/contribute`, `src/engine` | **Core loop end to end** in Playwright: create, claim, compute, submit, validate, display; close tab mid-job and see reassignment | Tab throttling |
| 5 | Matches, openings, PGN, statistics | `src/shared/stats`, `migrations/0003` | Statistics match hand-computed fixtures; illegal game rejected; duplicates counted once | Misleading statistics |
| 6 | Disagreement lab | `src/shared/disagreement`, `src/web/lab` | Two **builds** compared on real positions; every score component traceable | Needs a second engine (see below) |
| 7 | Position ingestion, dedup, datasets, export | `migrations/0004` | Re-import adds nothing; export checksum stable | Dataset licences |
| 8 | Research library | `src/web/library` | Non-redistributable resource cannot be downloaded | |
| 9 | Lc0 adapter | `public/engines`, adapter | Same exit test as M2, plus cross-origin isolation in production | zerofish packaging |
| 10 | Advanced research, training backends, GPU, desktop | | separately planned | |

## Agreed order

**1, 2, 3, 4, 5, 9, 6, 7, 8, 10.** Lc0 (9) comes before the disagreement lab (6) so the lab compares different architectures. Accepted 2026-12-04.

## Not started and not claimed
Server-side training backends, GPU workers, server-side self-play, release signing, position clustering, accounts.

## Status

- **M0 to M9 done; M10 started with the desktop worker only**, tested locally (interface in Chromium only). Not yet deployed to Cloudflare.
- M2 note: the crash-recovery browser test raises a simulated error on the engine worker; timeout and stop use the real engine.
- M3 note: job logic lives in `src/api/coordinator.ts` and `src/shared/validate.ts` (the planned `jobs.ts` was not needed). A command-line worker was added so the loop runs with a real engine before the browser contributor exists.

- M4 note: the contributor page is `src/web/contribute.tsx` with its session in `src/web/contribution.ts`, which keeps running (with visible controls) across pages. The protocol loop runs on the main thread; only the engine is in a Web Worker. A browser run and a command-line run matched exactly, on one machine.

- M5 note: the server stores UCI moves and PGN is written in the browser (not stored as first planned). Match jobs use one replica; one worker plays both sides.

- M9 note: Leela via zerofish, network supplied by the operator. Exit test met in headless Chromium (`tests/e2e-lc0.mjs`) except production isolation, which needs a real deployment.

## Milestone 12 (in progress): two-stage tests, breakthroughs, credit

Built and tested locally, not deployed: `confirm` and `author` on match experiments; automatic confirmation at a larger budget when the sequential test accepts H1 (`src/api/breakthroughs.ts`, called once per decision from `stopIfDecided`); breakthroughs and per-worker credit (migration 0008); `GET /breakthroughs`, `GET /contributors`, `POST /workers/credit`; optional public credit name for browser and desktop workers; Contribute page sections. Tests: `tests/breakthroughs.test.ts`, `tests/e2e-breakthroughs.mjs`.

Milestone 12c, fork → strict test → upstream → rewards (migration 0009, `src/api/proposals.ts`, `src/api/rewards.ts`, `src/cli/patch-build.ts`): the main line is an official commit people fork and download; a fork owner's first change waits for a reviewer, later ones are tested at once; desktop workers with `--community-patches` build both commits in a bubblewrap sandbox and play the strict two-stage test (`PATCH_POLICY`); a passed change is linked to its upstream pull request and checked until merged or closed; merged changes move the main line and earn points; points buy cosmetic looks (Rewards page). Tests: `tests/proposals.test.ts`, `tests/patch-build.test.ts`, `tests/e2e-proposals.mjs` (toy UCI engine and a stand-in GitHub API; no real Stockfish built here).

**Not built:** accounts (reward keys are bearer secrets with no recovery), any money or material reward, sandboxes other than bubblewrap on Linux (macOS and Windows workers cannot test patches), several workers agreeing on a build's hash before its games count, non-regression tests for simplifications, pull requests opened by the site itself, GitLab/Codeberg upstream checks (GitHub only; other hosts need a reviewer's manual accept), a third stage.

## Milestone 11 (in progress): matches, SPRT, local training pipeline

Built and tested, not yet deployed:
- Server: multi-slot desktop workers and per-experiment threads and hash (started before this milestone's research session); SPRT for match experiments (`src/shared/sprt.ts`); optional `randomPlies` so that every pair of a match starts from its own seeded position (`extendOpening` in `src/shared/openings.ts`), with no database change and an unchanged config hash when absent.
- Local tools, not part of the website: `dist/ucrn-train.mjs` (match, extract, label, build, train, champion, gate, bench, registry) and the student engine `dist/ucrn-mini.mjs`. Design and threat model in `docs/TRAINING.md`; engines in `docs/ENGINES.md`; every measurement in `docs/research/LOG.md`. Tests: `tests/train.test.ts`.

**Not built in M11:** server-side self-play experiments (the kind still returns `409 not_supported`), uploading local training results to the server, GPU training, NNUE with incremental updates in the student engine, multithreaded search in the student engine.

## Milestone 10, first slice: desktop worker (done)

The part of M10 chosen to go first, 0.10.0, no database change. `src/cli/native-engine.ts`, `src/cli/worker.ts` (`--native`, `--hash`, `--approve-build`), server rules for native builds in `src/api/registry.ts` and `src/shared/schemas.ts`. Native engines are operator-registered by hash: a native build is exactly one binary, the worker runs a local file only if hash and size match an approved build, from a private copy, with an empty environment, no arguments and fixed `Threads 1`, `Hash 16`. Tested on Linux x86-64 with a real Stockfish 17.1 (`tests/e2e-native.mjs`) and with a stand-in UCI program (`tests/native.test.ts`).

**Still not built in M10:** self-play, SPRT (built in M11), position clustering, training backends, GPU workers, release signing, accounts, an installable desktop application, native engines with network files (Lc0), macOS and Windows testing. Each needs its own design.

## Milestone 8 (done)

Research library: `src/api/library.ts`, `src/web/library.tsx`, migration 0006. Exit test met: a non-redistributable resource cannot be downloaded (`tests/library.test.ts`, `tests/e2e-library.mjs`): the server answers `403`, the page shows no link, and the database refuses to store one. Differences from the plan: a catalogue of descriptions and links only, with no file hosting, no stored verification field, and withdrawal instead of edits.

## Milestone 7 (done)

Positions, datasets, freezing, checksum, export. Exit test met: re-import adds nothing (`tests/datasets.test.ts`); export checksum is stable and recomputable (same). Differences from the plan: FEN lists only (no PGN or game import), positions only (no games as items, no splits), no `positions` filters API, no `format` field. See `docs/DATABASE_SCHEMA.md`.

## Milestone 6 (done)

Disagreement lab: compare two builds on real positions with every score component traceable. Scorer `ds-1` in `src/shared/disagreement.ts`; jobs in `src/api/coordinator.ts`; page `src/web/lab.tsx`. Differences from the plan: no `disagreement_categories` table and no separate positions table (analyses are stored in `analyses`, migration 0004); at most about 50 positions per experiment (500-job limit).

- M6 note: restricted searches (`searchmoves`) need both engines' first moves, so they are created queued and released when both main searches finish and the moves differ. Weights are starting values chosen by hand.

Milestone 13: Play, stricter patch test, owner guide.
- **Play page.**
  - Against the computer, computer vs computer, and online, in ten modes (`src/shared/variants.ts`, `src/shared/variant-bot.ts`, `src/api/play.ts`, migration 0010, `src/web/play.tsx`).
  - Cinematic intros drawn on canvas (`src/web/play/intro.tsx`).
- **Patch test and floods.**
  - Stricter patch test: α 0.025 per stage, and a per-worker game share.
  - Flood controls: per-owner cap, duplicate refusal and a pause switch.
- **Training.** A two-stage training gate, `import-server`, and `--allow-unscored`.
- **Cosmetics.** Vendored lichess piece sets and luxury and 3D cosmetics.
- **Owner guide.** `docs/OWNER_GUIDE.md`.

Still open:
- Online games poll every 1.5 s; there are no WebSockets or Durable Objects.
- There are no ratings or matchmaking.
- The Variant bot is weak.
- Leela plays standard chess only.

