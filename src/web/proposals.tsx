import { useEffect, useState } from 'react';
import { rewardKey, useCosmetics } from './cosmetics.ts';
import { api, CreateForm, Field, Loaded, useLoad, when } from './lib.tsx';
import { BADGE_NAMES } from './rewards.tsx';

interface Mainline {
  engineId: string; engine: string; buildId: string; build: string; repoUrl: string; commit: string; bench: number; upstreamUrl: string;
  proposalId: string | null; title: string | null; author: string | null; note: string; setAt: number;
}
interface Policy { movetimeMs: number; games: number; elo0: number; elo1: number; alpha: number; beta: number; confirmFactor: number; randomPlies: number; maxWorkerShare: number; perOwnerOpen: number; paused: boolean }
type State = 'submitted' | 'testing' | 'rejected' | 'failed' | 'passed' | 'upstream' | 'accepted' | 'declined';
interface Proposal {
  id: string; engineId: string; engine: string; title: string; description: string; author: string | null; badges: string[]; repoUrl: string; owner: string;
  commit: string; bench: number; screeningId: string | null; confirmationId: string | null; status: State; note: string;
  upstreamUrl: string | null; upstreamPr: number | null; createdAt: number; updatedAt: number;
}

/** GitLab puts its tree, commit and archive pages under /-/. Only https addresses on three known hosts are ever stored (schemas.ts). */
const page = (repo: string, kind: 'tree' | 'commit', ref: string) => `${repo}${repo.startsWith('https://gitlab.com/') ? '/-' : ''}/${kind}/${encodeURIComponent(ref)}`;
const zip = (repo: string, commit: string) => repo.startsWith('https://gitlab.com/') ? `${repo}/-/archive/${commit}/source-${commit}.zip` : `${repo}/archive/${commit}.zip`;
const ext = { target: '_blank', rel: 'noopener noreferrer nofollow' } as const;
const LABEL: Record<State, string> = {
  submitted: 'waiting for a reviewer', testing: 'testing', rejected: 'rejected', failed: 'did not pass', passed: 'passed: send it upstream',
  upstream: 'sent upstream', accepted: 'merged upstream', declined: 'not merged upstream',
};

/** The reviewer token from Settings, kept for this tab only. */
export const REVIEWER = 'ucrn-reviewer';
export const reviewerToken = () => sessionStorage.getItem(REVIEWER);
const asReviewer = (): RequestInit => { const t = reviewerToken(); return t ? { headers: { authorization: `Bearer ${t}` } } : {}; };

function SubmitForm({ mains, done }: { mains: Mainline[]; done: () => void }) {
  const { key } = useCosmetics();
  const [f, setF] = useState({ engineId: mains[0]?.engineId ?? '', title: '', repoUrl: '', commit: '', bench: '', author: '', description: '' });
  const [sent, setSent] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return <>
    {sent && <p className="notice good" role="status">{sent}</p>}
    <CreateForm path="/proposals" submit="Submit for testing"
      body={() => ({ engineId: f.engineId, title: f.title, repoUrl: f.repoUrl, commit: f.commit, bench: Number(f.bench), description: f.description,
        ...(f.author.trim() ? { author: f.author } : {}), ...(rewardKey() ? { rewardKey: rewardKey() } : {}) })}
      onDone={r => { setSent(r.status === 'testing' ? 'Submitted. Your fork is already trusted, so the test has started.' : 'Submitted. It waits for a reviewer to look at your fork once; later changes from it are tested at once.'); setF({ ...f, title: '', commit: '', bench: '', description: '' }); done(); }}>
      <Field label="Engine"><select value={f.engineId} onChange={set('engineId')}>{mains.map(m => <option key={m.engineId} value={m.engineId}>{m.engine}</option>)}</select></Field>
      <Field label="What the change does" hint="One line, like a commit title."><input value={f.title} onChange={set('title')} maxLength={120} required /></Field>
      <Field label="Your fork" hint="https address on GitHub, GitLab or Codeberg."><input value={f.repoUrl} onChange={set('repoUrl')} placeholder="https://github.com/you/Stockfish" required /></Field>
      <Field label="Commit id" hint="The full 40-character id of the commit with your change."><input value={f.commit} onChange={set('commit')} maxLength={40} spellCheck={false} required /></Field>
      <Field label="Bench" hint="The node count ./stockfish bench prints for your commit."><input value={f.bench} onChange={set('bench')} inputMode="numeric" pattern="[0-9]+" required /></Field>
      <Field label="Your name (optional, public)" hint="Shown with the result. Not verified."><input value={f.author} onChange={set('author')} maxLength={80} /></Field>
      <Field label="Details (optional)" wide><textarea value={f.description} onChange={set('description')} maxLength={2000} rows={3} /></Field>
    </CreateForm>
    <p className="muted">{key ? <>Points for this change go to <a href="#/rewards">your reward key</a>.</> : <>No reward key in this browser, so this change earns no points. <a href="#/rewards">Create one first</a> if you want them.</>}</p>
  </>;
}

