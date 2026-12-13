// Training from server games: a match is played on a real local server by scripted protocol workers (tests/forced-games.ts),
// then `import-server` fetches its games, rebuilds and re-validates every one, and `extract --allow-unscored` turns them into
// positions for a teacher to label. A game the server reports with a result its moves do not give is refused.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commands } from '../src/train/commands.ts';
import { readGames } from '../src/train/match.ts';
import { admin, protocolWorker } from './client.ts';
import { forcedGames } from './forced-games.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, start } from './server.mjs';

let dir: string, srv: any, out: string, tmp: string, exp = '', fake: Server;
const forced = forcedGames(6);
const byFen = new Map(forced.map(f => [f.fen, f]));
const quiet = async (fn: () => Promise<void>) => { const log = console.log; let said = ''; console.log = (s: string) => { said += s; }; try { await fn(); } finally { console.log = log; } return said; };

beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8965, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  tmp = mkdtempSync(join(tmpdir(), 'ucrn-import-')); out = join(tmp, 'games.jsonl');
  const a = await admin(srv.url);
  const b = await a.approvedBuild('one'), c = await a.approvedBuild('two');
  exp = (await a.call('/experiments', { kind: 'match', name: 'For training', games: 12, seed: 3, positions: forced.map(f => f.fen),
    engines: [b, c].map(buildId => ({ buildId, limit: { type: 'nodes', value: 1000 } })) })).body.id;
  expect((await a.call(`/experiments/${exp}/start`, undefined, 'POST')).status).toBe(200);
  const w = await protocolWorker(srv.url, b, { buildsSupported: [b, c] });
  for (;;) {
    const job = (await w.post('claim', { buildsSupported: [b, c], jobTypes: ['game'] })).body;
    if (!job.job) break;
    const f = byFen.get(job.job.payload.startFen)!;
    expect((await w.submit(job, { completion: 'complete', moves: job.job.payload.whiteSlot === 0 ? [f.mate] : [...f.blunder] })).body.status).toBe('accepted');
  }
  // A server that lies: the same games, with one result flipped.
  const real = await (await fetch(`${srv.url}/api/experiments/${exp}/games`)).json() as any;
  const detail = await (await fetch(`${srv.url}/api/experiments/${exp}`)).text();
  real.items[0].result = real.items[0].result === '1-0' ? '0-1' : '1-0';
  fake = createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(req.url?.endsWith('/games') ? JSON.stringify(real) : detail)).listen(8966, '127.0.0.1');
}, 120_000);
afterAll(async () => { await srv?.stop(); fake?.close(); remove(dir); if (tmp) rmSync(tmp, { recursive: true, force: true }); });

describe('import-server', () => {
  it('imports every game, checked again here, and skips games it already has', async () => {
    const said = await quiet(() => commands['import-server']!.run(['--server', srv.url, '--experiment', exp, '--out', out]));
    expect(JSON.parse(said)).toMatchObject({ added: 12, refused: 0, alreadyPresent: 0 });
    const { games, invalid } = readGames(out);
    expect(invalid).toEqual([]);
    expect(games).toHaveLength(12);
    expect(games[0]!.run).toBe(`server:${new URL(srv.url).host}:${exp}`);
    expect(games.every(g => g.plies.every(p => p.cp === null))).toBe(true);
    const again = await quiet(() => commands['import-server']!.run(['--server', srv.url, '--experiment', exp, '--out', out]));
    expect(JSON.parse(again)).toMatchObject({ added: 0, alreadyPresent: 12 });
  });

  it('refuses a game whose result does not follow from its moves', async () => {
    const other = join(tmp, 'lied.jsonl');
    const said = await quiet(() => commands['import-server']!.run(['--server', 'http://127.0.0.1:8966', '--experiment', exp, '--out', other]));
    expect(JSON.parse(said)).toMatchObject({ added: 11, refused: 1 });
  });

  it('extracts unscored positions only when asked', async () => {
    const p1 = join(tmp, 'p1.jsonl'), p2 = join(tmp, 'p2.jsonl');
    const strict = JSON.parse(await quiet(() => commands.extract!.run(['--games', out, '--out', p1, '--skip-plies', '0', '--all-moves'])));
    expect(readFileSync(p1, 'utf8').trim()).toBe('');
    expect(strict.skippedScore).toBeGreaterThan(0);
    await quiet(() => commands.extract!.run(['--games', out, '--out', p2, '--skip-plies', '0', '--all-moves', '--allow-unscored']));
    const lines = readFileSync(p2, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every(l => l.gameCp === null)).toBe(true);
  });
});
