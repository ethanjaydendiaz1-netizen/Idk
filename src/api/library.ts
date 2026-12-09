import { resourceInput, resourceVersionInput, RESOURCE_KINDS } from '../shared/schemas.ts';
import { ApiError, json, newId, rateLimit, readBody, type Env } from './http.ts';
import { audit, createOnce } from './registry.ts';

type Row = Record<string, any>;

/** What the public may see of a version. The link exists only for something redistributable that has not been withdrawn. */
function version(r: Row, resourceId: string, known: boolean) {
  const withdrawn = r.withdrawn_at !== null;
  const open = r.redistributable === 1 && !withdrawn;
  return {
    id: r.id, version: r.version, license: r.license, source: r.source, format: r.format, sizeBytes: r.size_bytes, sha256: r.sha256,
    compatibility: r.compatibility, redistributable: r.redistributable === 1, withdrawn, withdrawnAt: r.withdrawn_at, createdAt: r.created_at,
    datasetId: r.dataset_id, datasetName: r.dataset_name ?? null,
    // Only a version that may be handed out has anything to download.
    location: open ? r.location : null,
    download: open && (r.location || r.dataset_id) ? `/api/resources/${resourceId}/versions/${r.id}/download` : null,
    // True when the hash is one of the files registered for an engine build here, so UCRN has seen exactly this file.
    knownFile: known,
  };
}

export async function listResources(env: Env, url: URL) {
  const kind = url.searchParams.get('kind') ?? '', tag = (url.searchParams.get('tag') ?? '').toLowerCase().slice(0, 30), q = (url.searchParams.get('q') ?? '').slice(0, 100);
  const offset = Math.max(0, Math.min(100_000, Number(url.searchParams.get('offset')) || 0));
  if (kind && !(kind in RESOURCE_KINDS)) throw new ApiError(422, 'validation_failed', 'kind: is not a known kind.');
  const rows = (await env.DB.prepare(`SELECT r.*, (SELECT COUNT(*) FROM resource_versions v WHERE v.resource_id=r.id AND v.withdrawn_at IS NULL) versions,
      (SELECT COUNT(*) FROM resource_versions v WHERE v.resource_id=r.id AND v.withdrawn_at IS NULL AND v.redistributable=1) open_versions
    FROM research_resources r WHERE (?1='' OR r.kind=?1) AND (?2='' OR EXISTS (SELECT 1 FROM json_each(r.tags) WHERE value=?2))
      AND (?3='' OR instr(lower(r.name || ' ' || r.description || ' ' || r.creator), lower(?3)) > 0)
    ORDER BY r.created_at DESC, r.id LIMIT 51 OFFSET ?4`).bind(kind, tag, q, offset).all<Row>()).results;
  return json({ items: rows.slice(0, 50).map(r => ({ id: r.id, kind: r.kind, name: r.name, description: r.description, creator: r.creator, tags: JSON.parse(r.tags), versions: r.versions, openVersions: r.open_versions, createdAt: r.created_at })), nextOffset: rows.length > 50 ? offset + 50 : null });
}

export async function getResource(env: Env, id: string) {
  const r = await env.DB.prepare('SELECT * FROM research_resources WHERE id=?').bind(id).first<Row>();
  if (!r) throw new ApiError(404, 'not_found', 'No resource with that id.');
  const vs = (await env.DB.prepare(`SELECT v.*, d.name dataset_name, EXISTS (SELECT 1 FROM build_files f WHERE v.sha256 IS NOT NULL AND f.sha256=v.sha256) known
    FROM resource_versions v LEFT JOIN datasets d ON d.id=v.dataset_id WHERE v.resource_id=? ORDER BY v.created_at DESC, v.id`).bind(id).all<Row>()).results;
  return json({ id: r.id, kind: r.kind, name: r.name, description: r.description, creator: r.creator, tags: JSON.parse(r.tags), createdAt: r.created_at, versions: vs.map(v => version(v, id, v.known === 1)) });
}

export async function createResource(req: Request, env: Env) {
  const input = await readBody(req, resourceInput);
  return createOnce(req, env, 'POST /resources', input, async () => {
    const id = newId('res');
    return { body: { id }, conflict: 'A resource of that kind and name already exists.', statements: [
      env.DB.prepare('INSERT INTO research_resources(id,kind,name,description,creator,tags,created_at) VALUES(?,?,?,?,?,?,?)')
        .bind(id, input.kind, input.name, input.description, input.creator, JSON.stringify([...new Set(input.tags)]), Date.now()),
      audit(env, 'resource.create', id),
    ] };
  });
}

export async function createVersion(req: Request, env: Env, resourceId: string) {
  const input = await readBody(req, resourceVersionInput);
  return createOnce(req, env, `POST /resources/${resourceId}/versions`, input, async () => {
    if (!(await env.DB.prepare('SELECT 1 FROM research_resources WHERE id=?').bind(resourceId).first())) throw new ApiError(404, 'not_found', 'No resource with that id.');
    let redistributable = input.redistributable === true;
    if (input.datasetId) {
      const d = await env.DB.prepare('SELECT redistributable FROM datasets WHERE id=?').bind(input.datasetId).first<Row>();
      if (!d) throw new ApiError(422, 'validation_failed', 'datasetId: no dataset with that id.');
      redistributable = d.redistributable === 1; // the dataset's own answer decides, and it cannot change
    }
    const id = newId('rv');
    return { body: { id, redistributable }, conflict: 'That resource already has a version with that name.', statements: [
      env.DB.prepare(`INSERT INTO resource_versions(id,resource_id,version,license,source,format,size_bytes,sha256,compatibility,redistributable,location,dataset_id,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, resourceId, input.version, input.license, input.source, input.format, input.sizeBytes, input.sha256, input.compatibility,
        redistributable ? 1 : 0, input.location, input.datasetId, Date.now()),
      audit(env, 'resource.version', id),
    ] };
  });
}

/** Withdrawing hides the link and refuses the download. The record stays, so it can be seen that it was withdrawn. */
export async function withdrawVersion(env: Env, resourceId: string, versionId: string) {
  const v = await env.DB.prepare('SELECT withdrawn_at FROM resource_versions WHERE id=? AND resource_id=?').bind(versionId, resourceId).first<Row>();
  if (!v) throw new ApiError(404, 'not_found', 'No such version.');
  if (v.withdrawn_at === null) await env.DB.batch([env.DB.prepare('UPDATE resource_versions SET withdrawn_at=? WHERE id=? AND withdrawn_at IS NULL').bind(Date.now(), versionId), audit(env, 'resource.withdraw', versionId)]);
  return getResource(env, resourceId);
}

/** The only way to a file. Refused unless the version may be redistributed and is not withdrawn; then sent on to where the file is. */
export async function download(req: Request, env: Env, resourceId: string, versionId: string) {
  rateLimit(`dl:${req.headers.get('cf-connecting-ip') ?? 'local'}`, 60);
  const v = await env.DB.prepare('SELECT * FROM resource_versions WHERE id=? AND resource_id=?').bind(versionId, resourceId).first<Row>();
  if (!v) throw new ApiError(404, 'not_found', 'No such version.');
  if (v.withdrawn_at !== null) throw new ApiError(410, 'withdrawn', 'This version has been withdrawn.');
  if (v.redistributable !== 1) throw new ApiError(403, 'not_redistributable', 'The owner of this resource has not allowed it to be handed out. Get it from its source, under its licence.');
  const to = v.dataset_id ? `/api/datasets/${v.dataset_id}/export` : v.location;
  if (!to) throw new ApiError(404, 'no_file', 'UCRN holds no file and no link for this version.');
  return new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}
