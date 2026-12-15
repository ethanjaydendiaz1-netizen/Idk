# UCRN Security Model

Built so far (M1): input validation, body limit, admin session, Origin checks, security headers, audit events. Added in M2: engine hash checks before running, FEN and move re-serialisation, one-command-per-line guard, timeouts, CSP verified with the Stockfish worker. Added in M3: tokens, leases, ownership checks, structural validation, replica comparison, worker blocking. The command-line worker runs only engine files whose hashes are compiled into it, copied to a private folder after checking. Added in M4: the opt-in contributor page with the consent and resource controls described below. Added in M5: the server replays every submitted game and derives the result itself.

Added in M9: every Leela file, the network included, is checked against a pinned hash before it runs.

**M5 limit:** a game has one replica and one worker plays both sides, so legality is checked but authorship is not. A hostile worker can decide match results for the games it receives. Do not treat a match from untrusted workers as evidence of engine strength; run it with your own command-line workers if it matters.

## What is protected
Contributor devices; integrity of research results; the registry of approved engine builds; the administrator secret; contributor privacy; service availability and quota.

## Trust boundaries
Everything from a browser is untrusted, including our own contributor page. The Worker and D1 are trusted. Engine files are trusted only after an administrator pins their hashes.

## Threats and controls

| Threat | Control | What remains |
|---|---|---|
| Server pushes harmful work to contributors | Jobs are data (FEN, moves, limits). No code, URLs or free-form UCI commands. Options come from a per-build allowlist and are re-checked on the client. Values containing newlines are rejected | A compromised deployment or admin account controls what the page runs |
| UCI command injection through FEN or options | Parse and re-serialise FEN with `chessops`; never concatenate raw input | |
| Tampered engine file | Builds ship with the release; browser verifies SHA-256 before instantiating | Hashes are served by the same origin, so this catches corruption and mismatched caching, **not** a compromised origin |
| Researcher uploads a binary | No upload feature exists | |
| Visitor plays a hostile engine file of their own (Play page, "Your engines") | The file never leaves their browser (IndexedDB). Only WASI WebAssembly modules are accepted: modules importing anything other than `wasi_snapshot_preview1` functions, `wasi.thread-spawn` and one memory are refused before they run. Each engine thread runs in a Web Worker of its own and can call only the WASI functions in `src/engine/wasi-proc.ts`: stdin is the UCI commands, stdout the answer, no files, no environment, no network, no page. A threaded engine shares one memory among its own threads only; at most 32 threads are alive at once, more fail to start. All of them end together when the game ends or the page closes Its moves are checked like every engine's. A stored file is re-hashed before each use | A module can still use CPU and memory until the search wall-time limit ends the worker. The engine lock for rated games applies to these engines too |
| Fabricated results | Legality, PV and payload checks; replication of selected jobs on different workers; admin reproduction; per-worker rejection counts | **A modified client can submit plausible fake output.** Structural validation does not prove computation happened |
| Many fake workers (Sybil) | Register rate limit, optional Cloudflare Turnstile, admin block; important results need admin reproduction | Anonymous identities cannot give independence guarantees. Say so in reports |
| Result for someone else's job | Worker token + lease token + job id + payload hash | |
| Replay or duplicate | Unique lease result; one accepted result per job; one open lease per job | |
| Job hoarding | One open lease per worker, short leases, backoff for repeated expiry | |
| Quota exhaustion (free plan) | Rate limits, body limits, backoff, bounded pages. Exceeding D1 daily writes stops the service until 00:00 UTC | A determined attacker can still deny service |
| XSS through names, notes, engine output | React escaping; no raw HTML; CSP `default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; frame-ancestors 'none'` (verify each engine runs under it) | zerofish may need CSP changes |
| CSRF on admin actions | SameSite=Strict cookie and `Origin` check | |
| Secrets in logs | Never log tokens, cookies or authorization headers | |

