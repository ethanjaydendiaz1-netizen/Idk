// Best-effort operating-system limits for a native engine, so that a trojaned program can do less harm.
// This is a reduction of risk, not a sandbox: the engine can still read whatever this user can read. See docs/SECURITY_MODEL.md.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readlinkSync } from 'node:fs';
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

/**
 * A real sandbox, for code nobody has vetted line by line: community patches. Linux with bubblewrap ("bwrap") only.
 * Inside it a program sees the system's programs and libraries read-only, an empty /tmp, and only the folders named here; not
 * your home folder or any other file of yours. It has no network, no other processes, and dies with this worker. Nothing is
 * weakened if bwrap is missing or refused: patches are then not taken at all.
 */
export interface Sandbox {
  /** The command and arguments that run `argv` in the sandbox, with `rw` folders writable and `ro` folders readable. */
  wrap(o: { rw?: string[]; ro?: string[]; cwd: string; env?: Record<string, string> }): string[];
  protections: string[];
}

export function detectSandbox(): { sandbox: Sandbox | null; unavailable: string } {
  if (process.platform !== 'linux') return { sandbox: null, unavailable: `Community patches run only on Linux, and this is ${process.platform}.` };
  const bwrap = findOnPath('bwrap');
  if (!bwrap) return { sandbox: null, unavailable: 'bubblewrap ("bwrap") was not found. Install it (for example "apt install bubblewrap") to test community patches.' };
  // System folders, read-only; merged-/usr systems have symlinks here, which are recreated as symlinks.
  const system: string[] = [];
  for (const p of ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc/alternatives', '/etc/ld.so.cache', '/etc/ld.so.conf', '/etc/ld.so.conf.d']) {
    let link: string | null = null;
    try { link = readlinkSync(p); } catch { /* not a symlink, or missing */ }
    if (link) system.push('--symlink', link, p);
    else if (existsSync(p)) system.push('--ro-bind', p, p);
  }
  const prlimit = findOnPath('prlimit');
  const sandbox: Sandbox = {
    wrap: ({ rw = [], ro = [], cwd, env = {} }) => [bwrap, '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
      '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin', '--setenv', 'HOME', '/tmp', ...Object.entries(env).flatMap(([k, v]) => ['--setenv', k, v]),
      ...system, '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
      ...ro.flatMap(d => ['--ro-bind', d, d]), ...rw.flatMap(d => ['--bind', d, d]), '--chdir', cwd,
      '--', ...(prlimit ? [prlimit, '--core=0', '--nofile=256', '--'] : [])],
    protections: ['no network', 'no access to your files (only system programs, read-only)', 'no other processes', ...(prlimit ? ['no core dumps'] : [])],
  };
  const probe = sandbox.wrap({ cwd: '/' });
  const ran = spawnSync(probe[0]!, [...probe.slice(1), 'true'], { env: {}, timeout: 10_000, encoding: 'utf8' });
  if (ran.status !== 0) {
    const why = (ran.stderr || ran.error?.message || `exit ${ran.status}`).replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 160);
    return { sandbox: null, unavailable: `bubblewrap could not start a sandbox here (${why}). User namespaces may be switched off.` };
  }
  return { sandbox, unavailable: '' };
}
