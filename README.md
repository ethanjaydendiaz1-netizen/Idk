# UCRN: Universal Chess Research Network

Release 0.10.0 (Milestone 10, desktop worker) with milestone 11 work in progress: multi-slot desktop workers, per-experiment threads and hash, SPRT for matches, random opening moves per pair, and a local CPU training pipeline (`docs/TRAINING.md`). Licence: AGPL-3.0-or-later (see LICENSE).

**Works:** engine registry (versions, builds, file hashes), experiment plans with legal-position checks and a configuration hash, administrator sign-in, health check, position analysis with Stockfish 19 Lite in the visitor's browser, and position-analysis experiments computed by visitors who opt in from their browser or by a command-line worker (jobs, leases, retries, validation, stored results). Engine matches from paired openings, with every move checked on the server, win/draw/loss by colour and opening, a pair-based interval and Elo when there are enough games, and PGN download. A disagreement lab: two engines analyse the same positions and a ranked list shows where they differ, with every score component shown.
Datasets: lists of positions stored once each, with a licence, freezing with a checksum, and paged export; the lab's top positions can be saved as one.
A research library: a catalogue of engines, networks, datasets, papers and tools with licences, hashes and links, which refuses to serve anything marked as not redistributable.
A desktop worker: the command-line worker can run native engine programs (for example Stockfish) that you have on your own computer, but only a file whose exact hash the administrator registered and approved.
**Milestone 11 (local tools, `dist/ucrn-train.mjs`):** seeded, colour-paired self-play between pinned engines; position extraction; teacher labelling at two budgets; versioned datasets split by opening with no leakage between train, validation and test; CPU training of a student engine's evaluation (`dist/ucrn-mini.mjs`); a model registry where a candidate replaces the champion only by winning an SPRT in real games; a search benchmark. See `docs/TRAINING.md`, `docs/ENGINES.md` and `docs/research/LOG.md` for measured results.
**Milestone 12:** two-stage tests (automatic confirmation of SPRT wins at a larger budget), breakthroughs with credit to proposers and named contributors, four more pinned native engines (Viridithas 20, PlentyChess 8, Halogen 16, Koivisto 9; not yet run here).
**Not built:** self-play experiments on the server (the `selfplay` kind still refuses to start; self-play runs locally), position clustering, importing positions from game files into server datasets, hosting of files, GPU training and GPU workers, native engines that need extra files (Lc0 and its network). See `docs/DEVELOPMENT_ROADMAP.md`.

## Deploy

**By drag and drop, with nothing to install:** `npm run build:upload` makes `dist/ucrn-upload/`, a folder of 16 files for the uploader in Cloudflare's dashboard. The steps are in [docs/CLOUDFLARE_UPLOAD.md](docs/CLOUDFLARE_UPLOAD.md). Do not put this repository in that uploader: it refuses anything with a Wrangler configuration.

**From the command line, with Wrangler:** the Worker is one file (`dist/worker.js`), and the files in `public/` are uploaded beside it.

```sh
npm ci
npx wrangler d1 create ucrn          # put the printed id into wrangler.jsonc
npx wrangler d1 migrations apply ucrn --remote
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put SESSION_KEY
npm run build && npx wrangler deploy
```

| Name | Kind | Required | Value |
|---|---|---|---|
| `DB` | D1 binding | yes | the `ucrn` database (set in `wrangler.jsonc`) |
| `ADMIN_SECRET` | secret | for sign-in | 24 or more random characters |
| `SESSION_KEY` | secret | for sign-in | a different 24 or more random characters |
| `RELEASE` | variable | no | `0.10.0` |
| `ENVIRONMENT` | variable | no | `production` |
| `SOURCE_URL` | variable | **before you go public** | an `https` link to the source of the version you run. The AGPL requires offering it to visitors; Help shows the link |
| `CONTACT` | variable | no | an email address or `https` link shown on Help |

A Cron trigger (every minute, set in `wrangler.jsonc`) returns abandoned jobs to the queue. `LEASE_SECONDS` and `REGISTER_PER_MINUTE` exist for tests and are ignored unless `ENVIRONMENT` is `development`; never set that in production.

Without both secrets the site is read only. Generate one with `openssl rand -base64 32`.

## Upgrade

**From 0.9.0:** no database change (schema stays 6). `npm ci && npm run build && npx wrangler deploy`. Update command-line workers to use `--native`.

**From 0.8.0:** the database changes (schema 6: tables `research_resources` and `resource_versions`). **Apply migration 0006 before deploying.** `npx wrangler d1 migrations apply ucrn --remote`, or by hand `npx wrangler d1 execute ucrn --remote --file migrations/0006_library.sql`. Then `npm ci && npm run build && npx wrangler deploy`. `/api/health` should report `schemaVersion: 6`. From 0.7.0 or earlier apply 0005 and earlier files first, in order.

**From 0.7.0:** the database changes (schema 5: tables `positions`, `datasets`, `dataset_items`). **Apply migration 0005 before deploying.** `npx wrangler d1 migrations apply ucrn --remote`, or if you pasted SQL by hand, `npx wrangler d1 execute ucrn --remote --file migrations/0005_datasets.sql`. Then `npm ci && npm run build && npx wrangler deploy`. `/api/health` should report `schemaVersion: 5`. From 0.6.0 or earlier apply 0004 first.

**From 0.6.0 or 0.5.0:** the database changes (schema 4: one new table, `analyses`). **Apply migration 0004 before deploying.** `npx wrangler d1 migrations apply ucrn --remote`, or if you pasted SQL by hand: `npx wrangler d1 execute ucrn --remote --file migrations/0004_disagreement.sql` (from 0.5.0 or 0.6.0 you have 0003 already). Then `npm ci && npm run build && npx wrangler deploy`. `/api/health` should report `schemaVersion: 4`. Reload contributor tabs and update command-line workers; older ones never receive the restricted searches a comparison needs.

**From 0.4.0 or earlier:** the database changes (schema 3 and then 4). **Apply the migrations before deploying**, or the new code will fail on missing tables.

```sh
npm ci
# keep your own database_id in wrangler.jsonc
npx wrangler d1 export ucrn --remote --output ucrn-backup.sql
npx wrangler d1 migrations apply ucrn --remote
npm run build && npx wrangler deploy
```

If you first created the tables by pasting SQL into the D1 console, `migrations apply` would try to create them again. Run only the files you have not run, in order: `npx wrangler d1 execute ucrn --remote --file migrations/0002_coordination.sql` (from 0.1.0 or 0.2.0 only), then `npx wrangler d1 execute ucrn --remote --file migrations/0003_matches.sql`. Check `/api/health` afterwards: it should report `schemaVersion: 4` (also run `migrations/0004_disagreement.sql` and `migrations/0005_datasets.sql`).

Reload open contributor tabs and update command-line workers: older ones keep doing analysis but are never given games.

## Turn on analysis (once)

