import { useState } from 'react';
import { api, CreateForm, Field, Loaded, Status, useLoad, when } from './lib.tsx';

interface Mainline { engineId: string; engine: string; buildId: string; build: string; repoUrl: string; sourceRef: string; proposalId: string | null; title: string | null; author: string | null; shippedAt: number }
interface Proposal {
  id: string; engineId: string; engine: string; title: string; description: string; author: string | null; repoUrl: string; commit: string;
  base: string | null; candidate: string | null; screeningId: string | null; confirmationId: string | null; breakthroughId: string | null;
  status: 'submitted' | 'testing' | 'rejected' | 'failed' | 'shipped' | 'needs_rebase'; note: string; createdAt: number; updatedAt: number;
}
interface Build { id: string; engine: string; version: string; label: string; status: string }

/** GitLab puts its tree and commit pages under /-/. Only https addresses on three known hosts are ever stored (schemas.ts). */
const page = (repo: string, kind: 'tree' | 'commit', ref: string) => `${repo}${repo.startsWith('https://gitlab.com/') ? '/-' : ''}/${kind}/${encodeURIComponent(ref)}`;
const ext = { target: '_blank', rel: 'noopener noreferrer nofollow' } as const;
const LABEL: Record<Proposal['status'], string> = {
  submitted: 'waiting for review', testing: 'testing', rejected: 'rejected', failed: 'did not pass', shipped: 'shipped', needs_rebase: 'needs rebase',
};

function SubmitForm({ mains, done }: { mains: Mainline[]; done: () => void }) {
  const [f, setF] = useState({ engineId: mains[0]?.engineId ?? '', title: '', repoUrl: '', commit: '', author: '', description: '' });
  const [sent, setSent] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return <>
    {sent && <p className="notice good" role="status">Submitted. It is listed below as waiting for review.</p>}
    <CreateForm path="/proposals" submit="Submit for testing"
      body={() => ({ engineId: f.engineId, title: f.title, repoUrl: f.repoUrl, commit: f.commit, description: f.description, ...(f.author.trim() ? { author: f.author } : {}) })}
      onDone={r => { setSent(r.id); setF({ ...f, title: '', commit: '', description: '' }); done(); }}>
      <Field label="Engine"><select value={f.engineId} onChange={set('engineId')}>{mains.map(m => <option key={m.engineId} value={m.engineId}>{m.engine}</option>)}</select></Field>
      <Field label="What the change does" hint="One line, like a commit title."><input value={f.title} onChange={set('title')} maxLength={120} required /></Field>
      <Field label="Your fork" hint="https address on GitHub, GitLab or Codeberg."><input value={f.repoUrl} onChange={set('repoUrl')} placeholder="https://github.com/you/Stockfish" required /></Field>
      <Field label="Commit id" hint="The full 40-character id of the commit with your change."><input value={f.commit} onChange={set('commit')} maxLength={40} spellCheck={false} required /></Field>
      <Field label="Your name (optional, public)" hint="Shown with the result. Not verified."><input value={f.author} onChange={set('author')} maxLength={80} /></Field>
      <Field label="Details (optional)" wide><textarea value={f.description} onChange={set('description')} maxLength={2000} rows={3} /></Field>
    </CreateForm>
  </>;
}

