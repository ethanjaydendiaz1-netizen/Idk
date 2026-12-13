// Datasets through the real server and a local D1.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, goodOutput, protocolWorker, START } from './client.ts';
// @ts-expect-error plain JS helper
import { migrate, newState, remove, SECRETS, sql, start } from './server.mjs';

let dir: string, srv: any, a: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => {
  dir = newState(); migrate(dir);
  srv = await start(dir, 8890, { ...SECRETS, ENVIRONMENT: 'development', REGISTER_PER_MINUTE: '1000' });
  a = await admin(srv.url);
}, 90_000);
afterAll(async () => { await srv?.stop(); remove(dir); });

const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
const AFTER_E4_LATE = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 9 30';
const AFTER_D4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1';
const make = async (o: Partial<{ name: string; license: string; redistributable: boolean }> = {}) =>
  (await a.call('/datasets', { name: 'set', description: '', source: 'test', license: 'CC0-1.0', redistributable: true, ...o })).body.id as string;
const put = (id: string, fens: string[]) => a.call(`/datasets/${id}/positions`, { fens });
const raw = (path: string) => fetch(`${srv.url}/api${path}`);
async function fullExport(id: string) {
  let text = '', offset = '0', checksum = '', pages = 0;
  while (offset !== '') {
    const r = await raw(`/datasets/${id}/export?offset=${offset}`);
    expect(r.status).toBe(200);
    text += await r.text(); checksum = r.headers.get('x-dataset-checksum')!; offset = r.headers.get('x-next-offset')!; pages++;
  }
  return { text, checksum, pages };
}
// Each sql() starts a wrangler process (about 2 s here), so both counts are read in one.
const counts = () => { const r = sql(dir, 'SELECT (SELECT COUNT(*) FROM positions) positions, (SELECT COUNT(*) FROM dataset_items) items')[0].results[0]; return { positions: r.positions, items: r.items }; };

