import { useState } from 'react';
import { MAX_IMPORT } from '../shared/schemas.ts';
import { api, Board, CreateForm, Field, Loaded, RequestError, useLoad, when } from './lib.tsx';

interface Dataset { id: string; name: string; description: string; source: string; license: string; redistributable: boolean; experimentId: string | null; positionCount: number; frozen: boolean; frozenAt: number | null; checksum: string | null; createdAt: number }
interface Detail extends Dataset { itemsHidden: boolean; items: { seq: number; fen: string; key: string; note: { score?: number; scorer?: string; position?: number } | null }[]; nextOffset: number | null }

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');

/** The two questions that decide what may be done with a dataset. Neither has a default. */
function Terms({ values, set }: { values: { license: string; redistributable: string }; set: (k: 'license' | 'redistributable', v: string) => void }) {
  return (
    <>
      <Field label="Licence or terms" hint="For example CC0-1.0, or “my own games”. Say where the positions came from and what you may do with them."><input required maxLength={100} value={values.license} onChange={e => set('license', e.target.value)} /></Field>
      <Field label="May these positions be given to anyone who asks?" hint="If not, only the description and the count are shown, and nobody can export it.">
        <select required value={values.redistributable} onChange={e => set('redistributable', e.target.value)}>
          <option value="">Choose…</option><option value="yes">Yes, anyone may have them</option><option value="no">No, keep the positions private</option>
        </select>
      </Field>
    </>
  );
}

export function Datasets({ admin }: { admin: boolean }) {
  const q = useLoad<{ items: Dataset[] }>('/datasets');
  const [f, setF] = useState({ name: '', description: '', source: '', license: '', redistributable: '' });
  return (
    <>
      <header className="page"><h1>Datasets</h1></header>
      <p className="muted">Sets of positions to reuse in experiments. Each position is stored once, however many datasets contain it. Freeze a dataset to give it a checksum that fixes its contents.</p>
      <Loaded q={q}>{({ items }) => items.length === 0 ? <div className="empty"><h2>No datasets yet</h2><p>{admin ? 'Create one below, or save the positions a disagreement-lab experiment ranked highest.'
        : <>When the site’s owner saves a set of positions, it is listed here and, where its licence allows, you can download it. Until then, there are thousands of positions to solve on the <a href="#/puzzles">Puzzles</a> page.</>}</p></div> : (
        <div className="scroll"><table aria-label="Datasets">
          <thead><tr><th>Name</th><th>Positions</th><th>Licence</th><th>State</th><th>Export</th></tr></thead>
          <tbody>{items.map(d => <tr key={d.id}>
            <td><a href={`#/datasets/${d.id}`}>{d.name}</a></td><td>{d.positionCount}</td><td>{d.license}</td>
            <td>{d.frozen ? 'Frozen' : 'Open'}</td><td>{!d.redistributable ? 'Not allowed' : d.frozen ? 'Available' : 'After freezing'}</td>
          </tr>)}</tbody>
        </table></div>
      )}</Loaded>
      {admin && <>
        <h2>New dataset</h2>
        <CreateForm path="/datasets" submit="Create dataset" body={() => ({ name: f.name, description: f.description, source: f.source, license: f.license, redistributable: f.redistributable === 'yes' })}
          onDone={r => { location.hash = `#/datasets/${r.id}`; }}>
          <Field label="Name"><input required maxLength={120} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Where the positions come from" hint="A source you can name: a file, a site, a person."><input required maxLength={300} value={f.source} onChange={e => setF({ ...f, source: e.target.value })} /></Field>
          <Terms values={f} set={(k, v) => setF({ ...f, [k]: v })} />
          <Field label="Description" wide><textarea maxLength={2000} rows={3} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
        </CreateForm>
      </>}
    </>
  );
}