function SendUpstream({ p, done }: { p: Proposal; done: () => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  if (!p.upstreamUrl) return null;
  const compare = p.upstreamUrl.startsWith('https://github.com/') ? `${p.upstreamUrl}/compare/master...${p.owner}:${p.commit}` : p.upstreamUrl;
  return <div className="actions">
    <a className="button" href={compare} {...ext}>Open a pull request upstream</a>
    <input aria-label={`Pull request address for ${p.title}`} value={url} onChange={e => setUrl(e.target.value)} placeholder={`${p.upstreamUrl}/pull/…`} />
    <button disabled={!url.trim()} onClick={async () => {
      setError('');
      try { await api(`/proposals/${p.id}/upstream`, { method: 'POST', body: JSON.stringify({ url }) }); done(); } catch (e) { setError((e as Error).message); }
    }}>Link pull request</button>
    {error && <p className="notice bad" role="alert">{error}</p>}
  </div>;
}

function ReviewRow({ p, done }: { p: Proposal; done: () => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const act = async (path: string, body: object) => {
    setError('');
    try { const o = asReviewer(); await api(`/proposals/${p.id}/${path}`, { ...o, method: 'POST', body: JSON.stringify(body) }); done(); }
    catch (e) { setError((e as Error).message); }
  };
  if (!['submitted', 'passed', 'upstream', 'declined'].includes(p.status)) return null;
  return <div className="actions">
    {p.status === 'submitted' && <button className="primary" onClick={() => act('approve', {})}>Trust {p.owner} and test</button>}
    <input aria-label={`Note for ${p.title}`} value={note} onChange={e => setNote(e.target.value)} placeholder={p.status === 'submitted' ? 'Reason for rejecting' : 'Where it was merged'} maxLength={300} />
    {p.status === 'submitted' ? <button onClick={() => act('reject', { note })} disabled={!note.trim()}>Reject</button>
      : <button onClick={() => act('accept', { note })} disabled={!note.trim()}>Mark merged upstream</button>}
    {error && <p className="notice bad" role="alert">{error}</p>}
  </div>;
}

function SetMainline({ done }: { done: () => void }) {
  const engines = useLoad<{ items: { id: string; name: string }[] }>('/engines');
  const [f, setF] = useState({ engineId: '', repoUrl: 'https://github.com/official-stockfish/Stockfish', commit: '', bench: '', upstreamUrl: 'https://github.com/official-stockfish/Stockfish', note: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return <details><summary>Set a main line (administrator)</summary>
    <p className="muted">The commit people fork and every change is tested against. For Stockfish, a commit of official master, with the bench from its commit message.
      It moves by itself when a linked pull request is merged upstream and the merge commit gives its bench.</p>
    <Loaded q={engines}>{e => <CreateForm path="/mainline" submit="Set main line" body={() => ({ ...f, bench: Number(f.bench) })} onDone={done}>
      <Field label="Engine"><select value={f.engineId} onChange={set('engineId')} required><option value="">Choose…</option>{e.items.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label="Repository people fork"><input value={f.repoUrl} onChange={set('repoUrl')} required /></Field>
      <Field label="Commit id"><input value={f.commit} onChange={set('commit')} maxLength={40} spellCheck={false} required /></Field>
      <Field label="Bench"><input value={f.bench} onChange={set('bench')} inputMode="numeric" required /></Field>
      <Field label="Engine’s own repository" hint="Where passing changes are sent as pull requests."><input value={f.upstreamUrl} onChange={set('upstreamUrl')} required /></Field>
      <Field label="Note (optional)" wide><input value={f.note} onChange={set('note')} maxLength={300} /></Field>
    </CreateForm>}</Loaded>
  </details>;
}

/** Changes to engines proposed as fork commits, tested strictly by the network, then sent to the engine's own project. */
export function Proposals({ admin }: { admin: boolean }) {
  const mains = useLoad<{ current: Mainline[]; policy: Policy | null }>('/mainline');
  const list = useLoad<{ items: Proposal[] }>('/proposals');
  const [reviewer, setReviewer] = useState(false);
  useEffect(() => { if (reviewerToken()) api('/reviewers/me', { ...asReviewer(), method: 'POST' }).then(() => setReviewer(true), () => setReviewer(false)); }, []);
  const reload = () => { mains.reload(); list.reload(); };
  return (
    <section aria-label="Improve an engine" className="panel">
      <h2>Improve an engine</h2>
      <p className="muted">Download the main line, make the engine stronger or its code cleaner, and submit your commit. Volunteers’ desktop workers build it
        and play it against the main line under a strict two-stage test. If it passes, you send it to the engine’s own project as a pull request, and
        if they merge it you earn <a href="#/rewards">rewards</a>.</p>
      <h3>1. Get the main line</h3>
      <Loaded q={mains}>{m => m.current.length === 0
        ? <p className="muted">No main line yet. An administrator sets one, normally a commit of{' '}
            <a href="https://github.com/official-stockfish/Stockfish" {...ext}>official-stockfish/Stockfish</a> master.</p>
        : <ul className="log">{m.current.map(c => <li key={c.engineId}>
            <strong>{c.engine}</strong> · <a href={page(c.repoUrl, 'tree', c.commit)} {...ext}>{c.repoUrl.replace(/^https:\/\//, '')} at {c.commit.slice(0, 10)}</a> · bench {c.bench}
            <div className="actions"><a className="button" href={`${c.repoUrl}/fork`} {...ext}>Fork on {new URL(c.repoUrl).host}</a><a className="button" href={zip(c.repoUrl, c.commit)} {...ext}>Download source (zip)</a></div>
            <small>{c.proposalId ? <>Moved {when(c.setAt)} after “{c.title}”{c.author && <> by {c.author}</>} was merged upstream.</> : <>Set {when(c.setAt)}.</>}{c.note && <> {c.note}</>}</small>
          </li>)}</ul>}</Loaded>
      <h3>2. Change, build, check</h3>
      <ol className="steps">
        <li>Fork the repository and check out the main line commit: <code>git checkout &lt;commit&gt;</code>, then a new branch.</li>
        <li>Make one change: a search or evaluation idea, a speed-up, or a clean-up that keeps the same play. Only files in <code>src</code> may change.</li>
        <li>Build it (<code>make -j build</code> in <code>src</code>) and run <code>./stockfish bench</code>. Put the node count in the commit message as <code>Bench: 1234567</code>, as Stockfish does.</li>
        <li>Push the commit to your fork and submit it below.</li>
      </ol>
      <h3>3. The test</h3>
      <Loaded q={mains}>{m => m.policy ? <p className="muted">Each change plays the main line at {m.policy.movetimeMs} ms a move, up to {m.policy.games} games, as a sequential test
        that stops when it is sure: is the change at least {m.policy.elo1} Elo stronger, or no stronger than {m.policy.elo0}? Error rates {m.policy.alpha} and {m.policy.beta}.
        A pass starts a confirmation {m.policy.confirmFactor} times longer, and both must pass.{m.policy.maxWorkerShare < 1 && <> No single computer may play more than {Math.round(m.policy.maxWorkerShare * 100)}% of a stage’s games, so several volunteers must agree.</>} A clean-up that plays no stronger will not pass; this test only looks for gains. This is stricter in one way than Stockfish’s own testing and looser in another: fewer games, at one time control.
        It is not <a href="https://tests.stockfishchess.org" {...ext}>fishtest</a>, and passing here does not get a change into Stockfish.</p>
        : <p className="notice bad">The test settings on this server are not valid, so tests cannot start.</p>}</Loaded>
      <p className="muted">Only desktop workers started with <code>--community-patches</code> build and run submitted code, inside a sandbox with no network and no access to
        their files. The first change from a fork waits until a reviewer has looked at that fork; after that, its changes are tested at once.</p>
      <h3>4. Submit</h3>
      <Loaded q={mains}>{m => m.policy?.paused ? <p className="notice bad" role="status">Submissions are paused by the site owner for now.</p> : m.policy ? <p className="muted">At most {m.policy.perOwnerOpen} changes per fork can wait or be tested at once.</p> : null}</Loaded>
      <Loaded q={mains}>{m => m.current.length > 0 ? <SubmitForm mains={m.current} done={list.reload} /> : <p className="muted">Waiting for a main line.</p>}</Loaded>
      {admin && <SetMainline done={reload} />}
      <h3>Changes</h3>
      <Loaded q={list}>{l => l.items.length === 0 ? <p className="muted">None yet.</p> : <ul className="log">{l.items.map(p => <li key={p.id}>
        <strong>{p.title}</strong> <span className={`status s-${p.status}`}>{LABEL[p.status]}</span>
        {p.badges.map(b => <span key={b} className="badge">{BADGE_NAMES[b] ?? b}</span>)}
        <br /><small>{p.engine}{p.author && <> · by {p.author}</>} · {when(p.createdAt)} · <a href={page(p.repoUrl, 'commit', p.commit)} {...ext}>{p.owner}@{p.commit.slice(0, 10)}</a> · bench {p.bench}
          {p.screeningId && <> · <a href={`#/experiments/${p.screeningId}`}>Screening</a></>}{p.confirmationId && <> · <a href={`#/experiments/${p.confirmationId}`}>Confirmation</a></>}
          {p.upstreamPr && p.upstreamUrl && <> · <a href={`${p.upstreamUrl}/pull/${p.upstreamPr}`} {...ext}>Pull request #{p.upstreamPr}</a></>}</small>
        {p.note && <><br /><small>{p.note}</small></>}
        {p.status === 'passed' && <SendUpstream p={p} done={reload} />}
        {(admin || reviewer) && <ReviewRow p={p} done={reload} />}
      </li>)}</ul>}</Loaded>
    </section>
  );
}
