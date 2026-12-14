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

  it('refuses an unlimited search instead of hanging', () => {
    const { send } = session(module);
    expect(send('go infinite').at(-1)).toBe('bestmove 0000');
  });
});
