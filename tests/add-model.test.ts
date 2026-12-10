// scripts/add-model.mjs: checks a .glb and its licence, guesses which object is which piece, and records it for the 3D board.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guessPieces, readGlb } from '../scripts/add-model.mjs';
import { makeGlb } from './glb-fixture.mjs';

const run = (args: string[]): Promise<{ code: number; out: string }> => new Promise(res =>
  execFile('node', ['scripts/add-model.mjs', ...args], (e, so, se) => res({ code: e ? (e as any).code ?? 1 : 0, out: so + se })));
const ok = ['--id', 'test-set', '--name', 'Test set', '--author', 'Tester', '--license', 'CC-BY-4.0', '--license-url', 'https://creativecommons.org/licenses/by/4.0/', '--source', 'https://example.org/model'];

describe('add-model', () => {
  it('reads a glTF binary and refuses what the site cannot serve or decode', () => {
    expect(readGlb(makeGlb()).nodes).toHaveLength(7);
    expect(() => readGlb(Buffer.from('not a model at all, just text'))).toThrow(/not a .glb/);
    expect(() => readGlb(makeGlb({ extraJson: { images: [{ uri: 'https://example.org/tex.png' }] } }))).toThrow(/outside file/);
    expect(() => readGlb(makeGlb({ extraJson: { extensionsRequired: ['KHR_draco_mesh_compression'] } }))).toThrow(/without compression/);
    const cut = makeGlb(); expect(() => readGlb(cut.subarray(0, cut.length - 4))).toThrow(/cut short/);
  });
  it('guesses pieces from object names in several naming styles', () => {
    expect(guessPieces(readGlb(makeGlb())).pieces).toEqual({ wK: 'King_White', wQ: 'Queen_White', wR: 'Rook_White', wB: 'Bishop_White', wN: 'Knight_White', wP: 'Pawn_White' });
    const two = makeGlb({ names: ['Koenig weiss', 'black_queen', 'Castle.001', 'Bishop_B', 'Horse_light', 'Pawn_dark.003'] });
    expect(guessPieces(readGlb(two)).pieces).toEqual({ wK: 'Koenig weiss', bQ: 'black_queen', wR: 'Castle.001', bB: 'Bishop_B', wN: 'Horse_light', bP: 'Pawn_dark.003' });
  });
  it('records the file, its hash and the mapping; refuses licences that forbid serving it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ucrn-model-')), file = join(root, 'in.glb'), glb = makeGlb();
    writeFileSync(file, glb);
    expect((await run([file, ...ok.slice(0, 6), '--license', 'CC-BY-NC-4.0', '--license-url', 'https://x.org', '--source', 'https://x.org', '--root', root])).out).toMatch(/--license must be one of/);
    const r = await run([file, ...ok, '--turn', '90', '--root', root]);
    expect(r.code, r.out).toBe(0);
    const m = JSON.parse(readFileSync(join(root, 'assets/models/manifest.json'), 'utf8'));
    expect(m[0]).toMatchObject({ id: 'test-set', file: 'test-set.glb', license: 'CC-BY-4.0', turn: 90, bytes: glb.length, sha256: createHash('sha256').update(glb).digest('hex') });
    expect(existsSync(join(root, 'assets/models/test-set.glb'))).toBe(true);
    expect((await run([file, '--list'])).out).toContain('Knight_White');
    rmSync(root, { recursive: true, force: true });
  });
});
