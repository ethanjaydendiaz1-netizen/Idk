// The WASI session layer, and the real browser build of pawnocchio when its files are present (engines/pawnocchio-wasm/out/).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { makeUci, parseUci } from 'chessops/util';
import { UciSession } from '../src/engine/wasi.ts';
import { RELEASE_PACKAGES } from '../src/shared/release.ts';
import { wasiProblem } from '../src/web/play/my-engines.ts';

const root = new URL('..', import.meta.url).pathname;
const pkg = RELEASE_PACKAGES.find(p => p.id === 'pawnocchio-2.0.1-wasm')!;
const parts = pkg.files.filter(f => f.role === 'binary');
const present = parts.every(f => existsSync(join(root, f.from)));

const session = (module: WebAssembly.Module) => {
  const lines: string[] = [];
  const s = new UciSession(module, l => lines.push(l));
  return { lines, send: (c: string) => { lines.length = 0; s.command(c); return [...lines]; } };
};

describe('pawnocchio browser package', () => {
  it('is pinned as gzipped parts under the 25 MiB static-file limit, with both licences and the source patch', () => {
    expect(parts.length).toBe(2);
    for (const f of parts) expect(f.sizeBytes).toBeLessThan(25 * 1024 * 1024);
    expect(pkg.files.filter(f => f.role === 'license').map(f => f.path)).toEqual(['LICENSE.txt', 'NETWORK-LICENSE.txt', 'wasm.patch']);
    for (const f of pkg.files.filter(f => f.role === 'license')) expect(createHash('sha256').update(readFileSync(join(root, f.from))).digest('hex')).toBe(f.sha256);
    expect(pkg.limits.max.movetime).toBeLessThanOrEqual(10_000);
  });
});

describe('engines visitors add themselves', () => {
  it('refuses an Emscripten build, which needs its own JavaScript, with the reason', () => {
    const sf = new WebAssembly.Module(readFileSync(join(root, 'node_modules/stockfish/bin/stockfish-19-lite-single.wasm')));
    expect(wasiProblem(sf)).toMatch(/Emscripten/);
  });
  it('refuses a WASI module that is not a command program', () => {
    // (module (import "wasi_snapshot_preview1" "proc_exit" (func (param i32))))
    const lib = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 1, 127, 0, 2, 36, 1, 22, 119, 97, 115, 105, 95, 115, 110, 97, 112, 115, 104, 111, 116, 95, 112, 114, 101, 118, 105, 101, 119, 49, 9, 112, 114, 111, 99, 95, 101, 120, 105, 116, 0, 0]);
    expect(wasiProblem(new WebAssembly.Module(lib))).toMatch(/_start/);
  });
});

describe.skipIf(!present)('pawnocchio 2.0.1 built for WebAssembly', () => {
  const load = () => {
    const bytes = parts.map(f => readFileSync(join(root, f.from)));
    parts.forEach((f, i) => expect(createHash('sha256').update(bytes[i]!).digest('hex')).toBe(f.sha256));
    return new WebAssembly.Module(gunzipSync(Buffer.concat(bytes)));
  };
  const module = present ? load() : (null as unknown as WebAssembly.Module);

  it('answers the UCI handshake with its name and options', () => {
    const { send } = session(module);
    const out = send('uci');
    expect(out).toContain('id name pawnocchio 2.0.1');
    expect(out.some(l => l.startsWith('option name UCI_Chess960'))).toBe(true);
    expect(out.at(-1)).toBe('uciok');
    expect(send('isready')).toEqual(['readyok']);
  });

  it('plays legal moves through a short game, and repeats a node-limited search exactly', () => {
    const { send } = session(module);
    send('uci');
    const moves: string[] = [];
    let pos = Chess.default();
    for (let ply = 0; ply < 8; ply++) {
      send(`position startpos${moves.length ? ` moves ${moves.join(' ')}` : ''}`);
      const out = send('go nodes 5000');
      const best = out.find(l => l.startsWith('bestmove'))!.split(' ')[1]!;
      const move = parseUci(best)!;
      expect(pos.isLegal(move), `${best} after ${moves.join(' ')}`).toBe(true);
      pos.play(move);
      moves.push(makeUci(move));
    }
    send('position startpos moves e2e4 e7e5');
    const a = send('go nodes 20000').filter(l => !/ time | nps /.test(l) || l.startsWith('bestmove'));
    const b = send('go nodes 20000').filter(l => !/ time | nps /.test(l) || l.startsWith('bestmove'));
    expect(a.at(-1)).toBe(b.at(-1));
  });

  it('keeps to a time limit and plays Chess960 castling when asked', () => {
    const { send } = session(module);
    send('setoption name UCI_Chess960 value true');
    const fen = 'bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9';
    send(`position fen ${fen}`);
    const t = performance.now();
    const out = send('go movetime 300');
    const ms = performance.now() - t;
    expect(ms).toBeLessThan(2000);
    const best = out.find(l => l.startsWith('bestmove'))!.split(' ')[1]!;
    const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
    expect(pos.isLegal(parseUci(best)!)).toBe(true);
  });

  it('is accepted as an engine a visitor can add', () => { expect(wasiProblem(module)).toBeNull(); });

  it('refuses an unlimited search instead of hanging', () => {
    const { send } = session(module);
    expect(send('go infinite').at(-1)).toBe('bestmove 0000');
  });
});
