// Runs a shipped engine as a child process. Only files pinned in this program's own release list can run:
// the server names files and hashes, but never supplies the code.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { UciEngine, type Transport } from '../engine/uci-engine.ts';
import { sha256Hex } from '../shared/canonical.ts';
import { matchPackage } from '../shared/release.ts';

export async function loadNodeEngine(files: { path: string; sha256: string; size: number }[], enginesDir: string): Promise<UciEngine> {
  const pkg = matchPackage(files.map(f => ({ path: f.path, sha256: f.sha256, sizeBytes: f.size })));
  if (!pkg) throw new Error('This build is not one of the engines shipped with this worker.');
  if (!pkg.cli) throw new Error(`${pkg.engine.name} runs in a browser only, not in the command-line worker.`);
  const dir = await mkdtemp(join(tmpdir(), 'ucrn-engine-'));
  const clean = () => { rm(dir, { recursive: true, force: true }).catch(() => {}); };
  try {
    // Copy exactly the bytes that were checked, so a later change to the source folder cannot alter what runs.
    for (const f of pkg.files.filter(f => f.role !== 'license')) {
      const bytes = await readFile(join(enginesDir, pkg.id, f.path));
      if (bytes.length !== f.sizeBytes || await sha256Hex(bytes) !== f.sha256) throw new Error(`Engine file ${f.path} does not match its pinned hash. It was not run.`);
      await writeFile(join(dir, f.path), bytes);
    }
    const child = spawn(process.execPath, [join(dir, pkg.files.find(f => f.role === 'loader')!.path)], { stdio: ['pipe', 'pipe', 'ignore'] });
    let closing = false;
    const kill = () => { child.kill('SIGKILL'); };
    process.once('exit', kill);
    const transport: Transport = {
      post: command => { child.stdin.write(`${command}\n`); },
      listen(onLine, onFail) {
        createInterface({ input: child.stdout }).on('line', onLine);
        child.stdin.on('error', () => {}); // reported by "exit" below
        child.on('error', e => onFail(`The engine could not start: ${e.message}`));
        child.on('exit', code => { if (!closing) onFail(`The engine process ended (code ${code}).`); });
      },
      terminate: () => { closing = true; process.removeListener('exit', kill); child.once('close', clean); kill(); },
    };
    const engine = new UciEngine(transport);
    try { await engine.init(); } catch (e) { engine.dispose(); throw e; }
    return engine;
  } catch (e) { clean(); throw e; }
}
