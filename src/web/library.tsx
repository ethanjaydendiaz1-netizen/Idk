import { useState } from 'react';
import { RESOURCE_KINDS } from '../shared/schemas.ts';
import { api, CreateForm, Field, Loaded, useLoad, when } from './lib.tsx';

interface Summary { id: string; kind: keyof typeof RESOURCE_KINDS; name: string; description: string; creator: string; tags: string[]; versions: number; openVersions: number; createdAt: number }
interface Version { id: string; version: string; license: string; source: string; format: string; sizeBytes: number | null; sha256: string | null; compatibility: string; redistributable: boolean; withdrawn: boolean; withdrawnAt: number | null; createdAt: number; datasetId: string | null; datasetName: string | null; location: string | null; download: string | null; knownFile: boolean }
interface Detail extends Omit<Summary, 'versions' | 'openVersions'> { versions: Version[] }

const size = (n: number | null) => (n === null ? 'unknown' : n < 1024 ? `${n} bytes` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

export function Library({ admin }: { admin: boolean }) {
  const [f, setF] = useState({ kind: '', q: '', tag: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const q = useLoad<{ items: Summary[]; nextOffset: number | null }>(`/resources${qs ? `?${qs}` : ''}`);
  const [n, setN] = useState({ kind: 'network', name: '', creator: '', description: '', tags: '' });
  return (
    <>
      <header className="page"><h1>Library</h1></header>
      <p className="muted">A catalogue of engines, networks, datasets, papers and tools used in this research, with their licences and file hashes. UCRN records where things are and what their terms are. It does not store the files.</p>
      <div className="form" role="search">
        <Field label="Kind"><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="">All</option>{Object.entries(RESOURCE_KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Search"><input value={f.q} maxLength={100} onChange={e => setF({ ...f, q: e.target.value })} /></Field>
        <Field label="Tag"><input value={f.tag} maxLength={30} onChange={e => setF({ ...f, tag: e.target.value })} /></Field>
      </div>
      <Loaded q={q}>{({ items }) => items.length === 0 ? qs ? <p className="empty">Nothing matches.</p> : <div className="empty"><h2>Nothing is listed yet</h2><p>{admin ? 'Add the first entry below.'
        : <>The site’s owner adds entries here as the research uses them. The engines this site runs, with their authors and licences, are on the <a href="#/engines">Engines</a> page; who made the pieces and boards is under <a href="#/docs/credits">Credits</a>.</>}</p></div> : (
        <div className="scroll"><table aria-label="Resources">
          <thead><tr><th>Name</th><th>Kind</th><th>Creator</th><th>Versions</th><th>Can be downloaded</th></tr></thead>
          <tbody>{items.map(r => <tr key={r.id}>
            <td><a href={`#/library/${r.id}`}>{r.name}</a>{r.tags.length > 0 && <small className="muted"> {r.tags.join(', ')}</small>}</td>
            <td>{RESOURCE_KINDS[r.kind]}</td><td>{r.creator}</td><td>{r.versions}</td><td>{r.openVersions > 0 ? 'Yes' : 'No'}</td>
          </tr>)}</tbody>
        </table></div>
      )}</Loaded>
      {admin && <>
        <h2>Add a resource</h2>
        <CreateForm path="/resources" submit="Add resource" body={() => ({ kind: n.kind, name: n.name, creator: n.creator, description: n.description, tags: n.tags.split(',').map(t => t.trim()).filter(Boolean) })}
          onDone={r => { location.hash = `#/library/${r.id}`; }}>
          <Field label="Kind"><select value={n.kind} onChange={e => setN({ ...n, kind: e.target.value })}>{Object.entries(RESOURCE_KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <Field label="Name"><input required maxLength={120} value={n.name} onChange={e => setN({ ...n, name: e.target.value })} /></Field>
          <Field label="Creator"><input required maxLength={200} value={n.creator} onChange={e => setN({ ...n, creator: e.target.value })} /></Field>
          <Field label="Tags" hint="Comma separated, up to 8."><input value={n.tags} onChange={e => setN({ ...n, tags: e.target.value })} /></Field>
          <Field label="Description" wide><textarea rows={3} maxLength={2000} value={n.description} onChange={e => setN({ ...n, description: e.target.value })} /></Field>
        </CreateForm>
      </>}
    </>
  );
}

export function LibraryDetail({ id, admin }: { id: string; admin: boolean }) {
  const q = useLoad<Detail>(`/resources/${id}`);
  const datasets = useLoad<{ items: { id: string; name: string }[] }>('/datasets');
  const [f, setF] = useState({ version: '', license: '', source: '', format: '', sizeBytes: '', sha256: '', compatibility: '', mode: 'link', redistributable: '', location: '', datasetId: '' });
  const [error, setError] = useState('');
  async function withdraw(v: Version) {
    if (!confirm(`Withdraw version ${v.version}? Its link is hidden and nobody can download it. This cannot be undone.`)) return;
    setError('');
    try { await api(`/resources/${id}/versions/${v.id}/withdraw`, { method: 'POST', body: '{}' }); q.reload(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <Loaded q={q}>{r => (
      <>
        <header className="page"><h1>{r.name}</h1></header>
        <p className="muted">{RESOURCE_KINDS[r.kind]} by {r.creator}{r.tags.length > 0 && <>. Tags: {r.tags.join(', ')}</>}</p>
        {r.description && <p>{r.description}</p>}
        {error && <p className="notice bad" role="alert">{error}</p>}
        <h2>Versions</h2>
        {r.versions.length === 0 ? <p className="empty">No versions recorded.</p> : r.versions.map(v => (
          <section key={v.id} className="pv" aria-label={`Version ${v.version}`}>
            <h3>{v.version}{v.withdrawn && <span className="status s-failed"> withdrawn</span>}</h3>
            <dl className="facts">
              <dt>Licence</dt><dd>{v.license}</dd>
              <dt>May be given to anyone</dt><dd>{v.redistributable ? 'Yes' : 'No'}</dd>
              <dt>Source</dt><dd>{v.source}</dd>
              <dt>Format and size</dt><dd>{v.format}, {size(v.sizeBytes)}</dd>
              {v.compatibility && <><dt>Works with</dt><dd>{v.compatibility}</dd></>}
              {v.sha256 && <><dt>SHA-256</dt><dd className="mono" style={{ overflowWrap: 'anywhere' }}>{v.sha256}</dd></>}
              {v.datasetId && <><dt>UCRN dataset</dt><dd><a href={`#/datasets/${v.datasetId}`}>{v.datasetName ?? v.datasetId}</a></dd></>}
              <dt>Added</dt><dd>{when(v.createdAt)}{v.withdrawnAt && <>. Withdrawn {when(v.withdrawnAt)}.</>}</dd>
            </dl>
            {v.knownFile && <p className="muted">This hash matches a file registered for an engine build on this site.</p>}
            {v.withdrawn ? <p className="muted">Withdrawn: not offered.</p>
              : v.download ? <p><a className="button" href={v.download} rel="noopener noreferrer">{v.datasetId ? 'Get the dataset' : 'Go to the file'}</a> <span className="muted">{v.datasetId ? 'Frozen datasets only.' : <>Opens {new URL(v.location!).hostname}, outside UCRN. Check the file against the hash above.</>}</span></p>
              : !v.redistributable ? <p className="muted">Not offered here: the owner has not allowed it to be handed out. Get it from the source above, under its licence.</p>
              : <p className="muted">No file or link is recorded for this version.</p>}
            {admin && !v.withdrawn && <button onClick={() => withdraw(v)}>Withdraw this version</button>}
          </section>
        ))}
        {admin && <>
          <h2>Add a version</h2>
          <CreateForm path={`/resources/${id}/versions`} submit="Add version" onDone={() => { q.reload(); setF({ ...f, version: '', sha256: '', location: '', sizeBytes: '' }); }}
            body={() => ({
              version: f.version, license: f.license, source: f.source, format: f.format, compatibility: f.compatibility,
              sizeBytes: f.sizeBytes === '' ? null : Number(f.sizeBytes), sha256: f.sha256.trim().toLowerCase() || null,
              ...(f.mode === 'dataset' ? { datasetId: f.datasetId || null } : { redistributable: f.redistributable === '' ? undefined : f.redistributable === 'yes', location: f.mode === 'link' && f.location ? f.location : null }),
            })}>
            <Field label="Version"><input required maxLength={40} value={f.version} onChange={e => setF({ ...f, version: e.target.value })} /></Field>
            <Field label="Licence"><input required maxLength={100} value={f.license} onChange={e => setF({ ...f, license: e.target.value })} /></Field>
            <Field label="Source" hint="Where it comes from, in words. For something that may not be given out, this is all UCRN keeps."><input required maxLength={300} value={f.source} onChange={e => setF({ ...f, source: e.target.value })} /></Field>
            <Field label="Format"><input required maxLength={40} value={f.format} onChange={e => setF({ ...f, format: e.target.value })} /></Field>
            <Field label="Size in bytes"><input type="number" min={0} value={f.sizeBytes} onChange={e => setF({ ...f, sizeBytes: e.target.value })} /></Field>
            <Field label="SHA-256" hint="64 hex digits, if you have it."><input className="mono" maxLength={64} value={f.sha256} onChange={e => setF({ ...f, sha256: e.target.value })} /></Field>
            <Field label="Works with"><input maxLength={300} value={f.compatibility} onChange={e => setF({ ...f, compatibility: e.target.value })} /></Field>
            <Field label="What can people get from here?"><select value={f.mode} onChange={e => setF({ ...f, mode: e.target.value })}><option value="link">A link to the file</option><option value="none">Nothing, only the description</option><option value="dataset">A UCRN dataset</option></select></Field>
            {f.mode === 'dataset'
              ? <Field label="Dataset" hint="Its own answer about redistribution applies."><select required value={f.datasetId} onChange={e => setF({ ...f, datasetId: e.target.value })}><option value="">Choose…</option>{datasets.data?.items.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
              : <Field label="May this be given to anyone who asks?"><select required value={f.redistributable} onChange={e => setF({ ...f, redistributable: e.target.value })}><option value="">Choose…</option><option value="yes">Yes</option><option value="no">No</option></select></Field>}
            {f.mode === 'link' && f.redistributable === 'yes' && <Field label="Link (https)" wide><input type="url" required maxLength={500} value={f.location} onChange={e => setF({ ...f, location: e.target.value })} /></Field>}
          </CreateForm>
        </>}
      </>
    )}</Loaded>
  );
}
