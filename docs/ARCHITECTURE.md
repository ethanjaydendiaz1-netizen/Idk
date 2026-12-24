# UCRN Architecture (Milestone 0)

Status: **Milestones 1 to 9 built, and the desktop-worker slice of 10** (registry, experiments, admin sign-in, health, Stockfish analysis in the browser, job coordination, stored results, command-line worker, opt-in browser contributor, engine matches with statistics). Disagreement scoring (`ds-1`) is built.

## 1. Repository audit (before Milestone 1)

There was no existing repository. The only input is the master specification, so there was no framework, build system, API, database, authentication, deployment setup or design convention to preserve. This is a new project.

## 2. What was measured before designing

Throwaway spikes, run on 2026-12-04 in a 2-core Linux sandbox. They are not product code, and the numbers are not Cloudflare or user-hardware numbers.

| Question | Result |
|---|---|
| Does Stockfish run as WASM? | Yes. npm `stockfish` 19.0.1, `lite-single`: 1.85 MB wasm, no special headers, about 360-410k nodes/s in headless Chromium. The threaded `lite` build (1.70 MB wasm) also ships, for game review; it needs WebAssembly threads, which this site's cross-origin isolation headers allow |
| Is it repeatable? | At `go nodes 500000`, 1 thread, after `ucinewgame`: identical move, score and PV on repeat for 4 positions in Node. Start position also matched in Chromium (e2e4, cp 34, 500341 nodes) |
| Does a second architecture run? | Yes. Lc0 (inside `@lichess-org/zerofish` 0.0.40) with the Maia-1500 network ran 1- and 100-node searches on 3 positions in Chromium |
| Lc0 conditions | Failed without cross-origin isolation. Needed the network file **uncompressed**; the gzipped file crashed with an unhelpful `h.pb is not a function` |
| Lc0 repeatability | **Not** exact. Some scores and PVs differed between runs and between a first and repeated search |
| Server-side move validation, 160-ply game | `chess.js` 1.4.0: about 38 ms CPU. `chessops` 0.15.2: about 4.5 ms cold, 0.7 ms warm |

File hashes (SHA-256) of what was tested:

- `stockfish-19-lite-single.wasm`: `ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de`
- `zerofishEngine.wasm`: `9f240e9175b8f449cc2b3f9e9ccd3bf01f6923d3de81c49f3d75f1bbda1331df`
- `maia-1500.pb.gz` (CSSLab release v1.0): `35ab6f20421d59e1df3b17c5a5016947af4c6761368ef84044a9a9c7619a9a00`
- `maia-1500.pb` (uncompressed): `179b81ab2d19a555f3fc85c72669d21f9712964d507bd500408a52a77f077778`

## 3. Shape of the system

```
 Browser: research UI ───────────────┐
 Browser: contributor page           │  HTTPS, JSON
   ├─ Web Worker: coordinator client ┼──────────► Cloudflare Worker (API) ──► D1
   └─ Web Worker: engine (UCI) ◄─────┘              ├─ static assets (UI, engines)
                                                    └─ Cron: expire leases
```

One Worker, one D1 database, static assets. Chess search never runs on the server.

## 4. Decisions