1. Sign in under Settings.
2. Under Engines, choose **Add shipped Stockfish 19 (Lite, single thread)**.
3. On its build, choose **Test and approve**. Your browser runs the engine and records what it can do.
4. Optional, for faster game reviews: also add **Stockfish 19 (Lite, multi-threaded)** and approve it. It is the same engine, but it can search with several threads. It runs only on a cross-origin isolated page, and this site always sends the headers that make its pages isolated.
5. Open Analyse.

## Add Leela Chess Zero (optional)

The release contains the Leela engine code but **no network file**, so Leela is left out of the build until you add one.

**Read this first.** I found no statement that clearly licenses the Maia network weights for redistribution. The Maia repository is GPL-3.0 and describes that licence as covering the software. Adding the file makes your site serve it to visitors. Whether to do that is your decision; asking the authors first is the careful route. This is not legal advice.

```sh
mkdir -p networks
curl -L -o networks/maia-1500.pb.gz https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1500.pb.gz
gunzip networks/maia-1500.pb.gz
npm run build && npx wrangler deploy
```

The build checks the file against a pinned hash. Then, under Engines, choose **Add shipped Leela Chess Zero** and **Test and approve** (about a minute). `networks/` is ignored by git; keep it out of anything you publish if you do not want to redistribute the file.

- Maia 1500 predicts what players rated about 1500 would play. It is not a strength engine. A match of Stockfish against it says nothing general about Leela.
- It runs in browsers on a cross-origin isolated page. **The command-line worker cannot run it**, so Leela jobs wait for browser contributors.
- It is slow on CPU, so limits are capped at 10,000 nodes, depth 6 or 60 seconds. Node limits are approximate.
- It does not repeat results exactly, so independent runs are not compared.

## Use native engines (desktop worker)

The browser engines are slow. The command-line worker can also run a native engine program, such as an official Stockfish release, that is on the computer it runs on. The server never sends code: it only names a hash, and the worker runs a file only if its SHA-256 and size are exactly those of a build the administrator registered and approved.

1. **Administrator:** get the engine from its official source on a computer you control, and run `node dist/reference-worker.mjs --hash /path/to/engine`. It prints the size and SHA-256.
2. In **Engines**, add a version with environment **Native** and one file, role **binary**, with those two values (licence files may be added; nothing else, and not more than 300 MB). A native build is one self-contained program, so engines that need a separate network file (Lc0) cannot be registered yet.
3. On a computer that has the engine, approve it: `UCRN_ADMIN_SECRET=... node dist/reference-worker.mjs --server https://your-site.example --native /path/to/engine --approve-build BUILD_ID`. The worker checks the file against the hash, runs the same self-test as for browser builds against the real program, signs in as administrator and records the result.
4. **Contributors:** get the same engine from its official source and run `node dist/reference-worker.mjs --server https://your-site.example --native /path/to/engine --drain`. A file that is not an approved build is refused, and the worker says which hash it had.

The worker reads the file once, checks it, and runs a private copy of those exact bytes. It starts the engine with no arguments, an empty environment and its own temporary folder, then sets `Threads 1` and `Hash 16` (when the engine has them), so results from different computers mean the same thing. **This does not confine the engine**: a program you run can do what you can do. The protection is that it can only be a file whose hash the administrator chose, so get engines from their official sources and register only hashes you trust. Only Linux is tested.

## Run an experiment

1. Create a **Position analysis** experiment with an approved build, then choose **Start experiment**.
2. Visitors open **Contribute** and press **Start contributing**. Or, on any computer with Node 22 and a copy of this release (`dist/` and `public/`), run:

```sh
node dist/reference-worker.mjs --server https://your-site.example --drain
```

3. The experiment page updates by itself. N independent runs need N different workers (browser tabs or command-line runs): one worker never computes the same job twice.

In the browser nothing computes until Start is pressed, and the choice is not remembered. Pause returns the current job; Stop also ends the engine. It pauses when the tab is hidden unless the visitor chooses otherwise. Controls stay on screen on every page while contributing.

Without `--drain` it waits for more work. `--max-jobs N` limits it and `Ctrl+C` returns the current job. It uses one engine thread, needs no secret, and only runs engine files whose hashes are built into it. Anyone can run it against a public site.

## Run a match

1. Create an **Engine match** experiment. Choose a build and a per-move limit for engine A and engine B (the same build twice with different limits is allowed), and an even number of games.
2. Leave the openings empty to use the 28 built-in ones, or give one FEN per line. The seed fixes their order. Each opening is played twice with colours swapped.
3. Start it. Workers take one game each and play both sides. The experiment page shows the score, the games and a PGN download.

Fixed-node, single-thread games usually repeat move for move, so playing more games than twice the number of openings adds repeats, which are counted once. To avoid that, set **Random moves after each opening** (1 to 8): each pair then starts from its own position (fixed by the seed, both colours from the same position), so every pair adds information. A 95% interval needs 10 different pairs and an Elo figure needs 20.

**Sequential test (SPRT).** Tick it to let the match stop as soon as the evidence settles "A is better by at least H1 Elo" or "A is not better than H0 Elo", with error rates alpha and beta. The test is the generalised SPRT on pairs (pentanomial), as used by fishtest; its error rates were checked by simulation and its likelihood ratio against an independent normal approximation (`tests/sprt.test.ts`). Without random opening moves a fixed-node match has at most as many distinct pairs as openings (28 built in), which is usually too few for a decision.

**Two-stage tests and breakthroughs (milestone 12).** With the sequential test on, choose **If A wins, confirm at a larger budget** (×2, ×4 or ×8) and optionally who proposed the change. When the test accepts H1, the server creates and starts a confirmation match by itself: same builds and test, every limit multiplied, a new seed (new openings when random moves are on). If the confirmation also accepts H1, the result is recorded as a **breakthrough** and listed on the Contribute page with the proposer and every contributor whose accepted games went into either match. A breakthrough is marked *major* when the confirmation's 95% interval lies wholly above +30 Elo; that is a label, the decision comes from the two tests. This mirrors fishtest's short-then-long time control stages; fishtest itself tests Stockfish patches with much tighter bounds (around 0 to 2 Elo), which need tens of thousands of games. Credit is recognition only: a contributor may give a public, unverified name when starting (`--credit-name` for the desktop worker); there is no money or prize. Submitted engine code runs only on desktop workers that opt in with `--community-patches`, inside a sandbox (see below).

