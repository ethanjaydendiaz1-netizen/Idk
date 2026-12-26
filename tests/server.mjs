// Starts the real built worker on a fresh local D1 database.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const SECRET = 'test-admin-secret-0123456789abcdef';
const wrangler = resolve('node_modules/.bin/wrangler');
/** With UCRN_UPLOAD=1 the folder for Cloudflare's uploader is tested instead (npm run build:upload), as a Pages project. It makes its own tables. */
const UPLOAD = process.env.UCRN_UPLOAD === '1';
const DATABASE = '00000000-0000-0000-0000-000000000000';
const env = { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' };

export function newState() { return mkdtempSync(join(tmpdir(), 'ucrn-')); }
export const migrate = dir => UPLOAD ? null : execFileSync(wrangler, ['d1', 'migrations', 'apply', 'ucrn', '--local', '--persist-to', dir], { env, stdio: 'pipe' });
export const sql = (dir, command) => JSON.parse(execFileSync(wrangler, ['d1', 'execute', 'ucrn', '--local', '--persist-to', dir, '--json', '--command', command], { env, stdio: 'pipe' }).toString());

export const SECRETS = { ADMIN_SECRET: SECRET, SESSION_KEY: 'test-session-key-0123456789abcdef' };
/** Stops a server and waits for it to exit. */
function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise(r => child.once('exit', r));
  try { process.kill(-child.pid, 'SIGTERM'); } catch { return Promise.resolve(); }
  const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 5_000);
  return exited.finally(() => clearTimeout(timer));
}

/** Local scheduled events are addressed by worker name, so each server has its own registry and never receives another's. */
export async function start(dir, port, vars = SECRETS, extra = []) {
  if (UPLOAD) return startUpload(dir, port, vars, true, extra);
  const args = ['dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir, '--inspector-port', String(port + 1000), ...extra];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  return run(dir, port, args, process.cwd());
}
/** Starts the folder made for Cloudflare's uploader. Without `database`, no database is connected. */
export async function startUpload(dir, port, vars = SECRETS, database = true, extra = [], date = '2026-11-01') {
  const args = ['pages', 'dev', resolve('dist/ucrn-upload'), '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir, '--inspector-port', String(port + 1000), '--compatibility-date', date, ...(database ? ['--d1', `DB=${DATABASE}`] : []), ...extra];
  for (const [k, v] of Object.entries(vars)) args.push('--binding', `${k}=${v}`);
  // Away from the repository, whose own configuration file is for the other way of deploying.
  return run(dir, port, args, dir);
}
async function run(dir, port, args, cwd) {
  const child = spawn(wrangler, args, { cwd, env: { ...env, WRANGLER_REGISTRY_PATH: join(dir, 'registry') }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => (log += d)); child.stderr.on('data', d => (log += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    try { await fetch(`${url}/api/health`); return { url, logs: () => log, stop: () => stop(child) }; }
    catch { await new Promise(r => setTimeout(r, 200)); }
  }
  throw new Error(`server did not start:\n${log}`);
}
export const remove = dir => rmSync(dir, { recursive: true, force: true });
