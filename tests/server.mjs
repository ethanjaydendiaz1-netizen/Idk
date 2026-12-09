// Starts the real built worker on a fresh local D1 database.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SECRET = 'test-admin-secret-0123456789abcdef';
const wrangler = 'node_modules/.bin/wrangler';
const env = { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' };

export function newState() { return mkdtempSync(join(tmpdir(), 'ucrn-')); }
export const migrate = dir => execFileSync(wrangler, ['d1', 'migrations', 'apply', 'ucrn', '--local', '--persist-to', dir], { env, stdio: 'pipe' });
export const sql = (dir, command) => JSON.parse(execFileSync(wrangler, ['d1', 'execute', 'ucrn', '--local', '--persist-to', dir, '--json', '--command', command], { env, stdio: 'pipe' }).toString());

export const SECRETS = { ADMIN_SECRET: SECRET, SESSION_KEY: 'test-session-key-0123456789abcdef' };
export async function start(dir, port, vars = SECRETS, extra = []) {
  const args = ['dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir, '--inspector-port', String(port + 1000), ...extra];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  const child = spawn(wrangler, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => (log += d)); child.stderr.on('data', d => (log += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    try { await fetch(`${url}/api/health`); return { url, logs: () => log, stop: () => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} } }; }
    catch { await new Promise(r => setTimeout(r, 200)); }
  }
  throw new Error(`server did not start:\n${log}`);
}
export const remove = dir => rmSync(dir, { recursive: true, force: true });