export function DatasetDetail({ id, admin }: { id: string; admin: boolean }) {
  const [offset, setOffset] = useState(0);
  const q = useLoad<Detail>(`/datasets/${id}?offset=${offset}`);
  const [pick, setPick] = useState('');
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(job: () => Promise<string>) {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, text: await job() }); q.reload(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(false); }
  }
  const importText = () => run(async () => {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) throw new Error('Paste at least one position, one FEN per line.');
    const total = { added: 0, duplicates: 0, newToRegistry: 0 };
    for (let i = 0; i < lines.length; i += MAX_IMPORT) {
      const r = await api<typeof total>(`/datasets/${id}/positions`, { method: 'POST', body: JSON.stringify({ fens: lines.slice(i, i + MAX_IMPORT) }) });
      total.added += r.added; total.duplicates += r.duplicates; total.newToRegistry += r.newToRegistry;
    }
    setText('');
    return `${total.added} added, ${total.duplicates} already in this dataset (ignored). ${total.newToRegistry} had never been stored before.`;
  });
  const freeze = () => run(async () => { await api(`/datasets/${id}/freeze`, { method: 'POST', body: '{}' }); return 'Frozen. The checksum below now identifies exactly these positions.'; });
  /** Downloads every page and checks the whole against the checksum the server published, before offering the file. */
  const download = (d: Dataset) => run(async () => {
    let body = '', next = '0', header = '';
    while (next !== '') {
      const res = await fetch(`/api/datasets/${id}/export?offset=${next}`);
      if (!res.ok) throw new RequestError((await res.json().catch(() => null))?.error?.message ?? `The export failed (${res.status}).`, res.status);
      body += await res.text(); header = res.headers.get('x-dataset-checksum') ?? ''; next = res.headers.get('x-next-offset') ?? '';
    }
    const actual = await sha256(body);
    if (actual !== d.checksum || actual !== header) throw new Error('The downloaded file does not match the dataset’s checksum, so it was not saved. Try again.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type: 'application/x-ndjson' }));
    a.download = `${d.name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'dataset'}.ndjson`;
    a.click(); URL.revokeObjectURL(a.href);
    return 'Downloaded and checked against the checksum.';
  });

  return (
    <Loaded q={q}>{d => {
      const shown = d.items.find(i => i.fen === pick) ?? d.items[0];
      return (
        <>
          <header className="page"><h1>{d.name}</h1><span className={`status s-${d.frozen ? 'completed' : 'draft'}`}>{d.frozen ? 'frozen' : 'open'}</span></header>
          {d.description && <p>{d.description}</p>}
          <dl className="facts">
            <dt>Positions</dt><dd>{d.positionCount}</dd>
            <dt>Source</dt><dd>{d.source}{d.experimentId && <> (<a href={`#/experiments/${d.experimentId}`}>experiment</a>)</>}</dd>
            <dt>Licence</dt><dd>{d.license}</dd>
            <dt>Redistribution</dt><dd>{d.redistributable ? 'Allowed' : 'Not allowed: the positions are not shown and cannot be exported'}</dd>
            <dt>Created</dt><dd>{when(d.createdAt)}</dd>
            {d.frozen && <><dt>Frozen</dt><dd>{when(d.frozenAt!)}</dd><dt>SHA-256 checksum</dt><dd className="mono" style={{ overflowWrap: 'anywhere' }}>{d.checksum}</dd></>}
          </dl>
          {msg && <p className={msg.ok ? 'notice' : 'notice bad'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
          {d.redistributable && d.frozen && <p><button className="primary" disabled={busy} onClick={() => download(d)}>{busy ? 'Working…' : 'Download (NDJSON)'}</button> <span className="muted">One position per line. The file is checked against the checksum before it is saved.</span></p>}
          {d.redistributable && !d.frozen && <p className="muted">It can be exported once it is frozen.</p>}

          {d.itemsHidden ? <p className="notice">The owner has not allowed these positions to be shown or handed out.</p> : d.items.length === 0 ? <p className="empty">No positions yet.</p> : (
            <>
              <h2>Positions</h2>
              <div className="analysis">
                <div className="scroll"><table aria-label="Positions">
                  <thead><tr><th>#</th><th>Position</th><th>Lab score</th></tr></thead>
                  <tbody>{d.items.map(i => <tr key={i.seq} className={i.fen === shown?.fen ? 'chosen' : undefined}>
                    <td>{i.seq}</td><td><button className="link mono" aria-pressed={i.fen === shown?.fen} onClick={() => setPick(i.fen)} style={{ overflowWrap: 'anywhere', textAlign: 'left' }}>{i.fen}</button></td>
                    <td>{i.note?.score !== undefined ? i.note.score.toFixed(1) : '—'}</td>
                  </tr>)}</tbody>
                </table></div>
                {shown && <div><Board fen={shown.fen} /></div>}
              </div>
              <p>
                {offset > 0 && <button onClick={() => setOffset(Math.max(0, offset - 100))}>Previous 100</button>}{' '}
                {d.nextOffset !== null && <button onClick={() => setOffset(d.nextOffset!)}>Next 100</button>}
              </p>
            </>
          )}

          {admin && !d.frozen && <>
            <h2>Add positions</h2>
            <div className="form">
              <Field label="One FEN per line" hint="A position already in this dataset, in any move-number form, is ignored. Anything that is not a legal position stops the whole import." wide>
                <textarea rows={6} className="mono" value={text} onChange={e => setText(e.target.value)} spellCheck={false} />
              </Field>
              <button className="primary" disabled={busy} onClick={importText}>Add to dataset</button>
            </div>
            <h2>Freeze</h2>
            <p className="muted">Freezing cannot be undone. No position can be added or removed afterwards, and the checksum identifies exactly what is in the dataset.</p>
            <button disabled={busy || d.positionCount < 1} onClick={freeze}>Freeze this dataset</button>
          </>}
        </>
      );
    }}</Loaded>
  );
}

/** On a finished disagreement-lab experiment: keep the highest-ranked positions as a dataset. */
export function SaveAsDataset({ experimentId }: { experimentId: string }) {
  const [f, setF] = useState({ name: '', license: '', redistributable: '', minScore: '10' });
  return (
    <>
      <h2>Keep these positions</h2>
      <p className="muted">Save the positions scored at or above a threshold as a dataset, in ranked order, each with its score. Positions still being computed are not included.</p>
      <CreateForm path={`/experiments/${experimentId}/dataset`} submit="Create dataset"
        body={() => ({ name: f.name, license: f.license, redistributable: f.redistributable === 'yes', minScore: Number(f.minScore) })}
        onDone={r => { location.hash = `#/datasets/${r.id}`; }}>
        <Field label="Name"><input required maxLength={120} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Lowest score to keep" hint="0 to 100."><input type="number" min={0} max={100} step="any" required value={f.minScore} onChange={e => setF({ ...f, minScore: e.target.value })} /></Field>
        <Terms values={f} set={(k, v) => setF({ ...f, [k]: v })} />
      </CreateForm>
    </>
  );
}
