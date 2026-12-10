// Command-line worker. Computes jobs for one UCRN server on this machine, with the shipped engines and with native engine binaries you point it at.
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runContributor, type WorkerEvent } from '../engine/contributor.ts';
import { selfTest } from '../engine/selftest.ts';
import { matchPackage } from '../shared/release.ts';
import { DEFAULT_RESOURCES, RESOURCE_MAX } from '../shared/resources.ts';
import { detectConfinement, NO_CONFINEMENT } from './confine.ts';
import { loadNodeEngine } from './node-engine.ts';
import { matches, NATIVE_OPTIONS, readBinary, startNative, type LocalBinary, type RegisteredNative } from './native-engine.ts';

const HELP = `UCRN command-line worker

  node dist/reference-worker.mjs --server https://your-ucrn.example [options]

  --server URL        the UCRN site to work for (https, or http on localhost)
  --native FILE       an engine program on this computer to work with (repeat up to 5 times).
                      It runs only if it is exactly a build the site's administrator registered and approved.
  --hash FILE         print the SHA-256 and size of a file, for registering it, and exit
  --slots N           compute N jobs at once, each with its own engine process (default 1, at most 8).
  --credit-name NAME  public name to credit this worker's games under (optional; 2 to 32 letters, digits, spaces, . _ -).
                      One worker to the server however many slots it has. Match it to your CPU cores, and mind the memory:
                      each slot holds its engines' hash (a game needs two engines).
  --max-threads N     let one search use up to N threads (default 1, at most 8). Only experiments that ask for more will use it.
  --max-hash MB       let one search use up to MB of hash memory (default 16, at most 1024).
  --no-confine        do not limit native engines (by default, on Linux where it works, they get no network access)
  --require-confinement  refuse to run a native engine if it cannot be confined on this computer
  --drain             exit when there is no job left, instead of waiting
  --max-jobs N        exit after N jobs
  --engines DIR       folder holding the shipped engines (default: ../public/engines)

  Administrators approving a native build, on a computer with that engine:
  UCRN_ADMIN_SECRET=... node dist/reference-worker.mjs --server URL --native FILE --approve-build BUILD_ID

Native engines run with one thread and a 16 MB hash unless an experiment asks for more and you allowed it above, with
no arguments and an empty environment, from a private copy of the file that was checked. Where this computer allows it (Linux with
user namespaces) they also run with no network access. That lowers the harm a bad program can do but is not a sandbox: it can
still read and write what you can. Get engines from their official source.
Ctrl+C stops the worker and returns the current job.`;

const MAX_SLOTS = 8;
function fail(message: string): never { console.error(message); process.exit(1); }

interface BuildItem { id: string; status: string; engine: string; version: string; label: string; environment: string; native: RegisteredNative | null; runtime: { files: { path: string; sha256: string; sizeBytes: number }[] } | null }