## Approval trust
The self-test runs in the administrator's browser and the server stores its report. It is as trustworthy as that administrator and device. Revoking a build stops it being offered; a page already open can still run the engine it has loaded.

## Verification levels shown to users

`none`, `structural` (well-formed and legal only), `replicated_match`, `replicated_mismatch` (flagged, **not** auto-rejected), `admin_reproduced`. Exact-match replication applies only to builds tested as repeatable with identical settings.

## Result states and honesty
Only `accepted` results feed statistics. Accepted does not mean correct chess; it means it passed the listed checks.

## Credentials
- Worker token: 256-bit random, stored hashed, 1-hour life, rotated by `/workers/renew`.
- Lease token: 256-bit random, stored hashed, valid until lease expiry.
- Admin: `ADMIN_SECRET` Wrangler secret, long and random; constant-time comparison; session signed with `SESSION_KEY`, 8-hour life; login attempts audited. **The M1 rate limit is best effort** (memory of one Worker instance), so a long random secret is the real protection.

## Releases
"Signed or verifiable releases" in v1 means: pinned dependency lockfile, committed engine hashes, build id shown in the UI and recorded on results. Cryptographic release signing is **not** implemented in v1 and matters mainly for the future desktop worker.

## Privacy
Stored per worker: random id, kind, supported builds, thread count, counters, timestamps. If the contributor types one, a public credit name (2–32 letters, digits, spaces, dots, dashes, underscores); it is shown on the Contribute page and is not verified, so anyone can use any name. IP addresses are used for rate limiting and are not written to the database (Cloudflare processes them regardless). No fingerprinting, precise location or hardware identifiers. Public views show aggregates only.

Proposals (milestone 12c): a public form stores a title, an optional unverified name, an optional description, a repository address restricted to https on github.com, gitlab.com or codeberg.org, a commit id, a bench and, optionally, the hash of a reward key. The server never fetches or builds code; links open in a new tab with `noopener noreferrer nofollow`. Submission needs this site's Origin, is limited to 5 a minute per address, and is refused while 300 are waiting.

Running submitted code. Only desktop workers started with `--community-patches` do, and only on Linux with bubblewrap; there is no unsandboxed fallback. The worker fetches the two commits with git (`protocol.ext.allow=never`, `core.symlinks=false`), refuses any diff from the main line that touches anything but mode-100644 `.cpp`/`.h` files under `src/` (so the Makefile, scripts and symlinks cannot change), downloads named networks only from the official Stockfish addresses and checks each against the hash in its name, then runs `make build` and `bench` in a sandbox with all namespaces unshared (no network), an empty environment, no home folder, read-only system folders, a private `/tmp`, no core dumps and limited file handles; games run the same way with the build folder read-only. A bench different from the declared one refuses the build. The remaining risk is a sandbox escape through a kernel bug, and resource use (CPU, memory, disk) within the limits the worker sets; the `--community-patches` help says so. Reviewers are the human check: a fork owner's first change waits for one, which stops drive-by submissions from reaching workers, but a trusted owner could later submit something harmful, so reviewers can revoke owners and administrators can revoke reviewers. Two workers reporting a failed build fail the proposal; one cannot.

Reward keys. A key (`ucrn_rk_` and 43 random characters) is created in the browser and kept in localStorage; the server stores only its SHA-256. It is a bearer secret: anyone with it can spend its points, and a lost key cannot be recovered. Reviewer tokens (`ucrn_rv_…`) are shown once and stored hashed; they are kept in sessionStorage. Points cannot be bought and have no money value. Because a hostile worker can submit fake but legal results (see M5 above), result points are capped at 300 a day per key and buy only cosmetics; change points need a strict test pass and an upstream merge checked against GitHub's API.