function AdminRow({ p, done }: { p: Proposal; done: () => void }) {
  const [experimentId, setExperimentId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const act = async (path: string, body: object) => {
    setError('');
    try { await api(`/proposals/${p.id}/${path}`, { method: 'POST', body: JSON.stringify(body) }); done(); }
    catch (e) { setError((e as Error).message); }
  };
  if (!['submitted', 'testing', 'needs_rebase'].includes(p.status)) return null;
  return <div className="actions">
    {p.status === 'submitted' && <>
      <input aria-label={`Experiment that tests ${p.title}`} value={experimentId} onChange={e => setExperimentId(e.target.value.trim())} placeholder="exp_… (two-stage match)" />
      <button onClick={() => act('test', { experimentId })} disabled={!experimentId}>Link test</button>
    </>}
    <input aria-label={`Reason for rejecting ${p.title}`} value={note} onChange={e => setNote(e.target.value)} placeholder="Reason" maxLength={500} />
    <button onClick={() => act('reject', { note })} disabled={!note.trim()}>Reject</button>
    {error && <p className="notice bad" role="alert">{error}</p>}
  </div>;
}

function SetMainline({ done }: { done: () => void }) {
  const builds = useLoad<{ items: Build[] }>('/builds');
  const [f, setF] = useState({ buildId: '', repoUrl: 'https://github.com/official-stockfish/Stockfish', sourceRef: 'sf_19' });
  return <details><summary>Set a main line (administrator)</summary>
    <p className="muted">Starts or resets an engine’s main line at an approved build. Give the source it was built from, so people fork the same code.</p>
    <Loaded q={builds}>{b => <CreateForm path="/mainline" submit="Set main line" body={() => f} onDone={done}>
      <Field label="Build"><select value={f.buildId} onChange={e => setF({ ...f, buildId: e.target.value })} required>
        <option value="">Choose…</option>{b.items.filter(x => x.status === 'approved').map(x => <option key={x.id} value={x.id}>{x.engine} {x.version} ({x.label})</option>)}</select></Field>
      <Field label="Source repository"><input value={f.repoUrl} onChange={e => setF({ ...f, repoUrl: e.target.value })} required /></Field>
      <Field label="Tag, branch or commit"><input value={f.sourceRef} onChange={e => setF({ ...f, sourceRef: e.target.value })} required /></Field>
    </CreateForm>}</Loaded>
  </details>;
}

/** Changes to engines proposed as fork commits, tested by two-stage matches, and shipped to the main line when they pass. */
export function Proposals({ admin }: { admin: boolean }) {
  const mains = useLoad<{ current: Mainline[]; history: Mainline[] }>('/mainline');
  const list = useLoad<{ items: Proposal[] }>('/proposals');
  const reload = () => { mains.reload(); list.reload(); };
  return (
    <section aria-label="Improve an engine" className="panel">
      <h2>Improve an engine</h2>
      <p className="muted">Change an engine’s source code and let the network test it. A change that wins a screening match and the automatic confirmation
        match <strong>ships</strong>: it becomes the main line here, and every later change is tested against it.</p>
      <h3>Start from the main line</h3>
      <Loaded q={mains}>{m => m.current.length === 0
        ? <p className="muted">No main line yet: an administrator chooses the starting build. For Stockfish that is normally the official source,{' '}
            <a href={page('https://github.com/official-stockfish/Stockfish', 'tree', 'sf_19')} {...ext}>official-stockfish/Stockfish at sf_19</a>, the code of the Stockfish 19 build this site runs.</p>
        : <ul className="log">{m.current.map(c => <li key={c.engineId}>
            <strong>{c.engine}</strong>: {c.build} · fork <a href={page(c.repoUrl, 'tree', c.sourceRef)} {...ext}>{c.repoUrl.replace(/^https:\/\//, '')} at {c.sourceRef.length === 40 ? c.sourceRef.slice(0, 10) : c.sourceRef}</a>
            <br /><small>{c.proposalId ? <>Shipped {when(c.shippedAt)} from “{c.title}”{c.author && <> by {c.author}</>}.</> : <>Starting point, set {when(c.shippedAt)}.</>}</small>
          </li>)}</ul>}</Loaded>
      <ol className="steps">
        <li>Fork that repository and check out the main line’s tag or commit.</li>
        <li>Make one change. For Stockfish, build it (<code>make -j build</code> in <code>src</code>) and run <code>./stockfish bench</code> to check it still works.</li>
        <li>Push the commit to your fork and submit it below. Only the address and commit id are stored; nothing is downloaded or run automatically.</li>
        <li>An administrator reads the change, builds it and approves the build. Then a two-stage match plays it against the main line on contributors’ computers.</li>
        <li>If both stages pass and the main line has not moved meanwhile, it ships. If another change shipped first, rebase onto the new main line and submit again.</li>
      </ol>
      <p className="muted">Shipping here does not change Stockfish itself. A change gets into official Stockfish only by passing that project’s own testing
        (<a href="https://tests.stockfishchess.org" {...ext}>fishtest</a>) and review.</p>
      <Loaded q={mains}>{m => m.current.length > 0 && <SubmitForm mains={m.current} done={list.reload} />}</Loaded>
      {admin && <SetMainline done={reload} />}
      <h3>Proposals</h3>
      <Loaded q={list}>{l => l.items.length === 0 ? <p className="muted">None yet.</p> : <ul className="log">{l.items.map(p => <li key={p.id}>
        <strong>{p.title}</strong> <span className={`status s-${p.status}`}>{LABEL[p.status]}</span>
        <br /><small>{p.engine}{p.author && <> · by {p.author}</>} · {when(p.createdAt)} · <a href={page(p.repoUrl, 'commit', p.commit)} {...ext}>{p.commit.slice(0, 10)}</a>
          {p.screeningId && <> · <a href={`#/experiments/${p.screeningId}`}>Screening</a></>}{p.confirmationId && <> · <a href={`#/experiments/${p.confirmationId}`}>Confirmation</a></>}</small>
        {p.note && <><br /><small>{p.note}</small></>}
        {admin && <AdminRow p={p} done={reload} />}
      </li>)}</ul>}</Loaded>
    </section>
  );
}
