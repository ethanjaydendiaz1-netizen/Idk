import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { positionKey, exportLine, MAX_DATASET } from '../shared/positions.ts';
import { datasetFromExperimentInput, datasetInput, importInput } from '../shared/schemas.ts';
import { ApiError, json, newId, rateLimit, readBody, sha256, type Env } from './http.ts';
import { audit, createOnce } from './registry.ts';
import { disagreementData } from './coordinator.ts';

type Row = Record<string, any>;
const PAGE = 500;

const shape = (r: Row) => ({
  id: r.id, name: r.name, description: r.description, source: r.source, license: r.license, redistributable: r.redistributable === 1,
  experimentId: r.experiment_id, positionCount: r.live_count ?? r.position_count, frozen: r.frozen_at !== null, frozenAt: r.frozen_at, checksum: r.checksum, createdAt: r.created_at,
});
const SELECT = '*, (SELECT COUNT(*) FROM dataset_items WHERE dataset_id = datasets.id) live_count FROM datasets';

async function load(env: Env, id: string): Promise<Row> {
  const d = await env.DB.prepare(`SELECT ${SELECT} WHERE id=?`).bind(id).first<Row>();
  if (!d) throw new ApiError(404, 'not_found', 'No dataset with that id.');
  return d;
}

interface Entry { fen: string; key: string; note: string }
function entries(list: { fen: string; note?: string }[]): Entry[] {
  const seen = new Set<string>(), out: Entry[] = [];
  for (const e of list) {
    const key = positionKey(e.fen);
    if (!seen.has(key)) { seen.add(key); out.push({ fen: e.fen, key, note: e.note ?? '' }); }
  }
  return out;
}

/** Statements that add entries to a dataset, starting at sequence number `from`. A position already stored is reused, never copied. */
function addStatements(env: Env, datasetId: string, list: Entry[], from: number, now: number): D1PreparedStatement[] {
  return [
    ...list.map(e => env.DB.prepare('INSERT OR IGNORE INTO positions(id,position_key,fen,side_to_move,created_at) VALUES(?,?,?,?,?)')
      .bind(newId('pos'), e.key, e.fen, e.key.split(' ')[1], now)),
    ...list.map((e, i) => env.DB.prepare('INSERT INTO dataset_items(dataset_id,seq,position_id,note) SELECT ?,?,id,? FROM positions WHERE position_key=?')
      .bind(datasetId, from + i, e.note, e.key)),
    env.DB.prepare('UPDATE datasets SET position_count=(SELECT COUNT(*) FROM dataset_items WHERE dataset_id=?1) WHERE id=?1').bind(datasetId),
  ];
}

export async function listDatasets(env: Env) {
  const rows = (await env.DB.prepare(`SELECT ${SELECT} ORDER BY created_at DESC, id LIMIT 100`).all<Row>()).results;
  return json({ items: rows.map(shape) });
}

/** Positions are shown only for datasets that may be redistributed; otherwise only the description and counts are public. */
export async function getDataset(env: Env, url: URL, id: string) {
  const d = await load(env, id);
  const offset = Math.max(0, Math.min(1_000_000, Number(url.searchParams.get('offset')) || 0));
  const body: Row = { ...shape(d), itemsHidden: d.redistributable !== 1, items: [], nextOffset: null };
  if (d.redistributable === 1) {
    const rows = (await env.DB.prepare(`SELECT i.seq, p.fen, p.position_key, i.note FROM dataset_items i JOIN positions p ON p.id=i.position_id
      WHERE i.dataset_id=? ORDER BY i.seq LIMIT 101 OFFSET ?`).bind(id, offset).all<Row>()).results;
    body.items = rows.slice(0, 100).map(r => ({ seq: r.seq, fen: r.fen, key: r.position_key, note: r.note ? JSON.parse(r.note) : null }));
    body.nextOffset = rows.length > 100 ? offset + 100 : null;
  }
  return json(body);
}

export async function createDataset(req: Request, env: Env) {
  const input = await readBody(req, datasetInput);
  return createOnce(req, env, 'POST /datasets', input, async () => {
    const id = newId('ds');
    return {
      body: { id },
      conflict: 'This dataset could not be created because of a conflicting record.',
      statements: [
        env.DB.prepare('INSERT INTO datasets(id,name,description,source,license,redistributable,created_at) VALUES(?,?,?,?,?,?,?)')
          .bind(id, input.name, input.description, input.source, input.license, input.redistributable ? 1 : 0, Date.now()),
        audit(env, 'dataset.create', id),
      ],
    };
  });
}

