// Best-effort operating-system limits for a native engine, so that a trojaned program can do less harm.
// This is a reduction of risk, not a sandbox: the engine can still read whatever this user can read. See docs/SECURITY_MODEL.md.
import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface Confinement {
  /** The command and arguments that go in front of the engine program. Empty means no confinement. */
  argv: string[];
  /** What is in force, in words a person can read. */
  protections: string[];
}
export const NO_CONFINEMENT: Confinement = { argv: [], protections: [] };

/** Where a program is, searched in this process's PATH, as an absolute path: the engine itself runs with an empty environment. */
export function findOnPath(name: string, path = process.env.PATH ?? ''): string | null {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try { accessSync(candidate, constants.X_OK); return candidate; } catch { /* try the next folder */ }
  }
  return null;
}

/**
 * Linux only. A new user and network namespace leaves the engine with no network at all (not even a working loopback), and
 * prlimit stops it writing files, creating core dumps or holding many files open. An engine needs none of those to answer UCI.
 * The result is probed by really starting a program under it, because user namespaces are switched off on some systems.
 */
export function detectConfinement(): { confinement: Confinement; unavailable: string } {
  if (process.platform !== 'linux') return { confinement: NO_CONFINEMENT, unavailable: `Confinement is only built for Linux, and this is ${process.platform}.` };
  const unshare = findOnPath('unshare'), prlimit = findOnPath('prlimit'), probe = findOnPath('true');
  if (!unshare) return { confinement: NO_CONFINEMENT, unavailable: 'The "unshare" program (util-linux) was not found.' };
  if (!prlimit) return { confinement: NO_CONFINEMENT, unavailable: 'The "prlimit" program (util-linux) was not found.' };
  if (!probe) return { confinement: NO_CONFINEMENT, unavailable: 'The "true" program was not found to test the confinement with.' };
  const argv = [unshare, '--user', '--map-root-user', '--net', '--', prlimit, '--core=0', '--nofile=128', '--'];
  const ran = spawnSync(argv[0]!, [...argv.slice(1), probe], { env: {}, timeout: 5000, encoding: 'utf8' });
  if (ran.status !== 0) {
    const why = (ran.stderr || ran.error?.message || `exit ${ran.status}`).replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 160);
    return { confinement: NO_CONFINEMENT, unavailable: `This system does not allow it (${why}). User namespaces may be switched off.` };
  }
  return { confinement: { argv, protections: ['no network access', 'no core dumps', 'at most 128 open files'] }, unavailable: '' };
}