async function adminCookie(origin: string, secret: string): Promise<string> {
  const res = await fetch(`${origin}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ secret }) });
  if (!res.ok) fail(`The administrator sign-in was refused (${res.status}). Check UCRN_ADMIN_SECRET.`);
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

async function main() {
  const { values } = parseArgs({ options: { server: { type: 'string' }, native: { type: 'string', multiple: true }, hash: { type: 'string' }, 'approve-build': { type: 'string' }, drain: { type: 'boolean' }, 'max-jobs': { type: 'string' }, slots: { type: 'string' }, 'max-threads': { type: 'string' }, 'max-hash': { type: 'string' }, 'credit-name': { type: 'string' }, 'no-confine': { type: 'boolean' }, 'require-confinement': { type: 'boolean' }, engines: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.hash) {
    const b = await readBinary(values.hash, false).catch(e => fail(e.message));
    console.log(JSON.stringify({ path: 'engine', role: 'binary', sizeBytes: b.sizeBytes, sha256: b.sha256 }, null, 2));
    return;
  }
  if (values.help || !values.server) { console.log(HELP); process.exit(values.help ? 0 : 1); }
  const url = new URL(values.server);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) fail('Use an https address. Plain http is allowed only for localhost.');
  const maxJobs = values['max-jobs'] === undefined ? undefined : Number(values['max-jobs']);
  if (maxJobs !== undefined && !(Number.isInteger(maxJobs) && maxJobs > 0)) fail('--max-jobs must be a positive whole number.');
  if ((values.native?.length ?? 0) > 5) fail('At most 5 --native files.');
  const whole = (name: string, raw: string | undefined, fallback: number, min: number, max: number) => {
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!(Number.isInteger(n) && n >= min && n <= max)) fail(`--${name} must be a whole number from ${min} to ${max}.`);
    return n;
  };
  const slots = whole('slots', values.slots, 1, 1, MAX_SLOTS);
  const maxThreads = whole('max-threads', values['max-threads'], DEFAULT_RESOURCES.threads, 1, RESOURCE_MAX.threads);
  const maxHashMb = whole('max-hash', values['max-hash'], DEFAULT_RESOURCES.hashMb, DEFAULT_RESOURCES.hashMb, RESOURCE_MAX.hashMb);
  const enginesDir = values.engines ? resolve(values.engines) : resolve(dirname(fileURLToPath(import.meta.url)), '../public/engines');
  if (values.engines && !existsSync(enginesDir)) fail(`No engines folder at ${enginesDir}.`);

  const res = await fetch(`${url.origin}/api/builds`).catch(e => fail(`Could not reach ${url.origin}: ${e.cause?.message ?? e.message}`));
  if (!res.ok) fail(`The server answered ${res.status} to /api/builds.`);
  const { items } = await res.json() as { items: BuildItem[] };

  // The files you named, read once, and which registered builds each one is.
  const local: LocalBinary[] = [];
  for (const path of values.native ?? []) local.push(await readBinary(path).catch(e => fail(e.message)));
  const nativeBuilds = new Map<string, LocalBinary>(); // build id -> the verified local file
  for (const bin of local) {
    const found = items.filter(b => b.environment === 'native' && b.status === 'approved' && matches(bin, b.native));
    if (!found.length && !values['approve-build']) {
      console.error(`${bin.path} (SHA-256 ${bin.sha256}) is not an approved native build on ${url.origin}, so it will not run. Ask the administrator to register it.`);
      bin.dispose(); // nothing will run it, so its private copy goes now
    }
    for (const b of found) nativeBuilds.set(b.id, bin);
  }
  // Limits on native engines, found once and shown, so nobody is left thinking an engine is confined when it is not.
  let confinement = NO_CONFINEMENT;
  if (local.length && !values['no-confine']) {
    const found = detectConfinement();
    confinement = found.confinement;
    if (!confinement.argv.length) {
      if (values['require-confinement']) fail(`--require-confinement was given, but native engines cannot be confined here. ${found.unavailable}`);
      console.error(`Native engines will NOT be confined on this computer. ${found.unavailable}`);
    } else console.log(`Native engines run confined: ${confinement.protections.join(', ')}.`);
  } else if (local.length) {
    if (values['require-confinement']) fail('--no-confine and --require-confinement cannot be used together.');
    console.error('Native engines will NOT be confined, because --no-confine was given.');
  }

  if (values['approve-build']) {
    const id = values['approve-build'];
    const secret = process.env.UCRN_ADMIN_SECRET;
    if (!secret) fail('Set UCRN_ADMIN_SECRET to approve a build.');
    const build = items.find(b => b.id === id);
    if (!build || build.environment !== 'native') fail('That is not a registered native build on this server.');
    if (build.status === 'revoked') fail('That build has been revoked.');
    const bin = local.find(b => matches(b, build.native));
    if (!bin) fail(`None of the files you named is that build. It expects SHA-256 ${build.native?.sha256} and ${build.native?.sizeBytes} bytes.`);
    const engine = await startNative(bin, NATIVE_OPTIONS, confinement);
    try {
      const report = await selfTest(engine, step => console.log(`  ${step}…`));
      const cookie = await adminCookie(url.origin, secret);
      const done = await fetch(`${url.origin}/api/builds/${id}/approve`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url.origin, cookie, 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify(report) });
      const body = await done.json().catch(() => null) as any;
      if (!done.ok) fail(`The server refused the approval: ${body?.error?.message ?? done.status}`);
      console.log(`Approved ${build.engine} ${build.version} (${build.label}) as "${report.idName}". Repeat search: ${report.capabilities.repeatable === 'exact' ? 'identical' : 'differed'}.`);
    } finally { engine.dispose(); }
    return;
  }

  const shipped = existsSync(enginesDir) ? items.filter(b => b.status === 'approved' && b.runtime && matchPackage(b.runtime.files)?.cli) : [];
  const runnable = [...shipped, ...items.filter(b => nativeBuilds.has(b.id))];
  if (!runnable.length) fail('That server has no approved build that this worker can run here. Nothing to do.');
  console.log(`Working for ${url.origin} with ${runnable.map(b => `${b.engine} ${b.version} (${b.label})`).join(', ')}${slots > 1 ? `, ${slots} jobs at once` : ''}${maxThreads > 1 || maxHashMb > DEFAULT_RESOURCES.hashMb ? `, up to ${maxThreads} thread(s) and ${maxHashMb} MB hash per search` : ''}. Press Ctrl+C to stop.`);

  const stop = new AbortController();
  process.on('SIGINT', () => { if (stop.signal.aborted) process.exit(130); console.log('Stopping…'); stop.abort(); });
  process.on('SIGTERM', () => stop.abort());

  const say: Record<WorkerEvent['type'], (e: any) => string> = {
    registered: e => `registered as ${e.workerId}`,
    idle: e => `no work; checking again in ${Math.round(e.waitMs / 1000)} s`,
    claimed: e => `${e.jobId}: searching ${e.fen}`,
    accepted: e => `${e.jobId}: accepted, ${e.summary}`,
    moved: () => '',
    rejected: e => `${e.jobId}: rejected, ${e.reason}`,
    released: e => `${e.jobId}: returned (${e.reason}${e.detail ? `: ${e.detail}` : ''})`,
    abandoned: e => `${e.jobId}: not submitted, ${e.why}`,
    problem: e => e.message,
    resting: e => `resting ${Math.round(e.waitMs / 1000)} s`,
  };
  const totals = await runContributor({
    server: url.origin, kind: 'desktop', buildIds: runnable.map(b => b.id).slice(0, 20),
    ...(values['credit-name'] ? { creditName: values['credit-name'] } : {}),
    // A native build runs only from the local file whose hash it names; anything else goes through the shipped-engine check.
    loadEngine: build => {
      const bin = nativeBuilds.get(build.id);
      if (bin) return startNative(bin, NATIVE_OPTIONS, confinement);
      return loadNodeEngine(build.files, enginesDir);
    },
    slots, capacity: { maxThreads, maxHashMb },
    environment: { userAgentFamily: `ucrn-cli node ${process.versions.node.split('.')[0]}${nativeBuilds.size ? ' native' : ''}`, threads: maxThreads, crossOriginIsolated: false },
    signal: stop.signal, drain: values.drain, maxJobs,
    onEvent: e => { const line = say[e.type](e); if (line) console.log(line); },
  });
  console.log(`Done. ${totals.accepted} accepted, ${totals.rejected} rejected.`);
  for (const bin of local) bin.dispose();
}

main().catch(e => fail(`Stopped: ${e.message}`));
