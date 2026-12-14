import { EngineIcon } from './engine-icon.tsx';
import { useState } from 'react';
import { CATEGORIES, ENVIRONMENTS } from '../shared/labels.ts';
import { matchPackage, type ReleasePackage } from '../shared/release.ts';
import { loadEngine } from '../engine/load.ts';
import { selfTest } from '../engine/selftest.ts';
import type { BuildItem } from './analyse.tsx';
import { api, CreateForm, Field, Loaded, Status, useLoad, when } from './lib.tsx';

interface Engine { id: string; name: string; description: string; developer: string | null; category: keyof typeof CATEGORIES; license: string; repositoryUrl: string | null; createdAt: number }
interface FileInfo { path: string; role: string; sizeBytes: number; sha256: string }
interface Version { version: string; build: { capabilities: Record<string, unknown>; id: string; label: string; environment: keyof typeof ENVIRONMENTS; platforms: string; requirements: string; provenance: string; status: string; files: FileInfo[] } }

async function createRecord<T>(path: string, body: unknown) {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body), headers: { 'idempotency-key': crypto.randomUUID() } });
}

/** Registers a package that ships with this release, using its pinned hashes. */
function ShippedEngines({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shipped = useLoad<{ items: (ReleasePackage & { available: boolean })[] }>('/release/engines');
  return (
    <>
      {shipped.data?.items.filter(p => p.available).map(p => <button key={p.id} disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try {
          const existing = (await api<{ items: Engine[] }>('/engines?limit=100')).items.find(e => e.name.toLowerCase() === p.engine.name.toLowerCase());
          const id = existing?.id ?? (await createRecord<{ id: string }>('/engines', p.engine)).id;
          await createRecord(`/engines/${id}/versions`, { version: p.version, build: { ...p.build, environment: 'browser_wasm', status: 'registered', files: p.files.map(({ path, role, sizeBytes, sha256 }) => ({ path, role, sizeBytes, sha256 })) } });
          onDone();
          location.hash = `#/engines/${id}`;
        } catch (x) { setError((x as Error).message); }
        setBusy(false);
      }}>Add shipped {p.engine.name} {p.version} ({p.build.label})</button>)}
      {error && <p className="notice bad" role="alert">{error}</p>}
    </>
  );
}

/** Runs the build in this browser and records what it actually did. */
function Approve({ build, onDone }: { build: BuildItem; onDone: () => void }) {
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      <button className="primary" disabled={step !== ''} onClick={async () => {
        setError(''); setStep('Checking files');
        let engine;
        try {
          engine = await loadEngine(build.runtime!);
          const report = await selfTest(engine, setStep, matchPackage(build.runtime!.files)!.limits.selfTest);
          setStep('Saving');
          await api(`/builds/${build.id}/approve`, { method: 'POST', body: JSON.stringify(report) });
          onDone();
        } catch (x) { setError((x as Error).message); }
        finally { engine?.dispose(); setStep(''); }
      }}>Test and approve</button>
      {step && <span role="status" className="muted"> {step}…</span>}
      {error && <p className="notice bad" role="alert">{error}</p>}
    </>
  );
}