**Improve an engine: fork, test, send upstream (milestone 12c).** The Contribute page shows each engine's *main line*: for Stockfish, a commit of `official-stockfish/Stockfish` master that an administrator sets (with its bench), with links to fork it and to download that exact commit as a zip. This site does not host a fork of its own: each contributor forks the official repository. They change only files under `src` (`.cpp`/`.h`), build, put `Bench: N` in the commit message, push and submit the commit with its bench. The first change from a fork owner waits for a **reviewer** (an administrator hands out reviewer tokens in Settings); once a reviewer trusts that owner, later changes are tested at once. The test is automatic and strict by default (`PATCH_POLICY`, JSON): time per move 250 ms, SPRT [0, 5] Elo, α = 0.025 and β = 0.05 per stage, up to 2,000 games, then a confirmation 4× longer; both must pass. No single worker may play more than 34% of a stage's games. Each fork owner may have at most 3 changes waiting or under test, the same commit cannot be submitted twice, and the owner can pause all submissions. **If you run this site, read [docs/OWNER_GUIDE.md](docs/OWNER_GUIDE.md)**: what to do after a change passes, and what to do in a flood. It is played only by **desktop workers started with `--community-patches`**, which fetch both commits, refuse any diff touching anything but ordinary `src/*.cpp|h` files, fetch named networks only from the official Stockfish addresses checked against their hash names, build with `make build` and check `bench` — all inside a bubblewrap sandbox with no network, no home folder and read-only system folders (Linux only). Browsers never run submitted code. A change that passes gets a button to open a pull request upstream; once the author links it, the server checks it (a GitHub token in `GITHUB_TOKEN` raises the rate limit) and when it is merged the proposal is marked accepted, the author is rewarded and the main line moves to the merge commit. Passing here is not fishtest and does not get anything into Stockfish: only the Stockfish maintainers decide that.

**Rewards and shop (milestone 12c).** Points belong to an anonymous **reward key** kept in the browser (Rewards page; `--reward-key` for the desktop worker); the server stores only its hash. 1 point per accepted result (at most 300 a day), **2,500 when a change passes both stages, 15,000 when it is merged upstream** (improving an engine is the hardest thing to do here). Points buy looks for this site only — boards, piece sets, board mods (coordinates, rounded corners, shadows) and a supporter badge — and have no money value. Results can be faked by a hostile worker (see the security model), which is why result points are capped and buy nothing but cosmetics. **Earning without engine work:** 20 points for each finished rated game of at least 20 plies in which both players took at least 20 seconds in all (both players, up to 5 a day, once a day per opponent, players on different networks) and one-off milestones for games played and results contributed; both count toward rank. **Paying (optional, off by default):** if the owner sets up Stripe (see the owner guide), most perks and the supporter badges can also be bought with money; money buys items, never points, premoves and earned items are never sold, and an item is given only on Stripe's signed confirmation. Free for everyone: all play, standard game review (2 threads, 64 MB), the eval bar where allowed, Analyse and contributing; Deep review, the mistake trainer, the coach and the other features are perks.

## Compare two engines (disagreement lab)

1. Create a **Position analysis** experiment, tick **Compare two engines position by position**, and choose engine A and engine B (they must differ; a build with different limits counts). Give up to about 50 positions, one FEN per line.
2. Start it. For each position and engine the workers run the main search, two smaller searches (a sixteenth and a quarter of the node budget), and, when the engines chose different moves, a search of each engine restricted to its own move and to the other's.
3. The experiment page ranks positions by a score from 0 to 100 and shows how each part of it was worked out. The score is `ds-1`: different move (0.35), regret (0.35), how early the lines diverge (0.10) and how unstable the choice is under smaller budgets (0.20). Parts that cannot be computed are left out of the weighting, not counted as zero.

The score ranks positions by research interest. It is not a measure of which engine is right. Weights are starting values chosen by hand.

## Datasets

1. Sign in, open **Datasets** and create one. You must give a source, a licence or terms, and say whether the positions may be given to anyone who asks. There are no defaults for those two answers.
2. Paste positions, one FEN per line. Each must be a legal position or the whole paste is refused and the bad line is named. A position is identified by piece placement, side to move, castling rights and an en-passant square only when the capture is legal, so the same position with different move numbers is one position. Pasting a position again, or a whole list again, adds nothing. Up to 500 per paste and 2,000 per dataset.
3. **Freeze** it. A frozen dataset can never change (the database refuses it) and carries a SHA-256 checksum of exactly what an export contains.
4. Anyone can download a frozen dataset that may be redistributed. The page checks the file against the checksum before saving it. A dataset marked as not redistributable shows only its description and size, and the server refuses to export it.
5. On a finished disagreement-lab experiment, **Keep these positions** saves everything at or above a score, in ranked order, with each score as a note.

Export is newline-delimited JSON (`seq`, `fen`, `key`, `note`), 500 lines a page: `GET /api/datasets/:id/export?offset=N`, with `x-next-offset`, `x-dataset-checksum` and `x-dataset-count` headers.

## Library

1. Sign in, open **Library**, add a resource (kind, name, creator, tags), then add a **version** to it: licence, source (in words), format, optionally size, SHA-256 and what it works with.
2. You must say whether the version may be given to anyone who asks. If yes you may add an https link; UCRN sends people there and never hosts the file. If no, UCRN keeps no link at all: the database refuses one. The **source** text is then the only pointer, and the page tells visitors to get it from there under its licence. The download address answers `403` for such a version.
3. A version can point at a UCRN dataset instead of a link. It takes that dataset's redistribution answer, and the download sends people to the dataset's export.
4. If a version should not have been offered, **Withdraw** it. The link disappears and the download answers `410`. The record stays. Records cannot otherwise be edited or deleted: record a new version.
5. When a version's SHA-256 equals a file registered for an engine build on this site, the page says so. That is all the checking UCRN does; it never fetches the file at the link.

## Train and benchmark (local tools)

The whole loop in one resumable command, after `npm run build` (no downloads needed):

```sh
node dist/ucrn-train.mjs cycle --dir runs/c1 --cycles 3
```

Each cycle plays the champion against itself, labels the positions with the champion's own deeper search (or `--teacher shipped:stockfish-19-lite-single`, the WebAssembly Stockfish this release ships), builds a dataset from the last three cycles, trains a candidate and promotes it only if it wins a two-stage SPRT match in real games. Run the same command again to resume. On 4 cores two cycles took about 20 minutes, and both were promoted: the second cycle's model beat the first by +43 Elo [+11, +74] over 300 games (`docs/research/LOG.md`). The separate steps, on a computer you control, after `npm run build` and `node scripts/fetch-engines.mjs`:

```sh
T=dist/ucrn-train.mjs
node $T match --a catalog:stockfish-17.1-avx2 --b catalog:stockfish-19 --limit nodes:1500 --pairs 500 --seed 1 --random-plies 8 --adjudicate --out runs/games.jsonl
node $T extract --games runs/games.jsonl --out runs/positions.jsonl
node $T label --positions runs/positions.jsonl --teacher catalog:stockfish-17.1-avx2 --deep nodes:10000 --shallow nodes:1250 --out runs/labelled.jsonl
node $T build --labelled runs/labelled.jsonl --out runs/ds1 --seed 1
node $T champion --registry runs/reg --material
node $T train --data runs/ds1 --registry runs/reg --model linear
node $T gate --registry runs/reg --candidate m-xxxxxxxxxxxx
node $T bench --engines catalog:stockfish-19,mini --limit nodes:200000
```

