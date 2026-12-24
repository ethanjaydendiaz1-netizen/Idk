# pawnocchio 2.0.1 for the browser

The pawnocchio project publishes native programs only. This folder holds what is needed to build a WebAssembly version
from the project's own source, so visitors can play it on the Play page.

- **Source:** https://github.com/JonathanHallstrom/pawnocchio, tag `v2.0.1` (commit `2903efa6652d1b00d0bdd2fb5983ba35165e9282`),
  with its network submodule `pawnocchio-nets` at `bbaf11347430bfedbf27461a1c3c2b360aa5e930` (`pp_new2.nnue`, SHA-256 `8b1d78b2…`).
- **`wasm.patch`:** the changes needed to compile for `wasm32-wasi`. Search runs on the calling thread when the build has no
  threads; the hash table uses 64-byte alignment instead of 2 MB huge-page alignment; the data-generation tools are left out of
  this target; three integer widths are made explicit for 32-bit addresses. Native builds are unchanged.
- **Build:** `node scripts/build-pawnocchio-wasm.mjs`. It downloads Zig 0.16.0 and checks it against the published hash, clones
  the pinned source, applies the patch, builds, and refuses to write anything unless the result has the pinned SHA-256
  (`1ab1f3df…`). The build is reproducible: two clean builds gave the same file. The output is gzipped and split into parts
  under Cloudflare's 25 MiB per-file limit in `out/` (not committed). `src/shared/release.ts` pins each part.
- **Threads:** a second build uses WebAssembly threads (package `pawnocchio-2.0.1-wasm-threads`). `wasm-threads.patch` is
  `wasm.patch` plus what threads need: a WASI thread gets its stack from the allocator it is given, and the build imports one
  shared memory (at most 1 GiB) and exports `wasi_thread_start`. Zig 0.16.0's own WebAssembly thread support had three bugs,
  fixed in a copy of its standard library by `zig-std-threads.patch` (the downloaded Zig is not changed):
  - a new thread's stack pointer was set to the bottom of its 16 MB stack instead of the top, so the first deep search wrote
    over the memory below it (found here: the second search crashed with a corrupted pointer);
  - the WebAssembly futex wait did not compile (a `u64` timeout given where an `i64` is needed);
  - the WebAssembly page allocator refused to build with threads; it now takes a spin lock around allocation and freeing,
    which happen only at set-up (hash size, thread count), never during a search.
  The build script builds both and pins both (threads: `0e269962…`); two clean builds gave the same files.
- **Licences:** the engine is GPL-3.0 (`LICENSE.txt`); the network is CC BY-SA 4.0 (`NETWORK-LICENSE.txt`), by the pawnocchio
  project. The site serves both licence files and a `SOURCE.txt` naming the source and this patch next to the engine, which is
  what the GPL asks of anyone distributing the program.

## How it runs

No tablebases, 16 MB hash by default. The browser runs either build as one long-lived process (`src/engine/wasi-proc.ts`):
stdin is shared memory the engine waits on, so commands reach it as they are sent and it keeps its hash between moves. In the
threaded build every engine thread is a Web Worker running its own instance of the module on the one shared memory, and the
main thread keeps reading commands during a search, so "stop" ends it at once (2 ms measured). The single-thread build
searches on the thread that reads commands, so it cannot be stopped part-way and its limits stay capped (10 seconds, 3 million
nodes). Shared memory needs a cross-origin isolated page, which the site is; without it only the single-thread build runs, one
search at a time (`src/engine/wasi.ts`). On Play the threaded build searches with the computer's cores but one, at most four.

**Commands sent straight after "bestmove".** In the threaded build a new command can arrive after the engine has answered but
before its search threads have gone back to waiting. The engine then overwrites it: `ucinewgame` may not clear the hash, a
search may never answer, and a change of thread count can hang. This is how the engine's own thread pool works, not something
the port adds. The site therefore sends `isready` and waits for `readyok` before every search, new game and option change
(`ready()` in `src/engine/uci-engine.ts`). With that, 42 repeated searches under load gave the same result every time; without
it, 4 to 9 of 14 differed.

Measured in Node on this machine (4 cores), 3 seconds from one middlegame position, 64 MB hash:

| Build | Threads | Positions a second | Depth |
| --- | --- | --- | --- |
| single thread | 1 | 271,000 | 20 |
| threads | 1 | 274,000 | 20 |
| threads | 2 | 551,000 | 20 |
| threads | 3 | 830,000 | 20 |
| threads | 4 | 1,148,000 | 21 |

That is search speed, not playing strength, which has not been measured. A browser on a slower computer will be slower.
Visitors download about 41 MB the first time (69 MB unpacked) for either build.
