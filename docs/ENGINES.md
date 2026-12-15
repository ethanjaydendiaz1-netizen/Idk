# Engine ecosystem: what UCRN can run, and why

Status as of 2026-12-09. An engine counts as **integrated** only if its exact binary is pinned in `engines/catalog.json`, was obtained from the project's own official release, and was run by UCRN's tests or experiments on this machine. Metadata alone is not integration.

Rules applied (from `docs/SECURITY_MODEL.md`): official upstream release only; never a third-party rebuild; never a contributor-supplied file; a licence that allows the use; a self-contained binary (the desktop worker runs one file with no arguments and an empty environment, so engines needing a separate network file are excluded); UCI with node limits.

## Integrated and tested

| Engine | Build | Licence | Architecture | Evidence |
|---|---|---|---|---|
| Stockfish 19 | Linux x86-64 universal | GPL-3.0-or-later | alpha-beta + NNUE | pinned (catalogue), e2e real-engine suite, self-play and matches (LOG.md) |
| Stockfish 17.1 | Linux x86-64 AVX2 | GPL-3.0-or-later | alpha-beta + NNUE | pinned, e2e, training teacher, matches |
| Reckless 0.9.0 | Linux x86-64 AVX2 and generic | AGPL-3.0-or-later | alpha-beta + NNUE (Rust) | pinned, e2e real-engine suite |
| **Stormphrax 7.0.0** (new) | Linux x86-64 AVX2 | GPL-3.0 | alpha-beta + NNUE **trained from zero knowledge by reinforcement learning** (project README) | pinned 2026-12-09; ran UCI handshake, WDL output, matches (LOG.md) |
| Stockfish 19 Lite (WASM) | browser | GPL-3.0 | alpha-beta + NNUE (small net) | shipped since M2 |
| ucrn-mini (new) | Node.js, this repository | AGPL-3.0-or-later | alpha-beta, trainable linear or MLP evaluation | `tests/train.test.ts`, training experiments |

Stormphrax caveats: the project publishes no checksum, so its pin is "hash recorded at first download from the official release URL" (trust on first use, the same status as the Reckless pins). It is dynamically linked against glibc, so it needs a glibc-based Linux. It also ships an AVX-512 build, not pinned. **Its `go nodes N` limit applies per thread** (measured: wall time unchanged at 1, 2 and 4 threads with 1,000,000 nodes), so fixed-node comparisons with it are only fair at Threads 1, which is what every UCRN match uses.

**Architecture diversity is still limited.** Every strength engine above is alpha-beta + NNUE. Stormphrax differs in where its network came from (its own reinforcement learning rather than Stockfish-derived data), not in search. Comparisons across them measure engine strength under fixed conditions; their centipawn scales differ and are never compared directly (`docs/ARCHITECTURE.md` §8).

## Pinned, not yet run (milestone 12, 2026-12-10)

These four are in `engines/catalog.json` with their licence, official release URL, size and SHA-256. The binaries were downloaded and hashed, but **not yet run in UCRN**. So there is no `expectedIdName`, no bench and no match for them. Run `node scripts/fetch-engines.mjs --only <id>` and a UCI handshake before using one in an experiment.

| Catalogue id | Licence | Hash source |
|---|---|---|
| `viridithas-20.0.0-x86-64-v3` | MIT (the project README says versions up to 20.0.0 are MIT, later ones AGPL) | matches GitHub's published asset digest |
| `plentychess-8.0.0-avx2` | GPL-3.0 | matches GitHub's published asset digest |
| `halogen-16.0.0-avx2` | GPL-3.0 | matches GitHub's published asset digest |
| `koivisto-9.0-avx2` | GPL-3.0 | no digest published: trust on first use |

## Pinned, not yet run (2026-12-14)

Added for the public site. Downloaded and hashed from each project's own release; **not run in UCRN** yet, for the same reasons as above.

| Catalogue id | Licence | Hash source | Notes |
|---|---|---|---|
| `triumviratus-8.1-avx2` | GPL-3.0 | matches the project's `SHA256SUMS_linux.txt` and GitHub's asset digest | Statically linked, network embedded (about 247 MB). Other builds in the release: sse41, avx2-nopext, avx512 |
| `triumviratus-9.0-prerelease-20261124-macos-x86_64` | GPL-3.0 | matches the project's `SHA256SUMS_macos.txt` | macOS on Intel (x86-64). A 9.0 **pre-release**, not a final release. Network embedded (about 206 MB) |
| `pawnocchio-2.0.1-x86-64-v3` | GPL-3.0 (engine code); logo and art CC BY-ND 4.0 | matches GitHub's asset digest | Statically linked, network embedded (about 67 MB). Plays Chess960. Written in Zig |
| `pawnocchio-2.0.1-macos-x86_64` | GPL-3.0 | matches GitHub's asset digest | macOS on Intel (x86-64). Network embedded (about 70 MB) |

**These are native programs, not browser engines.** A visitor's browser cannot run them. They run where UCRN runs native engines: the desktop worker, the training tools and the lab on a machine you control. Neither project publishes a WebAssembly build.

