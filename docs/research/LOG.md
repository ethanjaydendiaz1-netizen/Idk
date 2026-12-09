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
