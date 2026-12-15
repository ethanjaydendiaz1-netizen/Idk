// Engine packages this release knows how to run. Hashes are pinned: build.mjs refuses to build if a file differs.
import { LIMIT_MAX } from '../engine/limits.ts';

export interface ReleaseFile {
  path: string; from: string; role: 'loader' | 'binary' | 'network' | 'license'; sizeBytes: number; sha256: string;
  /** Not part of the release: the site operator puts it there. Without it the package is left out of the build. */
  supplied?: boolean;
}
type Limits = { nodes: number; depth: number; movetime: number };
export interface ReleasePackage {
  id: string;
  /** Which loader runs it. */
  family: 'stockfish-js' | 'zerofish' | 'wasi-uci';
  /** Whether the command-line worker can run it. */
  cli: boolean;
  /** Fixed UCI options applied after start-up; part of what this build is. */
  options: [string, number][];
  limits: { max: Limits; default: Limits; selfTest: Limits };
  /** Set when the engine is known not to repeat exactly, whatever one self-test happens to see. */
  repeatable?: 'no';
  /** Set when the network predicts human moves rather than searching for the strongest one. */
  humanModel?: boolean;
  /** Runs several search threads (WebAssembly threads), so it needs a cross-origin isolated page. */
  threaded?: boolean;
  note: string;
  engine: { name: string; developer: string; category: 'nnue' | 'nn_guided'; license: string; repositoryUrl: string; description: string };
  version: string;
  build: { label: string; platforms: string; provenance: string; requirements: string };
  source: string;
  files: ReleaseFile[];
}
export const RELEASE_PACKAGES: ReleasePackage[] = [
  {
    id: 'stockfish-19-lite-single', family: 'stockfish-js', cli: true, options: [], note: '',
    limits: { max: { ...LIMIT_MAX }, default: { nodes: 500_000, depth: 18, movetime: 2000 }, selfTest: { nodes: 100_000, depth: 6, movetime: 200 } },
    engine: { name: 'Stockfish', developer: 'The Stockfish developers; WebAssembly build by Nathan Rugg', category: 'nnue', license: 'GPL-3.0',
      repositoryUrl: 'https://github.com/nmrugg/stockfish.js', description: 'Alpha-beta search with an NNUE evaluation. This is the small-network build, weaker than full Stockfish.' },
    version: '19',
    build: { label: 'Lite, single thread', platforms: 'Browsers with WebAssembly SIMD', provenance: 'npm package stockfish 19.0.1', requirements: 'About 2 MB download; 16 MB hash by default' },
    source: 'https://github.com/nmrugg/stockfish.js/tree/v19.0.1',
    files: [
      { path: 'stockfish-19-lite-single.js', from: 'node_modules/stockfish/bin/stockfish-19-lite-single.js', role: 'loader', sizeBytes: 28230, sha256: 'ccb130d7ff29408531c47d859a49f91d59d4f482d05a53eb1a3231a4f624c91a' },
      { path: 'stockfish-19-lite-single.wasm', from: 'node_modules/stockfish/bin/stockfish-19-lite-single.wasm', role: 'binary', sizeBytes: 1845971, sha256: 'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de' },
      { path: 'Copying.txt', from: 'node_modules/stockfish/Copying.txt', role: 'license', sizeBytes: 35821, sha256: '0b383d5a63da644f628d99c33976ea6487ed89aaa59f0b3257992deac1171e6b' },
    ],
  },
  {
    id: 'stockfish-19-lite', family: 'stockfish-js', cli: false, threaded: true, options: [],
    note: 'The same small-network Stockfish 19 as the single-thread build, able to search with several threads. Threads and hash are chosen per use (game review lets you set them).',
    limits: { max: { ...LIMIT_MAX }, default: { nodes: 500_000, depth: 18, movetime: 2000 }, selfTest: { nodes: 100_000, depth: 6, movetime: 200 } },
    engine: { name: 'Stockfish', developer: 'The Stockfish developers; WebAssembly build by Nathan Rugg', category: 'nnue', license: 'GPL-3.0',
      repositoryUrl: 'https://github.com/nmrugg/stockfish.js', description: 'Alpha-beta search with an NNUE evaluation. This is the small-network build, weaker than full Stockfish.' },
    version: '19',
    build: { label: 'Lite, multi-threaded', platforms: 'Browsers with WebAssembly threads and SIMD on a cross-origin isolated page', provenance: 'npm package stockfish 19.0.1', requirements: 'About 2 MB download; 16 MB hash by default; one thread unless asked for more' },
    source: 'https://github.com/nmrugg/stockfish.js/tree/v19.0.1',
    files: [
      { path: 'stockfish-19-lite.js', from: 'node_modules/stockfish/bin/stockfish-19-lite.js', role: 'loader', sizeBytes: 33426, sha256: 'dac939ff529668e0168b2f615145ec18b029b753deb6963fd7319d788f964333' },
      { path: 'stockfish-19-lite.wasm', from: 'node_modules/stockfish/bin/stockfish-19-lite.wasm', role: 'binary', sizeBytes: 1697617, sha256: 'ddf06cdaf0b8e35c11b40530e44db96c2a99c9029c8d621dd9fca97e4872770c' },
      { path: 'Copying.txt', from: 'node_modules/stockfish/Copying.txt', role: 'license', sizeBytes: 35821, sha256: '0b383d5a63da644f628d99c33976ea6487ed89aaa59f0b3257992deac1171e6b' },
    ],
  },
  {
    id: 'lc0-zerofish-maia1500', family: 'zerofish', cli: false, repeatable: 'no', humanModel: true,
    options: [['Threads', 1], ['MinibatchSize', 1], ['MaxPrefetch', 0]],
    limits: { max: { nodes: 10_000, depth: 6, movetime: 60_000 }, default: { nodes: 100, depth: 3, movetime: 2000 }, selfTest: { nodes: 200, depth: 3, movetime: 400 } },
    note: 'Maia 1500 is trained to predict the moves of human players rated about 1500. It is not a strength engine, and 1 node asks for its direct prediction. It is slow here (a few hundred nodes a second at most) and does not repeat exactly.',
    engine: { name: 'Leela Chess Zero', developer: 'The LCZero authors; WebAssembly build by Lichess (zerofish)', category: 'nn_guided', license: 'AGPL-3.0-or-later (zerofish), Lc0 is GPL-3.0; network terms not stated',
      repositoryUrl: 'https://github.com/lichess-org/zerofish', description: 'Neural-network guided tree search. What it prefers depends on the network file named in the build.' },
    version: '0.29.0+zerofish',
    build: { label: 'Maia 1500 network, CPU', platforms: 'Browsers with WebAssembly threads on a cross-origin isolated page', provenance: 'npm package @lichess-org/zerofish 0.0.40; maia-1500.pb from the CSSLab/maia-chess v1.0 release, supplied by the site operator', requirements: 'About 2.5 MB download' },
    source: 'https://github.com/lichess-org/zerofish',
    files: [
      { path: 'zerofishEngine.js', from: 'node_modules/@lichess-org/zerofish/dist/zerofishEngine.js', role: 'loader', sizeBytes: 27459, sha256: '92814f0aa6ad1e8a11518493c31ba21766efc69654a3729670f82c770ec1792d' },
      { path: 'zerofishEngine.wasm', from: 'node_modules/@lichess-org/zerofish/dist/zerofishEngine.wasm', role: 'binary', sizeBytes: 775166, sha256: '9f240e9175b8f449cc2b3f9e9ccd3bf01f6923d3de81c49f3d75f1bbda1331df' },
      { path: 'maia-1500.pb', from: 'networks/maia-1500.pb', role: 'network', supplied: true, sizeBytes: 1738564, sha256: '179b81ab2d19a555f3fc85c72669d21f9712964d507bd500408a52a77f077778' },
      { path: 'LICENSE.txt', from: 'node_modules/@lichess-org/zerofish/LICENSE', role: 'license', sizeBytes: 34522, sha256: '4df3c306dddaaf4baffdff5ca820cc679ac8cd6dc263c6a74517783e42fa7a3b' },
    ],
  },
  {
    id: 'pawnocchio-2.0.1-wasm', family: 'wasi-uci', cli: false, options: [],
    limits: { max: { nodes: 3_000_000, depth: 18, movetime: 10_000 }, default: { nodes: 300_000, depth: 12, movetime: 1000 }, selfTest: { nodes: 100_000, depth: 6, movetime: 200 } },
    note: 'Built for this site from the official 2.0.1 source with a small patch (engines/pawnocchio-wasm/). One thread, no tablebases. It searches on the thread that reads its commands, so it cannot be stopped in the middle of a search and its time and node limits are capped. The threaded build below can.',
    engine: { name: 'pawnocchio', developer: 'Jonathan Hallström', category: 'nnue', license: 'GPL-3.0 (engine), CC BY-SA 4.0 (network)',
      repositoryUrl: 'https://github.com/JonathanHallstrom/pawnocchio', description: 'Alpha-beta search with an NNUE network trained from zero knowledge on its own games. Written in Zig.' },
    version: '2.0.1',
    build: { label: 'WebAssembly, single thread', platforms: 'Browsers with WebAssembly SIMD', provenance: 'Built from tag v2.0.1 (commit 2903efa) and pawnocchio-nets bbaf113 by scripts/build-pawnocchio-wasm.mjs with Zig 0.16.0; reproducible', requirements: 'About 41 MB download (69 MB unpacked); 16 MB hash' },
    source: 'https://github.com/JonathanHallstrom/pawnocchio/tree/v2.0.1 (commit 2903efa, pawnocchio-nets bbaf113) with wasm.patch from this folder, built with Zig 0.16.0 for wasm32-wasi',
    files: [
      { path: 'pawnocchio-2.0.1.wasm.gz.1', from: 'engines/pawnocchio-wasm/out/pawnocchio-2.0.1.wasm.gz.1', role: 'binary', supplied: true, sizeBytes: 25165824, sha256: 'aca072e7310bd600284af1e3e5c1b210012ef817fe6a9c92265c34c83ad75b06' },
      { path: 'pawnocchio-2.0.1.wasm.gz.2', from: 'engines/pawnocchio-wasm/out/pawnocchio-2.0.1.wasm.gz.2', role: 'binary', supplied: true, sizeBytes: 16071094, sha256: 'c62b80b4fc0a453dc363517f28ca1f5472e50e22df3e7b7ebd4665ea4a26476b' },
      { path: 'LICENSE.txt', from: 'engines/pawnocchio-wasm/LICENSE.txt', role: 'license', sizeBytes: 35149, sha256: '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986' },
      { path: 'NETWORK-LICENSE.txt', from: 'engines/pawnocchio-wasm/NETWORK-LICENSE.txt', role: 'license', sizeBytes: 20136, sha256: '925e1b06fa82e379bad225eb67723f7f296266d61b9fe6ac83445cc9778b8e2c' },
      { path: 'wasm.patch', from: 'engines/pawnocchio-wasm/wasm.patch', role: 'license', sizeBytes: 5979, sha256: '74aee63308afbb9a7f6907ccca79f72ee1d983944773e5921f9a1f674517fa33' },
    ],
  },
  {
    id: 'pawnocchio-2.0.1-wasm-threads', family: 'wasi-uci', cli: false, threaded: true, options: [],
    limits: { max: { nodes: 20_000_000, depth: 40, movetime: 60_000 }, default: { nodes: 1_000_000, depth: 18, movetime: 1000 }, selfTest: { nodes: 100_000, depth: 6, movetime: 200 } },
    note: 'Built for this site from the official 2.0.1 source with a small patch (engines/pawnocchio-wasm/), using WebAssembly threads: each search thread is a Web Worker on shared memory, and "stop" ends a search at once. Zig 0.16.0 needed three fixes to its WebAssembly thread support (zig-std-threads.patch). No tablebases. One thread unless asked for more.',
    engine: { name: 'pawnocchio', developer: 'Jonathan Hallström', category: 'nnue', license: 'GPL-3.0 (engine), CC BY-SA 4.0 (network)',
      repositoryUrl: 'https://github.com/JonathanHallstrom/pawnocchio', description: 'Alpha-beta search with an NNUE network trained from zero knowledge on its own games. Written in Zig.' },
    version: '2.0.1',
    build: { label: 'WebAssembly, multi-threaded', platforms: 'Browsers with WebAssembly threads and SIMD on a cross-origin isolated page', provenance: 'Built from tag v2.0.1 (commit 2903efa) and pawnocchio-nets bbaf113 by scripts/build-pawnocchio-wasm.mjs with Zig 0.16.0 and zig-std-threads.patch; reproducible', requirements: 'About 41 MB download (69 MB unpacked); 16 MB hash by default' },
    source: 'https://github.com/JonathanHallstrom/pawnocchio/tree/v2.0.1 (commit 2903efa, pawnocchio-nets bbaf113) with wasm-threads.patch from this folder, built with Zig 0.16.0 (its standard library patched by zig-std-threads.patch) for wasm32-wasi with atomics and shared memory',
    files: [
      { path: 'pawnocchio-2.0.1-threads.wasm.gz.1', from: 'engines/pawnocchio-wasm/out/pawnocchio-2.0.1-threads.wasm.gz.1', role: 'binary', supplied: true, sizeBytes: 25165824, sha256: 'eaeead696c862b121d3c828b5d3546da7d80a2e573cd2b8a085b57012ee32c5d' },
      { path: 'pawnocchio-2.0.1-threads.wasm.gz.2', from: 'engines/pawnocchio-wasm/out/pawnocchio-2.0.1-threads.wasm.gz.2', role: 'binary', supplied: true, sizeBytes: 16078176, sha256: '6b9e49b5c2465fd0811489393b60198ac1845fcce08301224de67076f33bbd97' },
      { path: 'LICENSE.txt', from: 'engines/pawnocchio-wasm/LICENSE.txt', role: 'license', sizeBytes: 35149, sha256: '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986' },
      { path: 'NETWORK-LICENSE.txt', from: 'engines/pawnocchio-wasm/NETWORK-LICENSE.txt', role: 'license', sizeBytes: 20136, sha256: '925e1b06fa82e379bad225eb67723f7f296266d61b9fe6ac83445cc9778b8e2c' },
      { path: 'wasm-threads.patch', from: 'engines/pawnocchio-wasm/wasm-threads.patch', role: 'license', sizeBytes: 7226, sha256: '81f6ba67b7b9be180cdf7ba5878461a9f81fb460253429de24917874210b9831' },
      { path: 'zig-std-threads.patch', from: 'engines/pawnocchio-wasm/zig-std-threads.patch', role: 'license', sizeBytes: 3292, sha256: 'a65cd56a456403ce350f84835df7b87ac9b3ab6e60166f7baf278d542d401599' },
    ],
  },
];

type FileId = { path: string; sha256: string; sizeBytes: number };
/** The package that contains exactly these registered files, including every file needed to run it. */
export function matchPackage(files: FileId[]) {
  return RELEASE_PACKAGES.find(p =>
    files.every(f => p.files.some(r => r.path === f.path && r.sha256 === f.sha256 && r.sizeBytes === f.sizeBytes)) &&
    p.files.every(r => r.role === 'license' || files.some(f => f.path === r.path)));
}