**pawnocchio in the browser (2026-12-14).** UCRN builds its own WebAssembly version of pawnocchio 2.0.1 from the official source with a small patch, reproducibly, and ships it like Stockfish Lite (`engines/pawnocchio-wasm/README.md`, package `pawnocchio-2.0.1-wasm`). Single thread, 41 MB download. Checked: UCI handshake, legal moves through a game, exact repeats, time limits and Chess960 in Node (`tests/wasi.test.ts`), and the self-test plus a game on the Play page in Chromium (`tests/e2e-pawnocchio.mjs`). Its strength in the browser has not been measured. A third-party WebAssembly build exists on GitHub and is not used.

**pawnocchio with WebAssembly threads (2026-12-15).** A second build, `pawnocchio-2.0.1-wasm-threads`, runs each search thread in its own Web Worker on shared memory and can be stopped mid-search. It needed three fixes to Zig 0.16.0's standard library (`engines/pawnocchio-wasm/zig-std-threads.patch`), also reproducible. Measured in Node on 4 cores: 274,000 positions a second on one thread, 1,148,000 on four. Checked: threads start and end as asked, "stop" answers at once, legal moves through a game while the thread count changes, exact repeats on one thread, Chess960 (`tests/wasi-threads.test.ts`); the self-test and a game with one worker per thread in Chromium (`tests/e2e-pawnocchio.mjs`). Strength not measured.

**Triumviratus in the browser: not attempted.** Its networks are 160 to 256 MB, so a visitor would download about 200 MB before the first move, and the C++ source targets x86 and ARM SIMD with threads. It stays a native engine.

Checked and left out because the release has **Windows binaries only**: Berserk 14, Obsidian 16, Alexandria 9.1.0, Caissa 2.0, Integral v8 (Integral also has no licence file, so it could not be redistributed anyway). A Stockfish development pre-release exists but was not pinned: UCRN pins only releases.

## Browser-only human-move model (optional network)

| Model | File | SHA-256 | Size | Status |
|---|---|---|---:|---|
| Maia 1500 (Lc0 via zerofish) | `networks/maia-1500.pb` | `179b81ab2d19a555f3fc85c72669d21f9712964d507bd500408a52a77f077778` | 1,738,564 bytes | Optional browser network; human-move predictor, not a playing-strength engine; CPU/WASM only; not available to native desktop workers |

The file is `maia-1500.pb.gz` from the Maia project's v1.0 release, decompressed. `src/shared/release.ts` already pins this uncompressed SHA-256 and size, so the build includes Leela only when the file matches exactly. `networks/` is not committed to the repository. The licence for the network weights is not stated apart from the Maia software licence (GPL-3.0); **do not deploy or redistribute this network publicly until the Maia authors confirm redistribution is allowed**.

## Investigated, not integrated

| Engine | Finding | Why not |
|---|---|---|
| Leela Chess Zero (lc0) | MCTS + large neural network; official binaries are Windows builds, Linux is built from source; needs a separate network file | Separate network file (the desktop worker runs one self-contained file); network licences unclear (TECHNICAL_RISKS R2); CPU-only lc0 is very slow. The browser Maia path exists but is a human-move model, not a strength engine |
| Berserk | GPL-3.0, NNUE | No official Linux release asset found; the Linux builds found are third-party compiles. Building from source is possible but then UCRN would be pinning its own build, which needs a reproducible-build procedure first |
| PlentyChess | NNUE, strong | Builds distributed through forum links during the search; no official release asset name could be confirmed from here |
| Alexandria | GPL-3.0, NNUE | README says to download the network separately and build; no confirmed official Linux binary |
| Weiss | GPL-3.0 | No current Linux release asset confirmed |
| Ethereal | GPL-3.0 open-source development ended at 12.75 (2020); later versions are commercial | Commercial releases are out of scope; the open version is old and only packaged by Debian (a distribution rebuild) |
| RubiChess, Obsidian, Viridithas | NNUE engines | Release asset names could not be confirmed |

**Limitation of this investigation:** from this sandbox, `github.com` release *pages* and `api.github.com` answer 403 through the proxy; only release *download* URLs work. Asset lists could not be read, so the check was a bounded probe of likely asset names on each project's own release. A "not found" here means "not confirmed from this environment", not "does not exist". An operator with normal web access should recheck Berserk, PlentyChess, Obsidian and Viridithas release pages and add pins with `scripts/fetch-engines.mjs` if they publish Linux binaries.

## Adding an engine

1. Get the binary from the project's own release, on a machine you control.
2. Check the licence file in the repository at that tag.
3. Add a catalogue entry: download URL, SHA-256 and size (and the archive hash if packed), provenance including whether the project publishes checksums, licence, CPU requirements.
4. `node scripts/fetch-engines.mjs --only <id>`: it refuses any file whose hash differs.
5. Run it: `node dist/ucrn-train.mjs bench --engines catalog:<id>` and a short `match`, and record the results in `docs/research/LOG.md`.