export function Engines({ admin }: { admin: boolean }) {
  const [cursor, setCursor] = useState('');
  const q = useLoad<{ items: Engine[]; nextCursor: string | null }>(`/engines${cursor && `?cursor=${cursor}`}`);
  const [adding, setAdding] = useState(false);
  const [f, set] = useState({ name: '', developer: '', category: 'alpha_beta', license: '', repositoryUrl: '', description: '' });
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value }) });
  return (
    <>
      <header className="page"><h1>Engines</h1>{admin && <div className="actions"><ShippedEngines onDone={q.reload} /><button onClick={() => setAdding(!adding)}>{adding ? 'Close form' : 'Register engine'}</button></div>}</header>
      {!admin && <p className="muted">Anyone can read the registry. <a href="#/settings">Sign in</a> to register engines.</p>}
      {adding && (
        <CreateForm path="/engines" body={() => f} submit="Register engine" onDone={r => { location.hash = `#/engines/${r.id}`; }}>
          <Field label="Name"><input required maxLength={80} {...bind('name')} /></Field>
          <Field label="Developer or organisation"><input maxLength={120} {...bind('developer')} /></Field>
          <Field label="Architecture"><select {...bind('category')}>{Object.entries(CATEGORIES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <Field label="Licence" hint="For example GPL-3.0-or-later"><input required maxLength={80} {...bind('license')} /></Field>
          <Field label="Source repository" wide><input type="url" placeholder="https://" {...bind('repositoryUrl')} /></Field>
          <Field label="Description" wide><textarea rows={3} maxLength={1000} {...bind('description')} /></Field>
        </CreateForm>
      )}
      <Loaded q={q}>{({ items, nextCursor }) => items.length === 0 ? (
        <div className="empty"><h2>No engines registered</h2><p>The registry records each engine, its versions and the exact files of every build, so a result can be traced to the program that produced it. {admin ? 'Choose “Register engine” to add the first one.' : 'An administrator adds the first one.'}</p></div>
      ) : (
        <>
          <div className="scroll"><table>
            <thead><tr><th>Name</th><th>Architecture</th><th>Developer</th><th>Licence</th><th>Added</th></tr></thead>
            <tbody>{items.map(e => <tr key={e.id}><td><a className="engine-name" href={`#/engines/${e.id}`}><EngineIcon name={e.name} size={26} />{e.name}</a></td><td>{CATEGORIES[e.category]}</td><td>{e.developer ?? '—'}</td><td>{e.license}</td><td>{when(e.createdAt)}</td></tr>)}</tbody>
          </table></div>
          <div className="pager">{cursor && <button onClick={() => setCursor('')}>Newest</button>}{nextCursor && <button onClick={() => setCursor(nextCursor)}>Older</button>}</div>
        </>
      )}</Loaded>
      <p className="muted credits">Engine logos belong to their projects and are shown only to name each engine. Stockfish icon by Klein Maetschke. pawnocchio logo by the pawnocchio project, <a href="https://creativecommons.org/licenses/by-nd/4.0/" rel="noopener noreferrer" target="_blank">CC BY-ND 4.0</a>.</p>
    </>
  );
}

async function hashFile(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const sha256 = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  const role = /\.wasm$/.test(file.name) ? 'binary' : /\.m?js$/.test(file.name) ? 'loader' : /\.(pb|nnue|onnx)(\.gz)?$/.test(file.name) ? 'network' : /licen|copying/i.test(file.name) ? 'license' : 'binary';
  return { path: file.name.replace(/[^A-Za-z0-9._-]/g, '-'), role, sizeBytes: file.size, sha256 };
}

function BuildForm({ engineId, onDone }: { engineId: string; onDone: () => void }) {
  const [f, set] = useState({ version: '', label: '', environment: 'browser_wasm', platforms: '', requirements: '', provenance: '' });
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [hashing, setHashing] = useState(false);
  const [fileError, setFileError] = useState('');
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value }) });
  const body = () => ({ version: f.version, build: { label: f.label, environment: f.environment, platforms: f.platforms, requirements: f.requirements, provenance: f.provenance, status: files.length ? 'registered' : 'planned', files } });
  return (
    <CreateForm path={`/engines/${engineId}/versions`} body={body} submit="Add build" onDone={onDone}>
      <Field label="Version"><input required maxLength={40} {...bind('version')} /></Field>
      <Field label="Build label" hint="For example lite, single thread"><input required maxLength={60} {...bind('label')} /></Field>
      <Field label="Environment"><select {...bind('environment')}>{Object.entries(ENVIRONMENTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Platforms"><input required maxLength={200} {...bind('platforms')} /></Field>
      <Field label="Where the files came from" wide><input required maxLength={500} placeholder="Package and version, release URL, or how you built it" {...bind('provenance')} /></Field>
      <Field label="Runtime and memory requirements" wide><input maxLength={500} {...bind('requirements')} /></Field>
      <Field label="Build files" wide hint="Hashed in your browser. Nothing is uploaded. With no files, the build is recorded as planned.">
        <input type="file" multiple onChange={async e => {
          const list = [...(e.target.files ?? [])];
          setFileError(''); setFiles([]);
          if (list.length > 8 || list.some(x => x.size > 200_000_000)) { setFileError('Choose at most 8 files, each under 200 MB.'); return; }
          setHashing(true);
          try { setFiles(await Promise.all(list.map(hashFile))); } catch { setFileError('A file could not be read.'); }
          setHashing(false);
        }} />
      </Field>
      {hashing && <p className="wide muted" role="status">Calculating hashes…</p>}
      {fileError && <p className="wide notice bad" role="alert">{fileError}</p>}
      {files.length > 0 && <ul className="wide hashes">{files.map(x => <li key={x.path}>{x.path} ({x.role}, {x.sizeBytes.toLocaleString()} bytes)<code>{x.sha256}</code></li>)}</ul>}
    </CreateForm>
  );
}

export function EngineDetail({ id, admin }: { id: string; admin: boolean }) {
  const q = useLoad<Engine & { versions: Version[] }>(`/engines/${id}`);
  const builds = useLoad<{ items: BuildItem[] }>('/builds');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const refresh = () => { q.reload(); builds.reload(); };
  return (
    <Loaded q={q}>{e => (
      <>
        <header className="page"><h1>{e.name}</h1>{admin && <button onClick={() => setAdding(!adding)}>{adding ? 'Close form' : 'Add build'}</button>}</header>
        {e.description && <p>{e.description}</p>}
        <dl className="facts">
          <dt>Architecture</dt><dd>{CATEGORIES[e.category]}</dd><dt>Developer</dt><dd>{e.developer ?? 'Not recorded'}</dd>
          <dt>Licence</dt><dd>{e.license}</dd><dt>Source</dt><dd>{e.repositoryUrl ? <a href={e.repositoryUrl} rel="noreferrer" target="_blank">{e.repositoryUrl}</a> : 'Not recorded'}</dd>
        </dl>
        {adding && <BuildForm engineId={id} onDone={() => { setAdding(false); refresh(); }} />}
        {error && <p className="notice bad" role="alert">{error}</p>}
        <h2>Builds</h2>
        {e.versions.length === 0 && <p className="empty">No builds yet. A build ties a version number to exact files and their hashes.</p>}
        {e.versions.map(({ version, build: b }) => (
          <section key={b.id} className="build">
            <h3>{version}, {b.label} <Status value={b.status} /></h3>
            <p className="muted">{ENVIRONMENTS[b.environment]}. {b.platforms}.</p>
            {b.status === 'approved' && <p>Self-test: {String(b.capabilities.idName)}. Multiple lines {b.capabilities.multipv ? 'yes' : 'no'}, single-move search {b.capabilities.searchmoves ? 'yes' : 'no'}, win/draw/loss {b.capabilities.wdl ? 'yes' : 'no'}, repeat search {b.capabilities.repeatable === 'exact' ? 'identical' : 'differed'}.</p>}
            {b.environment === 'native' && b.status === 'registered' && <p className="muted">A native build is approved by the command-line worker on a computer that has the engine: <code>UCRN_ADMIN_SECRET=… node dist/reference-worker.mjs --server {location.origin} --native FILE --approve-build {b.id}</code>. It checks the file against the hash above, runs the self-test and records the result.</p>}
            {b.environment === 'native' && b.status === 'approved' && <p className="muted">Runs only in the command-line worker, from a file whose SHA-256 is exactly the one above, which the person running it chose and got from the engine's own source.</p>}
            {b.status === 'registered' && b.environment !== 'native' && builds.data && !builds.data.items.find(x => x.id === b.id)?.runtime && <p className="muted">These files do not match anything shipped with this release, so this build cannot run here.</p>}
            <p>Source of files: {b.provenance}</p>
            {b.requirements && <p>Requirements: {b.requirements}</p>}
            <ul className="hashes">{b.files.map(f => <li key={f.path}>{f.path} ({f.role}, {f.sizeBytes.toLocaleString()} bytes)<code>{f.sha256}</code></li>)}</ul>
            {admin && b.status === 'registered' && builds.data?.items.filter(x => x.id === b.id && x.runtime).map(x => <Approve key={x.id} build={x} onDone={refresh} />)}{' '}
            {admin && b.status !== 'revoked' && <button onClick={async () => {
              if (!confirm(`Revoke build “${version}, ${b.label}”? It cannot be selected in new experiments, and this cannot be undone.`)) return;
              try { setError(''); await api(`/builds/${b.id}/revoke`, { method: 'POST' }); refresh(); } catch (x) { setError((x as Error).message); }
            }}>Revoke build</button>}
          </section>
        ))}
      </>
    )}</Loaded>
  );
}