## Consent and resource limits
Nothing computes, downloads or registers until the visitor presses Start. The page, or a bar on every other page, shows the state with Pause and Stop. Pause returns the job and claims nothing; Stop also terminates the engine. CPU preference is a rest between searches (a browser cannot cap CPU inside a running search). One engine thread; pauses when the tab is hidden unless the visitor opts to continue. Consent and these preferences are not remembered.

The worker id and token are kept in `sessionStorage`, so a reload or Stop then Start does not create a second "independent" worker. A second tab or browser still does.

## Cross-origin isolation
Lc0 needs `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. All assets are self-hosted. Set headers on static files (`_headers`) **and** on Worker responses, because `_headers` does not apply to those.

## Disagreement lab (Milestone 6)

Restricted searches (`searchmoves`) are given only to workers that ask for the `restricted` job type, and the server rejects any answer whose move is not the one it asked for. Scores come from the server's own parse of stored output, never from the worker. As with all results, accepted means well formed and legal, not that the engine computed it; a modified worker could skew a ranking. Public pages show positions and engine names only. Human-model networks are labelled so a difference from them is not read as an error.

## Datasets (Milestone 7)

Only the administrator creates datasets, imports positions and freezes. The licence and the redistribution answer are required and have no default, and they are the administrator's statement: UCRN cannot verify them. A dataset that is not redistributable shows its description and size to the public but never its positions, and its export is refused by the server (`403`), not only hidden in the interface. A frozen dataset cannot be changed or deleted even by a direct database statement (triggers); the checksum covers the exact export text, and the page checks every download against it. Import is size-limited (500 positions, 96 KB, 2,000 per dataset) and every line must be a legal position. Dataset notes carry only lab scores, never worker identities.

## Library (Milestone 8)

Only the administrator adds resources, versions and withdrawals. Whether something may be redistributed is a required answer with no default, and it is the administrator's statement. For anything not redistributable the database refuses to hold a link, the public record and the download route reveal none, and the route answers `403`; the only pointer is plain-text source. Links must be https to a public host name (no credentials, no addresses, no local names), and the server never fetches them, so it cannot be used to reach internal addresses. The download route redirects with no referrer. A mistaken offer is withdrawn (`410`); records are otherwise immutable by trigger. The page tells visitors that a link leaves UCRN and that they should check the file against the hash. UCRN does not scan files.

## Desktop worker and native engines (Milestone 10, first slice)

The hardest rule of the project is that no user-supplied code runs on a contributor's device. A native engine is code, so the rule is applied like this. The server never sends a program; it publishes the SHA-256 and size of one binary per approved native build. The person at the computer names a file, the worker reads it once, and it is run only if hash and size match; what runs is a private copy of the bytes that were hashed, so a later swap of the original has no effect. A build is registered and approved only by the administrator, who is trusting that hash. The worker starts it with no arguments, an empty environment, a folder of its own, one thread and a 16 MB hash, and kills it on timeout or exit.

What this does **not** do: it does not sandbox the engine. A program you run can read your files and use your network. The guarantee is only that the program is the exact file the administrator approved, so the risk lies in the administrator approving a hash of something untrustworthy and in the contributor getting a genuine copy. The documentation says to get engines from official sources. Approval runs on the administrator's own computer with the administrator secret in an environment variable, over the same sign-in as the website; the secret is not written anywhere. Results from native workers are validated like any other and are tagged `ucrn-cli node N native`, but, as always, accepted means well formed and legal, not that the engine really computed it.

## Patch-test flood controls and worker share (milestone 13)

- The following limits are counted in the database:
  - at most 300 proposals waiting for review;
  - at most `perOwnerOpen` (3) open proposals per fork owner;
  - the same commit from the same fork is refused;
  - an owner-controlled `paused` switch refuses all new submissions.
- The per-address limit of 5 a minute is per isolate and best effort. Use a Cloudflare rate-limiting rule for a firm limit (see `docs/OWNER_GUIDE.md`).
- `maxWorkerShare` caps the games one worker may claim in a patch test (34% by default, at least 8 games). This stops a single worker token from playing a whole test. **It does not stop a Sybil attack.** One person who registers several workers can still play most games, so a pass remains evidence, not proof. The upstream maintainers' own testing is the real check.

## Fetched cosmetics (scripts/fetch-assets.mjs)

Textures and piece sets from Poly Haven and jsDelivr are treated as untrusted downloads.

- They are fetched only by the owner, by hand, and never by the website or by visitors.
- **Textures:**
  - They must come from `dl.polyhaven.org` over HTTPS.
  - The size and MD5 must match what the API lists, and the file must start with a JPEG header.
  - A file may be at most 4 MB.
- **SVG pieces:**
  - Each file must match the SHA-256 that jsDelivr lists. A file may be at most 256 KB.
  - A file is refused if it contains a script, an event handler, an embedded document, entities, or a link or style that points outside the file.
  - The pieces are shown in `<img>` tags, where browsers do not run scripts in any case.
- The build checks every committed file against its recorded SHA-256 and stops on a mismatch.

## 3D models (scripts/add-model.mjs)

`.glb` files come from outside the project, so they are untrusted input.

- The owner adds them by hand. The script never downloads anything.
- The script parses only the file's JSON chunk, as data. It refuses outside file references (only `data:` is allowed) and compression extensions the browser bundle lacks (Draco, meshopt, Basis). It accepts only listed open licences, and the limit is 40 MB.
- The build copies a model only if its SHA-256 matches the manifest and its name matches `^[a-z0-9-]+\.glb$`.
- In the browser, three.js's GLTFLoader parses the file. A glTF file carries no code. Embedded textures are decoded as images from `blob:` URLs, which is why the CSP adds `img-src blob:`. No other directive changed.
- three.js is a separate same-origin script (`/board3d.js`), loaded only when the 3D board is shown.

## Online games (milestone 13)

- Players are anonymous. A seat token (`ucrn_pg_` plus 43 base64url characters) is returned once. Only its SHA-256 hash is stored, and the browser keeps the token in localStorage.
- Each move is checked with the shared rules and stored with a conditional update on the ply number, so two requests cannot both move.
- **Fog privacy.** The server never sends the full position of a running fog game:
  - each player gets only their side's masked view and their own moves;
  - spectators get no board at all until the game ends.

  A player who reads the network traffic learns nothing more than the page shows.
- Names are limited to letters, digits, spaces, dots, dashes and underscores, and React escapes them when it shows them.
- Open games expire after 2 hours and idle games after a day. At most 200 games can be open at once.

## Training pipeline (Milestone 11, local tools)

The training tools run only on a computer the operator controls; nothing in them is reachable from the website or from contributors.

- **Engines.** Only binaries pinned by SHA-256 and size in `engines/catalog.json` are started, each from a private copy of the bytes that were hashed (the same rule as the desktop worker). Student models are loaded only with a matching `--model-sha256`; an engine spec that is neither a catalogue id nor the student engine is refused. Nothing is downloaded and run automatically: `scripts/fetch-engines.mjs` checks every download against the pinned hash before keeping it.
- **Training data is untrusted input.** Every game line is replayed with chessops and checked against its stored moves hash and result before use; labelled samples, dataset manifests and models are validated for shape, finite numbers and checksums before they are read. A corrupted line in the middle of a file stops the run; only a torn final line (from a crash) is dropped, and the number of bytes dropped is reported.
- **No leakage between splits.** Positions are assigned to train, validation or test by a hash of their opening, and a position reached from openings in different splits is kept only in train.
- **The champion is never overwritten.** Models are content-addressed and never edited; the registry changes champion only after an SPRT accepts H1 in real games, and refuses a decision if the champion changed while the gate ran. Rejected candidates are kept and recorded.
- **What this does not protect against:** a malicious pinned engine (the operator trusts the hash), and a person with write access to the run folder, who can replace files and their checksums together.