| # | Decision | Why | Trade-off / revisit when |
|---|---|---|---|
| D1 | TypeScript, React, bundled with esbuild (changed from Vite in M1: one small script embeds the UI in the Worker) | Matches the spec; one deployable | No hot reload |
| D2 | D1 only for state; **no Queues** | Browser workers pull jobs, and a leased job table gives atomic claim, retry and expiry. Queues push to consumers, and the free plan allows 10,000 operations/day | Server-side async work outgrows request limits |
| D3 | **No Durable Objects yet** | D1 writes are serialised, enough for conditional-update leasing | Claim contention or live push is measured to matter |
| D4 | **No R2 yet** | Per-game PGN and analysis rows are small. Exports are generated page by page | Any artifact nears 1 MB, or networks over 25 MiB are needed |
| D5 | **No Workflows** | Experiment progress is derived from job rows | Multi-step orchestration appears (training) |
| D6 | `chessops` for all rules logic | 0.7 ms warm vs 38 ms for a long game; free-plan CPU limit is 10 ms | GPL-3.0 (see D9) |
| D7 | Talk raw UCI to every engine; do not use zerofish's high-level wrapper | The wrapper drops raw output and replaces mate scores with ±10000. The spec requires originals | We own the parser |
| D8 | Engine adapters declare capabilities; absent data is `null`, never invented | Engines expose different information | More UI states |
| D9 | Publish the whole project as AGPL-3.0 | zerofish is AGPL-3.0-or-later; Stockfish.js and chessops are GPL-3.0. One open licence is the simplest way to meet them | Accepted 2026-12-04. If closed source is wanted, revisit before distributing engines |
| D10 | Modular source, one bundled `worker.js`, engines as static files, one README | Keeps the owner's usual one-worker-plus-README packaging as far as possible; WASM binaries cannot sensibly live inside it | Accepted 2026-12-04 |
| D11 | v1: anyone reads; only an administrator writes registry and experiments; anyone may opt in as a worker | Smallest attack surface, no user accounts | Outside researchers need to create experiments |
| D12 | 3D board with three.js 0.187 (MIT) in its own bundle, `/board3d.js`, loaded on demand; owner-added `.glb` sets, hash-pinned | The main bundle stays small; WebGL is optional, and the flat board is the fallback | MIT is compatible with AGPL-3.0 |

## 5. Source layout

```
src/shared/    types, job state machine, UCI parser, score normalisation, disagreement scoring
src/api/       router, auth, validation, coordinator, validators
src/web/       React UI
src/engine/    Web Worker host and engine adapters (from M2)
migrations/    numbered D1 SQL
public/engines/<build-id>/   pinned engine files + licence + source offer (from M2)
tests/         unit, integration (local D1), end-to-end (Playwright)
```

`src/shared` is pure TypeScript with no browser or Cloudflare APIs, so it is testable in isolation and reusable by a future desktop worker.

## 6. Engine host (built)

`src/engine/uci-engine.ts` drives UCI over a small `Transport` (a Web Worker in the browser, a fake in tests): handshake and option discovery, reset before every search, limits, stop, wall-clock timeout, termination of an engine that ignores stop, and crash reporting. `src/engine/load.ts` downloads a shipped package, checks size and SHA-256, and runs those exact bytes from blob URLs.

Build capabilities (`multipv`, `searchmoves`, `wdl`, `limits`, `repeatable`) come from `src/engine/selftest.ts`, run by an administrator at approval, never from the architecture category. A second engine family adds its own loader and reuses the host.

Second family (M9, built): `zerofish`. The checked loader bytes plus a small driver run as a module worker; only the Lc0 half is used, speaking raw UCI. Fixed options (1 thread, minibatch 1, no prefetch) are part of the package. The network is a pinned file the operator supplies; without it the package is unavailable. Measured in headless Chromium: `stop`, `searchmoves`, MultiPV and WDL work under the existing CSP; a position with no legal moves answers `bestmove a1a1`, read as no move; results are not exactly repeatable.

Shipped packages and their pinned hashes are listed in `src/shared/release.ts`; the build fails if a file differs.

Parser rules learned from the spikes:

- The last `info` line before `bestmove` can be `lowerbound`/`upperbound`. Store the bound flag; prefer the deepest **exact** line and say which was used.
- zerofish sets `UCI_Chess960`, so castling arrives as `e1h1`. Normalise before comparing moves.
- Reset engine state before every job.
- Always set a wall-clock timeout in addition to the UCI limit; terminate and recreate a hung Web Worker.

## 7. Job lifecycle

`src/engine/contributor.ts` is the worker side of the protocol and has no Node or DOM dependencies. `src/cli` hosts it with Stockfish as a child process; `src/web/contribution.ts` hosts it in a page, adding pause, rest between jobs and a per-tab identity.

```
created → queued → available → leased → running → submitted → validating
validating → accepted → completed
validating → rejected → available (attempts left) | failed
leased | running → available (lease expired, attempts left) | failed
any non-final → cancelled
```

`queued` means the experiment has not started the job; `available` means claimable. Expiry is a property of a **lease**, not a final job state. The database rejects illegal transitions with a trigger.

Claiming is one conditional `UPDATE` plus a lease `INSERT` in a D1 batch (a transaction). Expired leases are reclaimed lazily at claim time and by a once-a-minute Cron.

## 8. Evaluation normalisation

