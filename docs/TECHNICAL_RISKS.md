# UCRN Technical Risks

| # | Risk | Evidence | Likelihood / impact | Response |
|---|---|---|---|---|
| R1 | **Licensing.** Distributing GPL/AGPL engines obliges us to provide corresponding source | Package metadata: stockfish GPL-3.0, chessops GPL-3.0-or-later, zerofish AGPL-3.0-or-later | Certain / high | AGPL project (D9), ship licence and source links with each build. Not legal advice |
| R2 | **Maia weights licence unclear** | The Maia repository states GPL-3.0 for the software; its page states no separate licence for weights | Medium / high | M9: not shipped; the operator may add the file at their own decision. An issue asking the authors (CSSLab/maia-chess #80) showed no reply when read in 2026 |
| R3 | zerofish is a lightly documented 0.0.x package for Lichess's own use, one npm release | Gzipped network crashed with a misleading error; README says CPU only, small networks | High / medium | Pin hash; raw UCI only; plan to build from source for provenance |
| R4 | Lc0 needs cross-origin isolation | Aborted without it in the spike | Certain / medium | Headers from M1; contributors without isolation get Stockfish jobs only |
| R5 | Lc0 results are not exactly repeatable | Spike | Certain / medium | `repeatable: no`; no exact-match verification for it |
| R6 | Maia is a human-move model, not a strength engine | Maia's own instructions say `go nodes 1` | Certain / high for interpretation | Label comparisons; consider a strength network after a licence check |
| R7 | Free-plan 10 ms CPU | `chess.js` replay about 38 ms; `chessops` 0.7 ms warm, 4.5 ms cold on sandbox hardware | Medium / high | M3 measured validation in Node: about 2 ms warm, 16 ms first run; results pages cut to 20. Still measure on real Workers; fallback: validate games in chunks, or paid plan |
| R8 | Free-plan D1 write quota | 100,000 rows/day | Medium / medium | Estimate 4,000-6,000 jobs/day; measure rows written in M3 |
| R9 | Fake results from modified clients | Inherent | High / high | Replication, admin reproduction, visible verification level |
| R10 | Browser throttling, tab sleep, mobile limits | Browser behaviour | High / medium | Short jobs, leases, reassignment; no promise of background work |
| R11 | Lite Stockfish is much weaker than full; full is about 99 MB, over the 25 MiB static file limit | Package contents; Stockfish.js README | Certain / medium | Ship lite, label it "Stockfish 19 Lite"; full later via split files or R2 |
| R12 | Cross-device repeatability | Matched only between Node and Chromium on one machine | Unknown / medium | Test on a second CPU type before relying on exact replication |
| R13 | Deterministic engines replay identical games | Follows from repeatability | High / medium | Varied openings, duplicate detection |
| R14 | Meaningless disagreement scores | Weights and scales are arbitrary | High / high | Show components and version; call it research interest. **M6: built this way; the weights have not been validated against any outside judgement** |

## Added in Milestone 5

- Checking a game on the server, warm Node on the build machine, median: 80 half-moves 0.9 ms, 200 1.8 ms, 400 3.8 ms (`tests/cpu-game.mjs`). Not measured cold or on Cloudflare; the free plan allows 10 ms.
- The games endpoint computes statistics and returns up to 500 games in one request; its CPU time is unmeasured.
- One worker decides a whole game (see the security model).

## Added in Milestone 9

- Leela on CPU managed roughly 40 to 200 nodes a second on the build machine; limits are capped.
- zerofish's published package has no verified matching source tag; only its repository is linked. Building it from source would settle provenance.
- No licence statement was found for official Lc0 networks or the dkappe networks either, so no network is shipped.

## Not yet verified
Anything on real Cloudflare infrastructure; Safari, Firefox and mobile (including Lc0 there); cross-origin isolation on real Cloudflare; the Workers rate-limiting binding; whether R2 or Turnstile need billing details on the owner's account.

## Sources
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [Queues on the free plan](https://developers.cloudflare.com/changelog/post/2026-02-04-queues-free-plan/)
- [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- [Static asset headers](https://developers.cloudflare.com/workers/static-assets/headers/)
- [Maia Chess](https://github.com/CSSLab/maia-chess)
- [Stockfish.js](https://github.com/nmrugg/stockfish.js)
- [zerofish](https://npm.im/@lichess-org/zerofish)

## Notes from Milestone 6

- Comparison jobs depend on each other (restricted searches wait for both main searches). The release and clean-up run as SQL in the same batch as state changes; a worker that crashes between steps is covered by lease expiry, but this was tested locally only.
- 500 jobs per experiment limit means about 50 positions per comparison.
- Leela is not exactly repeatable, so comparing a Leela result with a rerun can differ.

## Notes from Milestone 7

- Dataset licences are free text typed by the administrator. A wrong answer exposes a restricted set; the safeguard is that the question must be answered, not that it is checked.
- Export pages are built from live rows. Because a frozen dataset cannot change, pages agree with the checksum; the page reads at most 2,000 rows, so CPU on Cloudflare is expected to be small but is unmeasured.
- An import of 500 positions runs about 1,000 statements in one batch; this was tested on local D1 only.

## Notes from Milestone 8

- A link is only a pointer. Its owner can change the file; the recorded hash lets a person notice, but UCRN does not check it.
- Withdrawing hides a link but the text stays in the database and backups.
- Search is a substring match over at most the first 51 matching rows per page; it is not ranked.

## Notes from Milestone 10 (desktop worker)

- A native engine is arbitrary code the contributor chooses to run. The hash pin ties it to what the administrator approved but offers no confinement. An administrator who approves the hash of a malicious or trojaned binary harms every contributor who runs it.
- Only Linux x86-64 was tested, with one real engine. Engines needing libraries found through the environment, extra files, or arguments do not run.
- A 78 MB engine is read fully into memory and copied to a temporary folder at every start; fine for one engine, wasteful for many.
- Training backends and GPU workers are not designed. They would add long jobs, large artefacts and verification of training results, which this system has no way to check; that needs a separate threat model before any code.