`match` with `--sprt 0,10` stops on a decision. Every output records its seed, engine hashes and limits; runs resume after an interruption. Details, design choices and the threat model: `docs/TRAINING.md`. Engines that can be used and why: `docs/ENGINES.md`. Measured results: `docs/research/LOG.md`.

## Play

The **Play** page has three tabs:

- **Against the computer:** play one of the computer opponents.
- **Computer vs computer:** watch two engines play one game, move by move.
- **Online:** play another person. There are no accounts: the browser that creates or joins a game keeps a secret seat key.

There are ten modes: standard chess, Chess960, King of the Hill, Three-check, Atomic, Antichess, Horde, Racing Kings, Crazyhouse and Fog of war. The rules are in `src/shared/variants.ts`. The browser and the server share the same rules, and the server checks every online move. Fog of war is implemented in this project: there is no check, you capture the king to win, and the server sends each player only the squares their side can see.

The opponents:

- **The practice partner** plays like a person of the rating you choose, from 600 to 2400, mistakes included. It appears once Stockfish 19 (Lite, single thread) is approved, and plays standard chess only. [docs/HUMAN_MODEL.md](docs/HUMAN_MODEL.md) says how it was measured. Its rating is not a playing strength.
- **The Variant bot** plays every mode. It is a small alpha-beta search at depth 1 to 4, so it is weak to medium strength. In fog, it searches only what its own side can see.
- **The UCRN Student** plays standard chess only.
- **Stockfish** appears after a Stockfish browser build is approved. It plays standard chess and Chess960.
- **Leela** appears when its network is installed. It plays standard chess only.
- **pawnocchio** appears after its browser build is approved. There are two builds: one with WebAssembly threads (it searches with the visitor's cores but one, at most four, and can be stopped mid-search; approve this one) and a single-thread one, listed as "(one thread)". Both play standard chess and Chess960, and visitors download about 41 MB the first time. Both are made from the official source: `node scripts/build-pawnocchio-wasm.mjs` writes `engines/pawnocchio-wasm/out/`, which must be present when you run `npm run build` (see `engines/pawnocchio-wasm/README.md`).
- **Your engines:** a visitor can add their own engine under "Your engines" on the Play page. It must be a UCI engine built as WebAssembly for WASI (wasm32-wasi, with or without wasi-threads; `.wasm` or `.wasm.gz`, at most 300 MB). It is checked (format, UCI handshake, a legal move), saved in that browser only and never uploaded, so nobody else can see or play it. It then appears with the other opponents, also in computer vs computer. An engine built with threads searches with up to four of them (one Web Worker each, on shared memory) and can be stopped mid-search; one without threads cannot. Its levels are times per move (0.2 to 10 seconds).

Every move an engine returns is checked. An illegal move or an engine failure loses the game.

Games you play against the computer are kept in your own browser (never on the server): up to six unfinished ones, which wait under "Carry on" on the Play page and on the front page, and the last 60 finished ones, listed on the Review page. Games between two engines are not kept.

### Puzzles

The **Puzzles** page has 19,464 puzzles from the Lichess database (public domain, CC0): rated ones near the visitor's level, one a day for everyone, practice on 33 themes, and two kinds of run. The puzzles are files of the site and progress stays in the visitor's browser, so the page costs the server nothing but static files. [docs/PUZZLES.md](docs/PUZZLES.md) has the rules, how they were chosen, and the command that makes a new set.

The shop sells:

- 14 drawn piece sets from the lichess project, under permissive licences. They are listed in `assets/pieces/LICENSES.md` and checked against their hashes at build time.
- Ivory, royal, throne and glass boards, royal pieces, a gold frame, and a royal patron badge.
- **3D table.** It tilts boards in perspective. On the Play page, it gives a 3D board with standing pieces, which you can switch off there.

### Luxury boards, piece finishes and ranks

- **Boards (51).** Filed by category in the shop: Classic, Royal, Wood, Stone & marble, Gemstone, Cloth, leather & paper, Colour & pattern, Earned. Most have real-looking materials (ebony, zebrawood, travertine, verde marble, terrazzo, amethyst, turquoise, tiger's eye, obsidian, baize, denim, washi paper, …). The textures are drawn by this project with SVG noise filters (`scripts/gen-looks.mjs` writes `src/web/looks/`) and built into the stylesheet, so no image is downloaded from anywhere.
- **Piece finishes (26).** A separate purchase from boards and piece sets, in their own shop section and categories: Metals (bronze, copper, brass, platinum, gunmetal, titanium, …), Gems (emerald, amethyst, topaz, pearl, opal, …), Stone & glass (marble, frosted, smoked, porcelain) and Glow (neon, ember, frost, shadow, holographic). They recolour drawn piece sets and the plain pieces too. You wear one finish at a time, with any board and set.
- **Ranks.** Every point you earn counts, and spending never lowers your rank. Results earn at most 300 a day, so the top ranks take months of contributing, or changes that pass the test.

| Rank | Points earned | Shop discount | Unlocks (never sold) |
|---|---|---|---|
| Bronze | 250 | 5% | Silver finish |
| Silver | 1,000 | 10% | Gilded finish |
| Gold | 5,000 | 15% | Gold leaf board |
| Platinum | 20,000 | 20% | Royal aura (a glow behind both kings) |
| Grandmaster | 75,000 | 25% | Grandmaster's hall board (also with the Upstream contributor badge) |

The Patch author badge unlocks the Ruby finish.

### Rated online games

Every reward key has ratings for online games: one for ordinary chess at every speed, and one for each variant. They use Glicko-2 and start at 1500. A rated game needs a clock and both players' reward keys. Each rating comes with a deviation, which says how sure it is: a new player's rating moves a long way with each game, a settled one moves little, and a result against an unsure rating counts for less. A rating is provisional, marked "?", until its deviation falls to 110, which takes about a dozen games; a best rating (and the titles that depend on it) counts only from then on. Before you join a game, the lobby shows what a win, a draw and a loss would do to your rating. On 60,666 real games between people, this rule predicted results better than the Elo rule used before; [docs/RATINGS.md](docs/RATINGS.md) has the numbers and the command that repeats them.

A rated game can also carry points: 10, 25, 50 or 100. The pot is twice the stake, and each player puts in their expected share of it. At a 400-point gap with a 50-point stake, the stronger player puts in 91 and the weaker 9. The winner takes the whole pot, and a draw splits it, so the favourite wins 9 or loses 91, and the underdog wins 91 or loses 9. Over many games, a player whose rating is right breaks even. Each player needs their own share when the second one joins. A game aborted before both sides moved gives each share back, with no rating change.

Matchmaking is fair by rating. **Find a fair opponent** joins the open rated game with the same mode, clock and stake whose host is closest to your rating, within 600 and within the host's own limit. If there is none, it opens one that accepts players within 200 of you. When you create a game yourself, you can limit opponents to within 100, 200, 300 or 500 points. The lobby shows each host's rating and title, and what you would win or lose against them. The rating list on the Play page shows the top 50. It is settled once per game on the server, which checked every move. Points and both ratings change in the same database transaction, at most once per game. Stakes move points between players, so they never count toward rank. Games against the computer carry no points: they are played in your browser, and the server cannot tell who made the moves. The 3D board on the Play page is still there for anyone who owns the 3D table, but no 3D models are planned.

### Fair play

During a rated game the site's own engines are switched off in every tab of that browser. The server records its own think time for each move, and the page reports focus changes, synthetic input and page tampering. Those reports are only claims, so they can count only against the player who sent them. After games end, the owner runs `ucrn-train fairplay`. For every move it asks how likely a person with that rating was to find it in that position, using figures measured on real games, and it opens cases for a person to review. Only that person can close an account. Closing returns the points and rating the account took from its opponents. A web page cannot see an engine running on another device. [docs/FAIR_PLAY.md](docs/FAIR_PLAY.md) says how the scoring was measured, how often it finds engine use, and what it misses: someone who asks an engine now and then is mostly not found by it.

Each player can wear one piece finish on White and a different one on Black (Rewards → Piece finishes → White pieces / Black pieces). In an online game your opponent sees the finish you wear for the colour you play. Each seat is labelled White or Black, and a banner says who moves first.

### Titles, features and sculpted pieces

Points can also buy perks that are not looks.

- **Titles** are shown before your name in the lobby, on the rating list and in your games.
  - Honours: Patron 2,000; Tactician and Strategist 3,000; Opening Theorist and Endgame Virtuoso 5,000; Engine Whisperer 8,000.
  - Prestige: Grand Patron 25,000; Living Legend 60,000.
  - Some titles cannot be bought. Club Player, Expert, Site Master and Site Grandmaster come from reaching a peak rating of 1600, 1800, 2000 or 2300 here; they are not FIDE titles. Researcher, Engine Builder and Grandmaster of Research come from contributing.
  - You wear one title at a time.
- **Features**:
  - **Rating history** (2,500): a chart of your rating and a list of your rated games, with the points won or lost in each.
  - **Board designer** (4,000): pick your own two square colours, on any board.
  - **Grandmaster computer** (6,000): an extra level on the Play page that searches ten times longer than the strongest free level.
  - **Deep review** (25,000): game review searches ten times longer, with three lines when Stockfish is available.
  - **Mistake trainer** (30,000): your reviewed mistakes come back as puzzles. Find the better move, or show the answer.
  - **Coach** (40,000): in games against the computer on this device, a note on each of your moves (strong, good, inaccuracy, mistake or blunder, and the better move) and a Hint button. Never in online games.

**Game review** (free). After a finished game, **Review this game** analyses every move in your browser. **Review** in the menu also takes any game pasted as PGN (standard or Chess960, from any site or book); it is checked move by move and never uploaded. A review shows:

- accuracy for each side;
- counts of brilliant, great, best, excellent, good, book, forced, inaccuracy, mistake, miss and blunder moves;
- the opening name and an evaluation graph;
- for each move, a short explanation of what it does and what was better.

The thresholds are this site's own rules. With no approved Stockfish build on the server, the review uses the site's own student engine, which is far weaker than Stockfish and misjudges more positions.

**Review engine settings.** The review page has an **Engine settings** panel, saved in your browser:

- **Engine:** Automatic, any approved Stockfish build, or the student engine.
- **Threads:** pick 1 to 8 (multi-threaded build only). More threads than your device has cores is allowed, but it won't search faster.
- **Hash:** pick 16, 32, 64, 128, 256 or 512 MB.
- **Search limit:** nodes, depth or time per position.
- **Lines:** two or more are needed to find "great" moves.

Without Deep review the limits are 2 threads, 64 MB, 1 million nodes, depth 20, 2 s and 2 lines. Deep review raises them to 8 threads, 512 MB, 20 million nodes, depth 40, 20 s and 5 lines. These limits are applied in your browser only; review never touches the server.

There is no strength or Elo slider. A weakened engine would judge your moves badly, so review always searches at full strength, and the search limit decides how deep it looks. The evaluation bar and the coach use the same engine, threads and hash, with a short fixed search.

The evaluation bar appears only in games against the computer or computer against computer, and never in fog of war. In online games the site's engines are locked in every tab of that browser.

Drawn pieces are now lit as solids, with a bevel, a highlight and a soft contact shadow. This is done with SVG lighting filters in the page itself, so no files are downloaded. The free **Flat pieces** mod turns it off. Three **Sculpted materials** finishes add real surface texture:

- Carved boxwood and ebony, with wood grain (2,400).
- Carrara and Nero marble, with veins (2,800).
- Cast silver and iron, brushed (2,600).

Prices rise with the work in a look: plain colour boards cost 100–400 points, wood, stone and leather 450–950, gemstones 1,100–1,400, and sculpted finishes the most.

### Add real textures and more piece sets (owner, on your own computer)

`scripts/fetch-assets.mjs` uses two free APIs that need no key. You run it once on your own computer and commit what it writes. The website then serves only its own copies, checked against their hashes at every build. Visitors never contact a third party, and the page's security policy doesn't change.

```sh
# A board from a Poly Haven texture (CC0). Browse https://polyhaven.com/textures and use the id from the address.
node scripts/fetch-assets.mjs polyhaven-board wood_table_001 --name "Oak table" --price 1000

# A piece set from an npm package or a GitHub release, through jsDelivr (exact version; MIT, Apache, GPL, CC0, CC BY, CC BY-SA).
node scripts/fetch-assets.mjs jsdelivr-pieces npm:<package>@<version> <folder with wK.svg … bP.svg> \
  --set <id> --name "<name>" --author "<artist>" --license MIT --license-url <url> --license-file LICENSE
npm run build   # copies them into public/ after checking every hash
```

What the Poly Haven command does:
- It downloads the 1k diffuse JPEG, checks its size and the MD5 Poly Haven lists, and records the texture's authors.
- The new board appears in the shop as `board-tex-<id>`.
- The textures are CC0. Poly Haven asks API users to credit them, so the shop text says "from Poly Haven".

What the jsDelivr command does:
- It checks every file against the SHA-256 that jsDelivr's data API lists.
- It refuses SVGs that contain scripts, event handlers or links to outside resources.
- It refuses licences that forbid commercial use.

Neither API could be reached from the environment where this was written. The script was tested only against local stand-ins that answer in the documented shapes (`tests/fetch-assets.test.ts`), so the first real run is yours. If Poly Haven's file list ever stops naming the diffuse map, the script stops with a clear message instead of guessing.

### Add 3D piece sets (owner, on your own computer)

The 3D board on the Play page draws turned pieces of its own. You can add real models, for example from Sketchfab, and each becomes a shop item (`mod-3dset-<id>`) that replaces those pieces.

1. **Check the licence on the model's page.** Allowed: CC0, CC BY 4.0, CC BY-SA 4.0, CC BY 3.0, MIT, Apache 2.0. Not allowed: NonCommercial (NC), NoDerivatives (ND), and Sketchfab Store "Standard" or "Editorial" licences. The site serves the file to visitors and sells it as a reward, so those licences forbid it.
2. **Download it as glTF binary.** On Sketchfab, choose Download 3D Model, then the "glTF" format. If you get a zip with a `.gltf`, a `.bin` and textures, open it in Blender and export as "glTF Binary (.glb)". In the export, switch off Draco compression; the site refuses compressed files.
3. **Add it:**

```sh
node scripts/add-model.mjs ~/Downloads/royal-chess.glb --list      # optional: see the object names in the file
node scripts/add-model.mjs ~/Downloads/royal-chess.glb --id royal-chess --name "Royal chess" \
  --author "<artist name as on the page>" --license CC-BY-4.0 \
  --license-url https://creativecommons.org/licenses/by/4.0/ --source https://sketchfab.com/3d-models/<page> --price 1500
npm run build && npm run dev    # open Play, equip "3D table" and the new set in the shop, and look
```

What the script does:
- It reads only the file's description (JSON), never runs anything in it, and refuses files that point to outside files or need a decoder the site lacks.
- It guesses which object is which piece from their names: English, German, French and Spanish piece names, and colour words such as white/black, light/dark or W/B.
- It copies the file to `assets/models/<id>.glb` and records its SHA-256 in `assets/models/manifest.json`. The build refuses a file whose hash has changed.
- The limit is 40 MB. Above 10 MB, it warns that phones will be slow.

If the guess is wrong, edit `"pieces"` in `assets/models/manifest.json`, for example `"wN": "Knight_White_02"`. Use the names that `--list` prints.
- A file with only one colour is fine: black pieces are drawn as darkened copies.
- Pieces that face the wrong way need `--turn 90` (degrees).
- If pieces are too tall or short, set `"kingHeight"` (default 1.5 squares).

Credit the author: the shop text names the author and licence. For CC BY and CC BY-SA, keep that text.

Models with a whole board, a scene or many figures, such as battle sets, work only if each piece is its own named object. If one merged mesh holds everything, separate it in Blender first, or the script finds no king and stops.

The 3D board needs WebGL. Where WebGL isn't available, the flat board shows instead. Keyboard and screen-reader users get the flat board's buttons over the 3D view. The 3D code (three.js, MIT) is a separate file, `board3d.js`, loaded only when the 3D board is shown.

## Run locally

```sh
npm ci
cp .dev.vars.example .dev.vars       # then replace both secrets
npm run db:local
npm run dev
```

## Test

```sh
npm run typecheck
npm test             # unit tests, then API tests against the built worker and a local D1
npm run test:e2e     # the end-to-end tests (the Leela parts are skipped without networks/maia-1500.pb, the native test without native/stockfish); needs Chromium for Playwright
```

## Known limitations

- **The desktop worker is the command-line worker, not an installed application**, and only Linux x86-64 was tested (the real native engine was Stockfish 17.1). macOS and Windows paths are written but untried. A native engine cannot be confined by this program, and it is run with a minimal environment, so an engine that needs libraries found through environment variables will not start.
- A native build is one program. Lc0 needs a network file, so native Lc0 is not supported yet. The Lc0 macOS program you attached cannot be used.
- The native test needs an engine binary (`native/stockfish`, not shipped). Without it the test is skipped, and the stand-in engine used in `tests/native.test.ts` is not a chess engine.
- Training runs locally on CPU only (`docs/TRAINING.md`); there are no GPU workers, no server-side self-play and no position clustering. The student engine is a research instrument, far weaker than the engines it learns from.
- **The library is a catalogue, not storage.** UCRN does not hold, fetch, scan or check the files behind a link, so a link can break or be changed by its owner. The hash is the administrator's entry; only a match with a registered engine file is confirmed.
- **Redistribution answers are the administrator's statement**, as with datasets. If one is wrong, withdraw the version; the record of it stays and withdrawn links are hidden from the page and the API, but not erased from the database.
- No editing or deleting of resources, search is a plain text match, and there are no accounts, ratings or comments.
- **Datasets hold positions only, from FEN lists.** There is no PGN or game-file import, no dataset of games, no train/validation/test split, and no way to edit or delete a dataset (freeze is permanent and an open dataset can only grow).
- **A licence is what the administrator typed.** UCRN cannot check it. Whether positions may be redistributed is the administrator's statement, and the only protection against exporting a restricted set is that statement being right. A position stored for one dataset is reused by another, but each dataset's licence and export rule apply only to that dataset.
- A dataset keeps no record of which positions came from which paste, and position sources are not stored per position.
- **Disagreement scores are not correctness.** The weights are arbitrary starting values, the regret scale is a logistic curve, and positions are ranked by research interest only. Scores from different engines are never compared directly; each regret is on that engine's own scale.
- A Maia or other human-model network imitates human choices, so a difference from it is a search choice against a likely human choice, not an error in either engine. The page says so.
- Regret needs `searchmoves` and at least 50 nodes per search; below that it is left out. A comparison is limited to about 50 positions (500 jobs), one run each, and only analysis experiments can compare. Leela does not repeat exactly, so its smaller-budget results may differ between runs.
- The restricted searches run only on workers that report the new job type, so update command-line workers.
- Never deployed to real Cloudflare; all tests used the local runtime.
- **A match rests on whoever played it.** Each game is played once by one worker and is not replayed independently. The server checks that moves are legal and works out the result, but a modified worker could choose the moves for both sides.
- A game is one job. Pausing, stopping, closing or hiding the tab discards a game in progress, and a game must finish within 30 minutes.
- Draws by repetition and the fifty-move rule are applied automatically. Games reaching 400 half-moves are drawn. There is no adjudication by score and no resignation.
- The interval and Elo are a normal approximation over pairs; looking repeatedly while games arrive weakens them. The SPRT is designed for repeated looks, but the Elo shown after an early stop is not corrected for stopping.
- Without the optional Leela network, only one engine ships, so a match compares limits.
- Leela was tested in headless Chromium on one Linux machine only. Whether it runs in Safari, Firefox or on phones, and whether real Cloudflare delivers the page as cross-origin isolated, is untested.
- A match allows at most 500 games. A game worker holds two engine copies in memory.
- Checking a long game took a median of 4 ms for 400 half-moves in warm Node (`node tests/cpu-game.mjs`), close to the free plan's 10 ms before any cold start.
- Interface and browser contribution tested in Chromium only; the hidden-tab pause was tested by simulating the visibility event. Phones were emulated by size, not tested on devices. Worker tested on Linux only (Ctrl+C handling on Windows is untested).
- **Accepted does not mean computed.** A modified worker can submit plausible fake output. Matching independent runs is evidence, but one person can register many workers.
- Worker identities are anonymous and free, so blocking after five rejections is easy to get around. A tab keeps one identity through Stop and reload, but **a second tab or browser counts as another worker**, so one person can supply both of two "independent" runs.
- Browser contribution continues only while a tab stays open. A closed tab's job is reassigned after its lease expires (about 90 seconds).
- A tab picks up newly approved builds only after Stop and Start. When idle it may take up to 5 minutes to notice new work.
- An experiment with more independent runs than available workers stays "running".
- CPU: validating one submission took about 2 ms warm and 16 ms on first run in Node on the build machine (`node tests/cpu.mjs`). The free plan allows 10 ms; real Workers CPU time is unmeasured.
- An analysis lease lasts at most 10 minutes, so very large limits on slow devices fail after three attempts.
- Cancelling a single job is API only. The interface cancels whole experiments.
- Records cannot be edited or deleted. A build can be revoked.
- Browsers check engine files against the registered hashes. This catches corrupted or mismatched files, not a compromised server.
- The server cannot rerun a self-test; it records what the administrator's browser reported.
- Analyses run on the Analyse page are not saved.
- Rate limits and failed sign-in limits are per Worker instance, so they are not firm limits.
- AGPL requires offering source to people who use the site over a network. Publish the repository and link it before opening the site to others.
- The site distributes GPL Stockfish. Each engine folder has the licence and a link to the upstream source tag; hosting your own copy of that source is the safer way to meet the licence.

## Layout

`src/shared` validation and UCI parsing, `src/engine` engine host and worker loop, `src/cli` command-line worker, `src/api` Worker, `src/web` interface, `migrations` SQL, `tests`, `docs`. `dist/` and `public/` are generated by `npm run build`; do not edit them.

## D1 SQL

Same as the files in `migrations/`. New database: run all three in order. Upgrading: run only the ones you have not run.

### 0001

```sql
CREATE TABLE schema_meta (version INTEGER NOT NULL);
INSERT INTO schema_meta VALUES (1);

CREATE TABLE engines (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '',
  developer TEXT, category TEXT NOT NULL CHECK (category IN
    ('alpha_beta','nnue','mcts','nn_guided','human_prediction','hybrid','experimental','unknown')),
  protocols TEXT NOT NULL DEFAULT '["uci"]', repository_url TEXT, license TEXT NOT NULL,
  created_at INTEGER NOT NULL);

CREATE TABLE engine_versions (
  id TEXT PRIMARY KEY, engine_id TEXT NOT NULL REFERENCES engines(id),
  version TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (engine_id, version));

CREATE TABLE engine_builds (
  id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES engine_versions(id),
  build_label TEXT NOT NULL, environment TEXT NOT NULL CHECK (environment IN ('browser_wasm','native','gpu')),
  platforms TEXT NOT NULL, requirements TEXT NOT NULL, uci_options TEXT,
  capabilities TEXT NOT NULL, provenance TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned','registered','tested','approved','revoked')),
  last_tested_at INTEGER, UNIQUE (version_id, build_label, environment));

CREATE TABLE build_files (
  build_id TEXT NOT NULL REFERENCES engine_builds(id), path TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('loader','binary','network','license')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64), PRIMARY KEY (build_id, path));

CREATE TABLE experiments (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('analysis','match','selfplay')),
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', research_question TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL, config_hash TEXT NOT NULL, seed INTEGER, version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','configured','validated','running','completed','failed','cancelled','archived')),
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER);
CREATE INDEX experiments_status ON experiments(status, created_at);
CREATE INDEX experiments_recent ON experiments(created_at, id);

CREATE TABLE experiment_engines (
  experiment_id TEXT NOT NULL REFERENCES experiments(id), slot INTEGER NOT NULL,
  build_id TEXT NOT NULL REFERENCES engine_builds(id), options TEXT NOT NULL DEFAULT '{}',
  search_limit TEXT NOT NULL, PRIMARY KEY (experiment_id, slot));

CREATE TABLE experiment_logs (
  id INTEGER PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
  at INTEGER NOT NULL, level TEXT NOT NULL, event TEXT NOT NULL, detail TEXT);
CREATE INDEX experiment_logs_exp ON experiment_logs(experiment_id, id);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, target TEXT, detail TEXT);

CREATE TABLE idempotency_keys (
  key TEXT NOT NULL, route TEXT NOT NULL, request_hash TEXT NOT NULL,
  response TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (key, route));
```

### 0002

```sql
CREATE TABLE workers (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('browser','desktop','gpu')),
  capabilities TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, token_expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','stopped','blocked')),
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  accepted_count INTEGER NOT NULL DEFAULT 0, rejected_count INTEGER NOT NULL DEFAULT 0);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
  type TEXT NOT NULL CHECK (type IN ('analysis','game')),
  build_id TEXT NOT NULL REFERENCES engine_builds(id),
  payload TEXT NOT NULL, payload_hash TEXT NOT NULL, limits TEXT NOT NULL,
  replica INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'created', attempt_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  current_lease_id TEXT, created_at INTEGER NOT NULL, completed_at INTEGER,
  UNIQUE (experiment_id, payload_hash, replica));
CREATE INDEX jobs_claim ON jobs(state, build_id, priority, created_at);

CREATE TABLE job_transitions (from_state TEXT, to_state TEXT, PRIMARY KEY (from_state, to_state));
INSERT INTO job_transitions VALUES
 ('created','queued'),('queued','available'),('available','leased'),('leased','running'),
 ('leased','submitted'),('running','submitted'),('submitted','validating'),
 ('validating','accepted'),('validating','rejected'),('accepted','completed'),
 ('rejected','available'),('rejected','failed'),
 ('leased','available'),('running','available'),('leased','failed'),('running','failed'),
 ('created','cancelled'),('queued','cancelled'),('available','cancelled'),('leased','cancelled'),
 ('running','cancelled'),('submitted','cancelled'),('validating','cancelled');

CREATE TRIGGER jobs_initial_state BEFORE INSERT ON jobs WHEN NEW.state <> 'created'
BEGIN SELECT RAISE(ABORT, 'jobs must start as created'); END;

CREATE TRIGGER jobs_state_guard BEFORE UPDATE OF state ON jobs
WHEN NEW.state <> OLD.state AND NOT EXISTS (SELECT 1 FROM job_transitions
  WHERE from_state = OLD.state AND to_state = NEW.state)
BEGIN SELECT RAISE(ABORT, 'illegal job state transition'); END;

CREATE TABLE job_leases (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  worker_id TEXT NOT NULL REFERENCES workers(id), attempt INTEGER NOT NULL,
  token_hash TEXT NOT NULL, leased_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  ended_at INTEGER, outcome TEXT CHECK (outcome IN ('submitted','expired','released','cancelled','error')),
  UNIQUE (job_id, attempt));
CREATE UNIQUE INDEX one_open_lease ON job_leases(job_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX one_open_lease_per_worker ON job_leases(worker_id) WHERE ended_at IS NULL;
CREATE INDEX lease_expiry ON job_leases(expires_at) WHERE ended_at IS NULL;

CREATE TABLE results (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  lease_id TEXT NOT NULL UNIQUE REFERENCES job_leases(id),
  output_hash TEXT NOT NULL, raw_output TEXT NOT NULL CHECK (length(raw_output) <= 262144),
  environment TEXT, submitted_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
  verification TEXT NOT NULL DEFAULT 'none' CHECK (verification IN
    ('none','structural','replicated_match','replicated_mismatch','admin_reproduced')),
  rejection_reason TEXT);
CREATE UNIQUE INDEX one_accepted_result ON results(job_id) WHERE status = 'accepted';
CREATE INDEX jobs_experiment ON jobs(experiment_id, state);
CREATE INDEX jobs_replicas ON jobs(experiment_id, payload_hash);
CREATE INDEX results_job ON results(job_id);
CREATE INDEX leases_worker ON job_leases(worker_id, job_id);
CREATE INDEX workers_seen ON workers(last_seen_at);
UPDATE schema_meta SET version = 2;
```

### 0003

```sql
ALTER TABLE jobs ADD COLUMN build2_id TEXT REFERENCES engine_builds(id);

CREATE TABLE games (
  id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id), result_id TEXT NOT NULL UNIQUE REFERENCES results(id),
  game_no INTEGER NOT NULL, pair_no INTEGER NOT NULL, white_slot INTEGER NOT NULL CHECK (white_slot IN (0,1)),
  opening_name TEXT NOT NULL, start_fen TEXT NOT NULL, opening_plies INTEGER NOT NULL, moves TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('1-0','0-1','1/2-1/2')), termination TEXT NOT NULL,
  ply_count INTEGER NOT NULL, moves_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (experiment_id, game_no));

UPDATE schema_meta SET version = 3;
```

### 0004

```sql
-- What the comparison needs from each accepted analysis, so ranking does not re-read raw output.
CREATE TABLE analyses (
  result_id TEXT PRIMARY KEY REFERENCES results(id), job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  experiment_id TEXT NOT NULL REFERENCES experiments(id), best_move TEXT,
  score_type TEXT CHECK (score_type IN ('cp','mate')), score_value INTEGER,
  bound TEXT NOT NULL CHECK (bound IN ('exact','lower','upper')), wdl TEXT,
  depth INTEGER, nodes INTEGER, pv TEXT NOT NULL);
CREATE INDEX analyses_experiment ON analyses(experiment_id);

UPDATE schema_meta SET version = 4;
```

### 0005

```sql
-- Positions are stored once, whoever imports them. A dataset is an ordered list of positions with a licence.
CREATE TABLE positions (
  id TEXT PRIMARY KEY, position_key TEXT NOT NULL UNIQUE, fen TEXT NOT NULL,
  side_to_move TEXT NOT NULL CHECK (side_to_move IN ('w','b')), created_at INTEGER NOT NULL);

CREATE TABLE datasets (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', source TEXT NOT NULL,
  license TEXT NOT NULL, redistributable INTEGER NOT NULL CHECK (redistributable IN (0,1)),
  experiment_id TEXT REFERENCES experiments(id), position_count INTEGER NOT NULL DEFAULT 0,
  checksum TEXT, frozen_at INTEGER, created_at INTEGER NOT NULL,
  CHECK ((frozen_at IS NULL) = (checksum IS NULL)));

CREATE TABLE dataset_items (
  dataset_id TEXT NOT NULL REFERENCES datasets(id), seq INTEGER NOT NULL,
  position_id TEXT NOT NULL REFERENCES positions(id), note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (dataset_id, seq), UNIQUE (dataset_id, position_id));

-- A frozen dataset never changes: its checksum is a promise about what an export contains.
CREATE TRIGGER items_frozen_insert BEFORE INSERT ON dataset_items
  WHEN (SELECT frozen_at FROM datasets WHERE id = NEW.dataset_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER items_frozen_update BEFORE UPDATE ON dataset_items
  WHEN (SELECT frozen_at FROM datasets WHERE id = OLD.dataset_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER items_frozen_delete BEFORE DELETE ON dataset_items
  WHEN (SELECT frozen_at FROM datasets WHERE id = OLD.dataset_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER datasets_frozen_update BEFORE UPDATE ON datasets
  WHEN OLD.frozen_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER datasets_no_delete BEFORE DELETE ON datasets
  WHEN OLD.frozen_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;

UPDATE schema_meta SET version = 5;
```

### 0006

```sql
-- A catalogue of research resources. UCRN stores descriptions, licences and hashes, not the files themselves.
CREATE TABLE research_resources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('engine','network','dataset','paper','tool','other')),
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', creator TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, UNIQUE (kind, name));

CREATE TABLE resource_versions (
  id TEXT PRIMARY KEY, resource_id TEXT NOT NULL REFERENCES research_resources(id),
  version TEXT NOT NULL, license TEXT NOT NULL, source TEXT NOT NULL, format TEXT NOT NULL,
  size_bytes INTEGER, sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  compatibility TEXT NOT NULL DEFAULT '',
  redistributable INTEGER NOT NULL CHECK (redistributable IN (0,1)),
  location TEXT, dataset_id TEXT REFERENCES datasets(id),
  withdrawn_at INTEGER, created_at INTEGER NOT NULL,
  UNIQUE (resource_id, version),
  CHECK (location IS NULL OR dataset_id IS NULL),
  -- A link is stored only for something that may be handed out.
  CHECK (location IS NULL OR redistributable = 1));
CREATE INDEX resource_versions_resource ON resource_versions(resource_id);

-- Records are not edited or deleted. The one change allowed is withdrawing a version.
CREATE TRIGGER resources_no_update BEFORE UPDATE ON research_resources BEGIN SELECT RAISE(ABORT, 'resources are not edited'); END;
CREATE TRIGGER resources_no_delete BEFORE DELETE ON research_resources BEGIN SELECT RAISE(ABORT, 'resources are not deleted'); END;
CREATE TRIGGER versions_no_delete BEFORE DELETE ON resource_versions BEGIN SELECT RAISE(ABORT, 'versions are not deleted'); END;
CREATE TRIGGER versions_only_withdraw BEFORE UPDATE ON resource_versions
  WHEN OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
    OR NEW.id IS NOT OLD.id OR NEW.resource_id IS NOT OLD.resource_id OR NEW.version IS NOT OLD.version OR NEW.license IS NOT OLD.license
    OR NEW.source IS NOT OLD.source OR NEW.format IS NOT OLD.format OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.sha256 IS NOT OLD.sha256
    OR NEW.compatibility IS NOT OLD.compatibility OR NEW.redistributable IS NOT OLD.redistributable OR NEW.location IS NOT OLD.location
    OR NEW.dataset_id IS NOT OLD.dataset_id OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'a version can only be withdrawn, once'); END;

UPDATE schema_meta SET version = 6;
```