/** Adds positions to a dataset that is not frozen. Importing the same list again adds nothing. */
export async function importPositions(req: Request, env: Env, id: string) {
  const input = await readBody(req, importInput, 96 * 1024);
  const d = await load(env, id);
  if (d.frozen_at !== null) throw new ApiError(409, 'dataset_frozen', 'This dataset is frozen and cannot change.');
  const list = entries(input.fens.map(fen => ({ fen })));
  const have = new Set((await env.DB.prepare('SELECT p.position_key k FROM dataset_items i JOIN positions p ON p.id=i.position_id WHERE i.dataset_id=?').bind(id).all<Row>()).results.map(r => r.k));
  const fresh = list.filter(e => !have.has(e.key));
  if (have.size + fresh.length > MAX_DATASET) throw new ApiError(422, 'validation_failed', `fens: a dataset holds at most ${MAX_DATASET} positions.`);
  const stored = new Set<string>();
  for (let i = 0; i < fresh.length; i += 90) {
    const chunk = fresh.slice(i, i + 90);
    for (const r of (await env.DB.prepare(`SELECT position_key k FROM positions WHERE position_key IN (${chunk.map(() => '?').join(',')})`).bind(...chunk.map(e => e.key)).all<Row>()).results) stored.add(r.k);
  }
  if (fresh.length) {
    const next = ((await env.DB.prepare('SELECT COALESCE(MAX(seq),0) m FROM dataset_items WHERE dataset_id=?').bind(id).first<Row>())?.m ?? 0) + 1;
    try { await env.DB.batch([...addStatements(env, id, fresh, next, Date.now()), audit(env, 'dataset.import', id)]); }
    catch (e) {
      if (String(e).includes('frozen')) throw new ApiError(409, 'dataset_frozen', 'This dataset is frozen and cannot change.');
      if (String(e).includes('UNIQUE constraint failed')) throw new ApiError(409, 'conflict', 'Another import changed this dataset at the same moment. Try again.');
      throw e;
    }
  }
  return json({ received: input.fens.length, added: fresh.length, duplicates: input.fens.length - fresh.length, newToRegistry: fresh.filter(e => !stored.has(e.key)).length });
}

/** A new dataset from the positions a disagreement-lab experiment ranked highest. */
export async function datasetFromExperiment(req: Request, env: Env, experimentId: string) {
  const input = await readBody(req, datasetFromExperimentInput);
  return createOnce(req, env, `POST /experiments/${experimentId}/dataset`, input, async () => {
    const lab = await disagreementData(env, experimentId);
    const chosen = lab.items.filter(i => i.status === 'compared' && i.result && i.result.score >= input.minScore).slice(0, input.limit);
    if (!chosen.length) throw new ApiError(422, 'validation_failed', 'No compared position reaches that score yet. Positions still being computed are not included.');
    const list = entries(chosen.map(i => ({ fen: i.fen, note: JSON.stringify({ experiment: experimentId, position: i.position, score: i.result!.score, scorer: lab.scorer.version }) })));
    const id = newId('ds'), now = Date.now();
    return {
      body: { id, positions: list.length },
      conflict: 'This dataset could not be created because of a conflicting record.',
      statements: [
        env.DB.prepare('INSERT INTO datasets(id,name,description,source,license,redistributable,experiment_id,created_at) VALUES(?,?,?,?,?,?,?,?)')
          .bind(id, input.name, input.description, `UCRN disagreement lab, experiment ${experimentId}`, input.license, input.redistributable ? 1 : 0, experimentId, now),
        ...addStatements(env, id, list, 1, now),
        audit(env, 'dataset.create', id),
      ],
    };
  });
}

async function lines(env: Env, id: string, offset: number, limit: number): Promise<string[]> {
  const rows = (await env.DB.prepare(`SELECT i.seq, p.fen, p.position_key key, i.note FROM dataset_items i JOIN positions p ON p.id=i.position_id
    WHERE i.dataset_id=? ORDER BY i.seq LIMIT ? OFFSET ?`).bind(id, limit, offset).all<Row>()).results;
  return rows.map(r => exportLine({ seq: r.seq, fen: r.fen, key: r.key, note: r.note }));
}

/** Freezing fixes the contents for good and records the checksum of exactly what an export will contain. */
export async function freezeDataset(env: Env, id: string) {
  const d = await load(env, id);
  if (d.frozen_at !== null) return json(shape(d));
  if (d.live_count < 1) throw new ApiError(409, 'conflict', 'An empty dataset cannot be frozen.');
  let text = '';
  for (let o = 0; o < d.live_count; o += PAGE) text += (await lines(env, id, o, PAGE)).join('');
  const checksum = await sha256(text), now = Date.now();
  const done = await env.DB.prepare('UPDATE datasets SET frozen_at=?, checksum=?, position_count=? WHERE id=? AND frozen_at IS NULL AND (SELECT COUNT(*) FROM dataset_items WHERE dataset_id=?)=?')
    .bind(now, checksum, d.live_count, id, id, d.live_count).run();
  if (!done.meta.changes) {
    const again = await load(env, id);
    if (again.frozen_at !== null) return json(shape(again));
    throw new ApiError(409, 'conflict', 'The dataset changed while it was being frozen. Try again.');
  }
  await env.DB.prepare('INSERT INTO audit_events(at,actor,action,target) VALUES(?,?,?,?)').bind(now, 'admin', 'dataset.freeze', id).run();
  return json(shape(await load(env, id)));
}

/** Newline-delimited JSON, 500 positions a page. Refused unless the dataset is frozen and may be redistributed. */
export async function exportDataset(req: Request, env: Env, url: URL, id: string) {
  rateLimit(`export:${req.headers.get('cf-connecting-ip') ?? 'local'}`, 30);
  const d = await load(env, id);
  if (d.redistributable !== 1) throw new ApiError(403, 'not_redistributable', 'The owner of this dataset has not allowed it to be handed out, so it cannot be exported.');
  if (d.frozen_at === null) throw new ApiError(409, 'not_frozen', 'Only a frozen dataset can be exported, so that its checksum means something.');
  const offset = Math.max(0, Math.min(1_000_000, Number(url.searchParams.get('offset')) || 0));
  const page = await lines(env, id, offset, PAGE);
  const next = offset + page.length < d.position_count ? String(offset + page.length) : '';
  return new Response(page.join(''), { headers: {
    'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'x-dataset-checksum': d.checksum, 'x-dataset-count': String(d.position_count), 'x-next-offset': next,
    'access-control-expose-headers': 'x-dataset-checksum, x-dataset-count, x-next-offset',
  } });
}
