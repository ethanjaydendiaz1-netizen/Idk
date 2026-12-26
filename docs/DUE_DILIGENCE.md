# UCRN: due-diligence pack for a buyer or partner

This document is for a company that is thinking about buying, licensing or integrating UCRN. It states what the product is, what has been verified and how, what has not been verified, and what a buyer would have to deal with. It makes no claim that has not been measured. It is not legal advice: the licence sections describe the facts a lawyer will need, not a conclusion.

## 1. What UCRN is

UCRN is a chess site and research platform in one codebase:

| Area | What a user gets | Where |
|---|---|---|
| Play | Games against the computer, engine against engine, and rated online games with Glicko-2 ratings, matchmaking and variants | `src/web/play.tsx`, `src/api/play.ts` |
| Game review | Move classes, an opening book, explanations, an eval graph, a choice of engine (Stockfish lite in the browser, or UCRN's own student engine in a Web Worker); any game can be pasted as PGN | `src/web/review.tsx`, `src/shared/review.ts` |
| Fair play | Server-side move times, a score for how likely a person of that rating was to find the moves played (measured on real games), reports and an administrator review queue; point clawback on account closure | `src/api/fairplay.ts`, `src/shared/fairplay.ts` |
| Rewards | Points for playing real games and for contributing compute or engine improvements; cosmetics and perks; optional card payments through Stripe Checkout | `src/api/rewards.ts`, `src/api/pay.ts` |
| Distributed engine testing | Browsers and desktop workers run engine matches and SPRT tests, fishtest-style, with replication and two-stage confirmation | `src/api/coordinator.ts`, `src/engine/`, `src/cli/worker.ts` |
| Engine training | A local CPU pipeline: self-play, labelling, versioned datasets, training, SPRT gating and a model registry, runnable as one resumable `cycle` command. It needs no downloads: the shipped WebAssembly Stockfish can serve as the teacher | `src/train/`, `docs/TRAINING.md` |

The stack is a Cloudflare Worker with D1 (SQLite), a React 19 single-page app, TypeScript throughout, and Node tools for workers and training. See `docs/ARCHITECTURE.md`.

## 2. How it is verified

All numbers below come from runs on one 4-core Linux machine, against a local Cloudflare runtime (wrangler with local D1) and headless Chromium.

- **Unit and server tests (vitest):** 50 files. The server tests start the real built Worker (`dist/worker.js`) against a fresh local D1 and call it over HTTP. `tests/upload.test.ts` does the same with the folder for Cloudflare's drag-and-drop uploader ([CLOUDFLARE_UPLOAD.md](CLOUDFLARE_UPLOAD.md)). Tests that need something absent on the test machine (a real Stripe test key, a Leela network, native engines) are marked skipped and are never counted as passed.
- **Browser tests (Playwright):** 19 scripts (`tests/e2e*.mjs`; two need native engines) drive the built site in Chromium: playing, puzzles, reviewing, rewards and payment flows, contributing, matches, datasets and the library.
- **Type checking:** `npm run typecheck` covers the Worker, the web app and the Node tools.
- **Engine correctness:** the student engine's move generator is checked by perft and against chessops at every position of 600 random games.
- **Statistics:** SPRT and Elo intervals are tested against known values (`tests/sprt*.test.ts`).

To reproduce: `npm ci && npm run build && npm test`, then `npm run test:e2e`.

## 3. What has not been verified

A buyer should treat these as open until checked on their side:

1. **Real Cloudflare.** Everything ran on the local runtime, including the drag-and-drop folder; no upload to the dashboard has been made. CPU time per request, D1 quotas, rate-limit bindings and cross-origin isolation headers on Cloudflare's edge are unmeasured (`docs/TECHNICAL_RISKS.md`, R7, R8).
2. **Real Stripe.** The payment code calls the real Stripe API; there is no fake server in the tests. Without a Stripe test key, the tests check that a checkout failure is reported cleanly and that signed webhooks grant, refuse and refund correctly. A full checkout against Stripe test mode runs only when `STRIPE_TEST_SECRET_KEY` is set, and was skipped here.
3. **Browsers other than Chromium,** and phones. Layout was checked at phone width in Chromium only.
4. **Load.** No load test has been run. The design limits per-request work (batched SQL, capped pages), but capacity is unknown.
5. **Fair play on this site's own players.** The scoring was measured on Lichess games ([FAIR_PLAY.md](FAIR_PLAY.md)). It has not been used on this site's games, and not been tested on proven cases of cheating. Decisions are left to a person for this reason.
6. **Engine strength.** The student engine is deliberately small and weak. Its training gains are measured in games against its own earlier versions (`docs/research/LOG.md`), not against any rated opponent. No Elo figure in this repository is comparable to a human or online rating.

## 4. Licences and intellectual property

### UCRN's own code

- Licensed **AGPL-3.0-or-later** (`LICENSE`). Anyone who runs a modified copy as a network service must offer its users the corresponding source.
- Every commit in the history is recorded under the author name "Claude" (the AI assistant the owner used to write the code). The owner directed and published the work. A buyer's counsel will want the owner's written statement of ownership and any assignment, and will want to check the AI provider's terms on output ownership.
- Only the copyright holder can offer UCRN's own code under other terms (for example a commercial licence). That does not change the licences of the third-party parts below.

### Third-party parts

| Part | Licence | Consequence for a closed-source product |
|---|---|---|
| chessops (rules, move validation, PGN) | GPL-3.0-or-later | Used by the server, the web app and the tools. A proprietary fork would have to replace it. |
| Stockfish 19 lite (browser review and play), `stockfish` npm package | GPL-3.0 | Shipped as separate WebAssembly files under `public/engines/`. Distributing them requires offering their source. |
| Native Stockfish releases (catalogue only) | GPL-3.0-or-later | Not shipped. Listed by SHA-256 in `engines/catalog.json`; an operator downloads them. |
| @lichess-org/zerofish (Leela in the browser) | AGPL-3.0-or-later | Optional; no Leela network is shipped because no licence for the networks was found (R2). |
| 27 board figures from game-icons.net (`assets/figures/`) | CC BY 3.0 | Redrawn at build into the character boards. Commercial use is allowed; the authors' credit must stay visible. It is shown with each board in the shop and on the Help page, and recorded with file hashes in `assets/figures/manifest.json`. |
| React, three.js, zod | MIT | No restriction beyond keeping the notices. |
| pawnocchio 2.0.1 WebAssembly build (`engines/pawnocchio-wasm/`, served from `public/engines/pawnocchio-2.0.1-wasm/`) | Engine GPL-3.0; network CC BY-SA 4.0 | Built here from the official source with a published patch. Distributing it requires the licence texts and the corresponding source to go with it; the site serves both licence files and a SOURCE.txt naming the tag and patch. CC BY-SA requires credit to the pawnocchio project and that changes to the network be shared alike (the network is not changed). |
| pawnocchio 2.0.1 WebAssembly build with threads (`public/engines/pawnocchio-2.0.1-wasm-threads/`) | As above; plus Zig's standard library, MIT, patched by `zig-std-threads.patch` | Same obligations as the single-thread build; the site serves both patches with it. Zig's standard library is compiled into both builds under its MIT licence, as with any Zig program. |
| Engine logos under `assets/brand/` (Stockfish icon by Klein Maetschke; Leela Chess Zero logo; Triumviratus mark; pawnocchio logo) | None stated for Stockfish and Leela; Triumviratus: the repository's GPL-3.0; pawnocchio: CC BY-ND 4.0 (credit required, no adaptations; ours is scaled only) | Copied from each project's website to identify the engine (`assets/brand/README.md`). A logo can be a trademark and its artwork is copyrighted apart from the code. **Get written permission from each project before commercial use**, or delete the files: the site then shows a lettered tile. |
| The UCRN Student's network (`engines/student/model.json`) | AGPL-3.0-or-later, trained for this site | Training data: the Lichess evaluation database (CC0) and positions scored by the shipped Stockfish build. No other engine's network went into it. `engines/student/README.md` has hashes and settings. |
| 19,464 puzzles (`assets/puzzles/`) | CC0 | From the Lichess puzzle database, chosen by a command in this repository. No credit is required; Help gives it. `assets/puzzles/manifest.json` has the source file's hash and every file's. |
| The practice partner's weights (`src/shared/human-model.ts`) | AGPL-3.0-or-later, fitted for this site | From games in the Lichess open database (CC0). The repository holds only the weights and summary figures, no names or games. `docs/HUMAN_MODEL.md` has the method and the commands. |
| Piece sets under `public/pieces/` | GPL-2.0+, GPL-3.0+, AGPL-3.0+, Apache-2.0, MIT, CC BY 4.0, CC BY-SA 4.0, CC0 | Authors and licences per set in `public/pieces/LICENSES.md`. Sets under non-commercial or unclear licences were left out on purpose. |
| Board textures and 3D models | Generated in code (CSS, SVG, three.js) | No outside image assets are needed for the defaults. |

### Names and marks

UCRN does not use any other company's name, logo or trade dress. "Stockfish" and "Leela Chess Zero" are named only to say which engine runs, as their licences allow.

## 5. Security and abuse

`docs/SECURITY_MODEL.md` has the full model. In short:

- **Accounts and sessions:** players have no passwords. A player is whoever holds a reward key, a long random string that stays in their browser; the server keeps only its SHA-256 hash, so a lost key cannot be recovered. Each seat of an online game has its own random token, also stored hashed. The administrator signs in with `ADMIN_SECRET` and gets a signed (HMAC), HttpOnly, SameSite=Strict cookie.
- **Untrusted compute:** results from browsers and workers can be faked. The defences are replication, administrator re-runs, visible verification levels, and a per-worker share limit in each test. Points for results are capped, and those points buy only cosmetics.
- **Untrusted code:** submitted engine patches never run in browsers. They run only on desktop workers that opt in, inside a bubblewrap sandbox with no network (Linux only).
- **Payments:** an item is granted only on a Stripe webhook whose signature and amount check out. A second payment for an item already owned is refunded automatically, and an open checkout is resumed, not duplicated.
- **Fair play:** move times are recorded on the server, so a client cannot hide them. Points earned from games are taken back when an account is closed for fair play.

## 6. Running it

- `docs/OWNER_GUIDE.md`: day-to-day operation, payments set-up, fair-play review, floods of submissions.
- `docs/API_SPECIFICATION.md` and `docs/DATABASE_SCHEMA.md`: every route and table. The schema is versioned by numbered migrations (`migrations/`, currently 17), each applied in order.
- `docs/TRAINING.md`: the training pipeline and the `cycle` command.

## 7. Known risks, in order of weight for a buyer

1. **Copyleft.** The AGPL on UCRN and the GPL on chessops and Stockfish shape any commercial plan. A buyer who wants a closed product must budget for replacing chessops and for keeping the engines as separate, source-offered components.
2. **Never run in production.** No traffic, uptime or cost figures exist.
3. **Fair play finds heavy engine use, not light use.** The scoring was measured on real Lichess games, not on this site's own players, and someone who asks an engine now and then is mostly not found (`docs/FAIR_PLAY.md`). It is a review aid, not an automated ban system.
4. **Single maintainer.** All work came through one owner. There is no team, support process or on-call history.
5. **Engine research is small-scale.** The training pipeline is reproducible and has improved the site's own small engine on a CPU, by about 117 Elo over counting material at equal search. That engine is still far weaker than Stockfish.
