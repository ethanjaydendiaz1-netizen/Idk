// Shared helpers: an administrator and raw protocol workers talking to a running server.
import { RELEASE_PACKAGES } from '../src/shared/release.ts';
import { canonicalJson, sha256Hex } from '../src/shared/canonical.ts';
// @ts-expect-error plain JS helper
import { SECRET } from './server.mjs';

export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const files = RELEASE_PACKAGES[0]!.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 }));

export async function admin(url: string) {
  let cookie = '';
  async function call(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
    const res = await fetch(`${url}/api${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: url, cookie, 'idempotency-key': crypto.randomUUID(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return { status: res.status, body: (await res.json()) as any };
  }
  await call('/admin/session', { secret: SECRET });

  /** Registers the shipped engine and approves it, with a stand-in self-test report. */
  async function approvedBuild(label: string, repeatable: 'exact' | 'no' = 'exact') {
    const found = (await call('/engines?limit=100')).body.items[0];
    const engineId = found?.id ?? (await call('/engines', { name: 'Stockfish', category: 'nnue', license: 'GPL-3.0' })).body.id;
    const buildId = (await call(`/engines/${engineId}/versions`, { version: '19', build: { label, environment: 'browser_wasm', platforms: 'web', provenance: 'npm', status: 'registered', files } })).body.buildId as string;
    const r = await call(`/builds/${buildId}/approve`, { idName: 'Stockfish 19 Lite WASM', uciOptions: ['MultiPV'], capabilities: { multipv: true, searchmoves: true, wdl: true, limits: ['nodes'], repeatable } });
    if (r.status !== 'approved' && r.body.status !== 'approved') throw new Error(JSON.stringify(r.body));
    return buildId;
  }
  async function experiment(buildId: string, o: { positions?: string[]; replicas?: number; multipv?: number; nodes?: number; start?: boolean } = {}) {
    const made = await call('/experiments', { kind: 'analysis', name: 'test', engines: [{ buildId, limit: { type: 'nodes', value: o.nodes ?? 20_000 } }],
      positions: o.positions ?? [START], replicas: o.replicas ?? 1, multipv: o.multipv ?? 1 });
    const id = made.body.id as string;
    if (o.start !== false) { const s = await call(`/experiments/${id}/start`, undefined, 'POST'); if (s.status !== 200) throw new Error(JSON.stringify(s.body)); }
    return id;
  }
  const results = async (id: string) => (await call(`/experiments/${id}/results`)).body;
  const status = async (id: string) => (await call(`/experiments/${id}`)).body.status as string;
  return { call, approvedBuild, experiment, results, status };
}

export const goodOutput = (move = 'e2e4', cp = 20) => ({ bestMove: move, completion: 'complete' as const, rawLines: [`info depth 1 multipv 1 score cp ${cp} nodes 100 pv ${move}`, `bestmove ${move}`] });

export async function protocolWorker(url: string, buildId: string, extra: Record<string, unknown> = {}) {
  let token = '';
  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${url}/api/workers/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
    return { status: res.status, body: (await res.json()) as any };
  }
  const reg = await post('register', { kind: 'desktop', buildsSupported: [buildId], crossOriginIsolated: false, threads: 1, ...extra });
  if (reg.status !== 201) throw new Error(JSON.stringify(reg.body));
  token = reg.body.token;
  const id = reg.body.workerId as string;
  const claim = async () => (await post('claim', { buildsSupported: [buildId] })).body;
  async function submitBody(c: any, output: unknown = goodOutput()) {
    return { jobId: c.job.id, leaseId: c.lease.id, payloadHash: c.job.payloadHash, outputHash: await sha256Hex(canonicalJson(output)), output, environment: { userAgentFamily: 'test', threads: 1, wallMs: 5 } };
  }
  const submit = async (c: any, output?: unknown, over: object = {}) => post(`${id}/submit`, { ...(await submitBody(c, output)), ...over }, { 'x-lease-token': c.lease.token });
  const progress = (c: any) => post(`${id}/progress`, { jobId: c.job.id, leaseId: c.lease.id, state: 'running' }, { 'x-lease-token': c.lease.token });
  const release = (c: any, reason: string) => post(`${id}/release`, { jobId: c.job.id, leaseId: c.lease.id, reason }, { 'x-lease-token': c.lease.token });
  return { id, get token() { return token; }, set token(v: string) { token = v; }, post, claim, submit, submitBody, progress, release };
}