Stored for every line: raw UCI text, score type (`cp`, `mate`, `wdl`), raw value, side to move, bound flag, and a White-perspective copy (a sign change only).

- Centipawns from different engines are **not** compared with each other.
- Mate scores are never converted to centipawns.
- WDL, where an engine reports it, may be shown side by side, labelled "approximate: each model is calibrated differently".

## 9. Disagreement model (version 1, built in M6, a research-interest ranking only)

Built in `src/shared/disagreement.ts`. Differences from this design: weights are fixed in code (not configurable); the instability component uses two smaller node budgets (a sixteenth and a quarter); regret is blocked only between win/draw/loss and centipawn scores; no `disagreement_categories` and no stored disagreement rows; at most about 50 positions per comparison. The regret scale converts each engine's own score to expected score (WDL when given, otherwise a logistic of centipawns, mate as 0 or 1).

The main signal stays **inside one engine's scale**: after engines A and B choose different moves, A also evaluates B's move (`searchmoves`) under the same limit. A's *regret* for B's move is the difference on A's own scale, and the reverse for B.

| Component (0..1) | Definition |
|---|---|
| move | 1 if normalised best moves differ |
| regret | each engine's regret through that engine's own versioned logistic scale, averaged; missing if unsupported |
| pv | 1 / (1 + number of leading plies shared) |
| instability | share of node budgets where an engine's best move differs from its largest-budget choice |

`score = 100 × Σ(weight × component) / Σ(weights of components present)`. Default weights 0.35, 0.35, 0.10, 0.20 are arbitrary starting values, configurable, stored with `scorer_version`, and shown in the UI with each component. Missing components are listed, not treated as zero. `searchmoves` must be tested per build before it is used.

**Honesty rule for Maia:** Maia is trained to predict human moves. A Stockfish/Maia difference is "search choice versus likely human choice", not evidence that either engine is wrong about the position. The UI must say so. A strength-oriented Lc0 network needs a licence check first.

## 10. Positions and duplicates (built in M7)

Built in `src/shared/positions.ts` and `src/api/datasets.ts`. Position key = piece placement, side to move, castling rights, and en-passant square only when the capture is legal. The halfmove clock and move history are stored separately; experiments that depend on repetition or the 50-move rule key on those too. In M7 the counters are kept only as the first-seen FEN of a position; no experiment yet depends on them. A dataset is an ordered list of positions with a licence, a `redistributable` flag and, once frozen, a checksum of its export; freezing is permanent and enforced by database triggers. Export refuses datasets that are not frozen or not redistributable, and the public page shows no positions for the latter. Positions arrive as FEN lists only; there is no game-file import.

## 11. Match statistics (built)

Source: `src/shared/stats.ts`. Games with the same white engine and identical moves count once. The unit is a pair (one opening, both colours); identical pairs count once. A 95% interval (mean ± 1.96 s/√n) needs 10 different pairs with some spread; Elo needs 20 and a score strictly between 0 and 1. No SPRT. Game rules and the server's replay are in `src/shared/game.ts`; openings in `src/shared/openings.ts`.

## 12. Capacity on the free plan (estimates, to be measured)

Limits (from Cloudflare docs): 100,000 requests/day, 10 ms CPU per request, 50 D1 queries per invocation, 100,000 rows written/day, 5 million rows read/day, 500 MB per database, 25 MiB per static file.

- An analysis job is estimated at 15-25 rows written including indexes, so **about 4,000-6,000 jobs/day**.
- A heartbeat every 30 s is 2,880 requests/worker/day. Short jobs send none; only jobs over 30 s do.
- Idle workers back off (5 s up to 5 min).
- Job creation is batched to stay under 50 queries per request.

## 13. Interface

Sections as in the spec. A section appears in navigation only when it does something; later sections are listed in `docs/DEVELOPMENT_ROADMAP.md` as planned, not as placeholder pages. Dark, dense, one accent colour; every number links to its source query or is labelled sample data; each view has loading, empty, error, offline and partial states.

## 14. Observability

Structured JSON logs with request id and event name (`job.created`, `lease.expired`, `result.rejected`, `result.duplicate`, ...), `audit_events` for administrative actions, `GET /api/health`. Separate `dev`, `test` and `production` Wrangler environments with separate databases.
