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
- **Licences:** the engine is GPL-3.0 (`LICENSE.txt`); the network is CC BY-SA 4.0 (`NETWORK-LICENSE.txt`), by the pawnocchio
  project. The site serves both licence files and a `SOURCE.txt` naming the source and this patch next to the engine, which is
  what the GPL asks of anyone distributing the program.

## How it runs

One thread, no tablebases, 16 MB hash. The browser runs it in a Web Worker through a small WASI layer
(`src/engine/wasi.ts`). The program reads its commands and then searches without reading again, so it cannot be told to stop
part-way. The site therefore starts it afresh for each search, with the options and position it was given, and caps its limits
(10 seconds, 3 million nodes). Nothing is remembered between moves.

Measured in Node on this machine: about 260,000 positions a second, depth 17 in one second from the opening, 150 ms to start.
A browser on a slower computer will be slower. Visitors download about 41 MB the first time (69 MB unpacked).
