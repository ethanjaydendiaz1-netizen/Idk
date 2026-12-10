import { useEffect, useState, type FormEvent } from 'react';
import { api, Field, Loaded, useLoad, when } from './lib.tsx';
import { REVIEWER, reviewerToken } from './proposals.tsx';

interface Reviewer { id: string; name: string; createdAt: number; revokedAt: number | null }
interface Owner { host: string; owner: string; approvedAt: number }

/** Reviewers approve a fork owner once, so the owner's changes are built by volunteers; they can also reject and record upstream merges. */
export function Reviewers({ admin }: { admin: boolean }) {
  const [me, setMe] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const check = (t: string) => api<{ name: string }>('/reviewers/me', { method: 'POST', headers: { authorization: `Bearer ${t}` } });
  useEffect(() => { const t = reviewerToken(); if (t) check(t).then(r => setMe(r.name), () => sessionStorage.removeItem(REVIEWER)); }, []);
  async function signIn(e: FormEvent) {
    e.preventDefault(); setError('');
    try { const r = await check(token.trim()); sessionStorage.setItem(REVIEWER, token.trim()); setToken(''); setMe(r.name); } catch (x) { setError((x as Error).message); }
  }
  return <>
    <h2>Reviewer</h2>
    <p className="muted">Reviewers read a fork’s first submitted change before volunteers build anything from that fork. The token stays in this tab only.</p>
    {me ? <><p>Signed in as reviewer {me}.</p><button onClick={() => { sessionStorage.removeItem(REVIEWER); setMe(null); }}>Sign out</button></>
      : <form onSubmit={signIn} className="form narrow"><Field label="Reviewer token" wide><input type="password" autoComplete="off" required value={token} onChange={e => setToken(e.target.value)} placeholder="ucrn_rv_…" /></Field><button className="primary">Use reviewer token</button></form>}
    {error && <p className="notice bad" role="alert">{error}</p>}
    {(admin || me) && <TrustedOwners />}
    {admin && <ManageReviewers />}
  </>;
}

function TrustedOwners() {
  const [open, setOpen] = useState(false);
  return <details onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}><summary>Trusted fork owners</summary>{open && <OwnerList />}</details>;
}

function OwnerList() {
  const q = useLoad<{ items: Owner[] }>('/trusted-owners');
  const [error, setError] = useState('');
  const revoke = async (o: Owner) => {
    setError('');
    const t = reviewerToken();
    try { await api('/trusted-owners/revoke', { method: 'POST', body: JSON.stringify({ host: o.host, owner: o.owner }), ...(t ? { headers: { authorization: `Bearer ${t}` } } : {}) }); q.reload(); }
    catch (e) { setError((e as Error).message); }
  };
  return <>
    <Loaded q={q}>{d => d.items.length === 0 ? <p className="muted">None yet.</p> : <ul className="log">{d.items.map(o => <li key={o.host + o.owner}>
      {o.host}/{o.owner} <small className="muted">since {when(o.approvedAt)}</small> <button onClick={() => revoke(o)}>Revoke</button></li>)}</ul>}</Loaded>
    {error && <p className="notice bad" role="alert">{error}</p>}
  </>;
}

function ManageReviewers() {
  const [open, setOpen] = useState(false);
  return <details onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}><summary>Reviewers (administrator)</summary>{open && <ReviewerList />}</details>;
}

/** Loaded only when opened, so signing out never leaves an administrator-only request behind. */
function ReviewerList() {
  const q = useLoad<{ items: Reviewer[] }>('/reviewers');
  const [name, setName] = useState('');
  const [made, setMade] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState('');
  return <>
    <form className="form narrow" onSubmit={async e => {
      e.preventDefault(); setError('');
      try { setMade(await api<{ name: string; token: string }>('/reviewers', { method: 'POST', body: JSON.stringify({ name }) })); setName(''); q.reload(); }
      catch (x) { setError((x as Error).message); }
    }}>
      <Field label="New reviewer’s name"><input value={name} onChange={e => setName(e.target.value)} maxLength={80} required /></Field>
      <button className="primary">Add reviewer</button>
    </form>
    {made && <div className="notice good" role="status">Token for {made.name}, shown once. Send it to them privately:<p className="key">{made.token}</p></div>}
    {error && <p className="notice bad" role="alert">{error}</p>}
    <Loaded q={q}>{d => <ul className="log">{d.items.map(r => <li key={r.id}>{r.name} <small className="muted">added {when(r.createdAt)}{r.revokedAt && <>, revoked {when(r.revokedAt)}</>}</small>
      {!r.revokedAt && <button onClick={async () => { try { await api(`/reviewers/${r.id}/revoke`, { method: 'POST' }); q.reload(); } catch (x) { setError((x as Error).message); } }}>Revoke</button>}</li>)}</ul>}</Loaded>
  </>;
}