describe('importing positions', () => {
  it('stores each position once; importing the same list again adds nothing', async () => {
    const id = await make();
    const first = await put(id, [START, AFTER_E4, AFTER_E4_LATE, AFTER_D4]);
    expect(first.body).toEqual({ received: 4, added: 3, duplicates: 1, newToRegistry: 3 }); // the two e4 lines are one position
    const before = counts();
    const again = await put(id, [AFTER_D4, START, AFTER_E4]);
    expect(again.body).toEqual({ received: 3, added: 0, duplicates: 3, newToRegistry: 0 });
    expect(counts()).toEqual(before);
    expect((await a.call(`/datasets/${id}`)).body.positionCount).toBe(3);
  });
  it('reuses a position already stored for another dataset', async () => {
    const other = await make();
    const r = await put(other, [START, 'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1']);
    expect(r.body).toMatchObject({ added: 2, newToRegistry: 1 });
  });
  it('rejects the whole import when any line is not a legal position, and names the line', async () => {
    const id = await make();
    const r = await put(id, [START, 'nonsense', '8/8/8/8/8/8/8/8 w - - 0 1']);
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/Position 2.*valid FEN/);
    expect((await a.call(`/datasets/${id}`)).body.positionCount).toBe(0);
  });
  it('refuses writes without an administrator session, and unknown datasets', async () => {
    const id = await make();
    const anon = (path: string, body: unknown) => fetch(`${srv.url}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.url, 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify(body) });
    expect((await anon('/datasets', { name: 'x', source: 's', license: 'l', redistributable: true })).status).toBe(401);
    expect((await anon(`/datasets/${id}/positions`, { fens: [START] })).status).toBe(401);
    expect((await anon(`/datasets/${id}/freeze`, {})).status).toBe(401);
    expect((await a.call('/datasets/ds_00000000', undefined)).status).toBe(404);
  });
  it('requires a licence and an explicit redistribution answer', async () => {
    expect((await a.call('/datasets', { name: 'x', source: 's', redistributable: true })).status).toBe(422);
    expect((await a.call('/datasets', { name: 'x', source: 's', license: 'CC0-1.0' })).status).toBe(422);
  });
  it('limits what one dataset holds', async () => {
    const id = await make();
    expect((await a.call(`/datasets/${id}/positions`, { fens: [] })).status).toBe(422);
    expect((await a.call(`/datasets/${id}/positions`, { fens: Array(501).fill(START) })).status).toBe(422);
  });
});

describe('freezing and exporting', () => {
  it('exports exactly what was frozen, with a checksum that is stable and can be recomputed', async () => {
    const id = await make();
    await put(id, [START, AFTER_E4, AFTER_D4]);
    expect((await raw(`/datasets/${id}/export`)).status).toBe(409); // not frozen yet
    const frozen = (await a.call(`/datasets/${id}/freeze`, {})).body;
    expect(frozen).toMatchObject({ frozen: true, positionCount: 3 });
    const one = await fullExport(id), two = await fullExport(id);
    expect(one.text.trim().split('\n')).toHaveLength(3);
    expect(one.text).toBe(two.text);
    expect(one.checksum).toBe(frozen.checksum);
    expect(createHash('sha256').update(one.text).digest('hex')).toBe(frozen.checksum);
    const again = (await a.call(`/datasets/${id}/freeze`, {})).body; // freezing twice changes nothing
    expect(again.checksum).toBe(frozen.checksum); expect(again.frozenAt).toBe(frozen.frozenAt);
  });
  it('pages a large export without losing or repeating a position', async () => {
    const id = await make();
    // 3 distinct kings positions per file, built so every one is legal and different
    const squares = [...'abcdefgh'].flatMap(f => [...'12345678'].map(r => f + r));
    const fens: string[] = [];
    for (let i = 0; i < 64 && fens.length < 500; i++) for (let j = 0; j < 64 && fens.length < 500; j++) {
      if (squares[i]![0] === squares[j]![0] && Math.abs(Number(squares[i]![1]) - Number(squares[j]![1])) < 2) continue;
      if (Math.abs(squares[i]!.charCodeAt(0) - squares[j]!.charCodeAt(0)) < 2 && Math.abs(Number(squares[i]![1]) - Number(squares[j]![1])) < 2) continue;
      const rows = Array.from({ length: 8 }, () => Array(8).fill('1'));
      const put1 = (sq: string, p: string) => { rows[8 - Number(sq[1])]![sq.charCodeAt(0) - 97] = p; };
      put1(squares[i]!, 'K'); put1(squares[j]!, 'k');
      fens.push(`${rows.map(r => r.join('').replace(/1+/g, m => String(m.length))).join('/')} w - - 0 1`);
    }
    expect(fens.length).toBe(500);
    for (let k = 0; k < 3; k++) expect((await put(id, k === 0 ? fens : [])).status).toBe(k === 0 ? 200 : 422);
    // grow past one page: a second distinct batch
    const more = fens.map(f => f.replace(' w ', ' b ')).filter(f => !f.includes('K1k') );
    await put(id, more.slice(0, 200));
    const frozen = (await a.call(`/datasets/${id}/freeze`, {})).body;
    const out = await fullExport(id);
    expect(out.pages).toBe(2);
    const seqs = out.text.trim().split('\n').map(l => JSON.parse(l).seq);
    expect(seqs).toEqual(Array.from({ length: frozen.positionCount }, (_, i) => i + 1));
    expect(createHash('sha256').update(out.text).digest('hex')).toBe(frozen.checksum);
  });
  it('cannot be changed once frozen, by the API or directly', async () => {
    const id = await make();
    await put(id, [START]);
    await a.call(`/datasets/${id}/freeze`, {});
    const r = await put(id, [AFTER_D4]);
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('dataset_frozen');
    expect(() => sql(dir, `INSERT INTO dataset_items(dataset_id,seq,position_id) SELECT '${id}',9,id FROM positions LIMIT 1`)).toThrow();
    expect(() => sql(dir, `DELETE FROM dataset_items WHERE dataset_id='${id}'`)).toThrow();
    expect(() => sql(dir, `UPDATE datasets SET license='x' WHERE id='${id}'`)).toThrow();
    expect(() => sql(dir, `DELETE FROM datasets WHERE id='${id}'`)).toThrow();
    expect(sql(dir, `SELECT COUNT(*) n FROM dataset_items WHERE dataset_id='${id}'`)[0].results[0].n).toBe(1); // nothing got through
    expect((await a.call(`/datasets/${id}`)).body).toMatchObject({ license: 'CC0-1.0', positionCount: 1 });
  }, 60_000);
  it('will not freeze an empty dataset', async () => {
    expect((await a.call(`/datasets/${await make()}/freeze`, {})).status).toBe(409);
  });
});

describe('licences', () => {
  it('a dataset that may not be redistributed shows its description but never its positions, and cannot be exported', async () => {
    const id = await make({ name: 'private set', license: 'Licensed, internal only', redistributable: false });
    await put(id, [START, AFTER_D4]);
    await a.call(`/datasets/${id}/freeze`, {});
    const view = (await (await raw(`/datasets/${id}`)).json()) as any;
    expect(view).toMatchObject({ redistributable: false, itemsHidden: true, items: [], positionCount: 2, license: 'Licensed, internal only' });
    expect(JSON.stringify(view)).not.toContain('pppppppp');
    const ex = await raw(`/datasets/${id}/export`);
    expect(ex.status).toBe(403);
    expect(((await ex.json()) as any).error.code).toBe('not_redistributable');
    const list = JSON.stringify(((await (await raw('/datasets')).json()) as any));
    expect(list).not.toContain('pppppppp');
  });
  it('a redistributable dataset lists its positions publicly', async () => {
    const id = await make();
    await put(id, [START]);
    const view = (await (await raw(`/datasets/${id}`)).json()) as any;
    expect(view.items).toHaveLength(1);
    expect(view.items[0].fen).toBe(START);
  });
});

describe('from a disagreement-lab experiment', () => {
  it('saves the compared positions, ranked, with the score that put them there', async () => {
    const b1 = await a.approvedBuild('one'), b2 = await a.approvedBuild('two');
    const black = 'rnbqkbnr/pppppppp/8/8/8/P7/1PPPPPPP/RNBQKBNR b KQkq - 0 1';
    const made = await a.call('/experiments', { kind: 'analysis', name: 'lab', compare: true, positions: [START, black],
      engines: [b1, b2].map((buildId, i) => ({ buildId, limit: { type: 'nodes', value: 1000 + i } })) });
    const exp = made.body.id as string;
    await a.call(`/experiments/${exp}/start`, undefined, 'POST');
    const moves: Record<string, [string, string]> = { [START]: ['e2e4', 'd2d4'], [black]: ['e7e5', 'd7d5'] };
    for (let i = 0; i < 60; i++) {
      const w = await protocolWorker(srv.url, b1);
      const c = (await w.post('claim', { buildsSupported: [b1, b2], jobTypes: ['analysis', 'restricted'] })).body;
      if (!c.job) break;
      const p = c.job.payload;
      await w.submit(c, goodOutput(p.move ?? moves[p.fen]![p.side], 20));
    }
    expect((await a.call(`/experiments/${exp}`)).body.status).toBe('completed');
    const none = await a.call(`/experiments/${exp}/dataset`, { name: 'hard', license: 'CC0-1.0', redistributable: true, minScore: 100 });
    expect(none.status).toBe(422);
    const made2 = await a.call(`/experiments/${exp}/dataset`, { name: 'Where they differ', description: 'from the lab', license: 'CC0-1.0', redistributable: true, minScore: 0 });
    expect(made2.status).toBe(201);
    const ds = (await (await raw(`/datasets/${made2.body.id}`)).json()) as any;
    expect(ds).toMatchObject({ positionCount: 2, experimentId: exp, source: `UCRN disagreement lab, experiment ${exp}` });
    const lab = (await a.call(`/experiments/${exp}/disagreements`)).body.items;
    expect(ds.items.map((i: any) => i.fen)).toEqual(lab.map((i: any) => i.fen)); // same order as the ranking
    expect(ds.items[0].note).toMatchObject({ experiment: exp, score: lab[0].result.score, scorer: 'ds-1' });
    const plain = await a.experiment(b1);
    expect((await a.call(`/experiments/${plain}/dataset`, { name: 'x', license: 'l', redistributable: true })).status).toBe(404);
  }, 120_000);
});
