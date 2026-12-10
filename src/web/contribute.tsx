import { useEffect, useState } from 'react';
import { currentIdentity, pause, resume, setCreditName, setDuty, setWhileHidden, start, stop, useContribution, type Contribution } from './contribution.ts';
import { api, Board, Loaded, useLoad, when } from './lib.tsx';
import { Proposals } from './proposals.tsx';

interface Breakthrough {
  id: string; screeningId: string; confirmationId: string; candidate: string; base: string; author: string | null;
  elo: { value: number; low: number | null; high: number | null } | null; major: boolean; pairs: number; games: number;
  contributors: number; createdAt: number; credited: { name: string; games: number }[]; anonymousGames: number;
}
interface Standings { items: { name: string; results: number; breakthroughs: number }[]; anonymous: { results: number; workers: number } }
const signed = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x))}`;

/** Changes to engines that passed both a screening and an automatic confirmation match, and who computed them. */
function Breakthroughs() {
  const q = useLoad<{ majorElo: number; items: Breakthrough[] }>('/breakthroughs');
  const board = useLoad<Standings>('/contributors');
  return (
    <section aria-label="Breakthroughs" className="panel">
      <h2>Breakthroughs</h2>
      <p className="muted">A change counts as a breakthrough when it wins a sequential test (SPRT) in a screening match and again in a confirmation
        match started automatically at a larger search budget and a new seed (so new openings when random opening moves are on). Everyone whose accepted games went into either match is credited.
        Credit is recognition only: there is no money or prize.</p>
      <Loaded q={q}>{d => d.items.length === 0 ? <p className="muted">None yet.</p> : <ul className="log">{d.items.map(b => (
        <li key={b.id}>
          <strong>{b.candidate}</strong> beat {b.base}{b.major && <> <span className="status s-completed">major</span></>}
          {b.author && <> · proposed by {b.author}</>} · {when(b.createdAt)}
          <br /><small>{b.elo ? <>Confirmation: {signed(b.elo.value)} Elo{b.elo.low !== null && b.elo.high !== null && <> [{signed(b.elo.low)}, {signed(b.elo.high)}]</>} over {b.pairs} pairs ({b.games} games).
            {' '}The test stopped at a boundary, so this estimate leans high; the decision is what the test controls.</> : <>Confirmed over {b.pairs} pairs ({b.games} games); too few for an Elo estimate.</>}
          {b.major && <> “Major” means the whole interval is above +{d.majorElo} Elo.</>}</small>
          <br /><small>Credited: {b.credited.map(c => `${c.name} (${c.games})`).join(', ') || 'no named contributors'}{b.anonymousGames > 0 && `; anonymous contributors ${b.anonymousGames} games`}.
            {' '}<a href={`#/experiments/${b.screeningId}`}>Screening</a> · <a href={`#/experiments/${b.confirmationId}`}>Confirmation</a></small>
        </li>))}</ul>}</Loaded>
      <h3>Contributors by name</h3>
      <p className="muted">Names are typed by contributors and not verified; results under the same name are added together.</p>
      <Loaded q={board}>{b => b.items.length === 0 ? <p className="muted">No named contributors yet.</p> : <table><thead><tr><th>Name</th><th>Accepted results</th><th>Breakthroughs</th></tr></thead>
        <tbody>{b.items.map(r => <tr key={r.name}><td>{r.name}</td><td>{r.results}</td><td>{r.breakthroughs}</td></tr>)}</tbody>
        <tfoot><tr><td>Anonymous ({b.anonymous.workers} workers)</td><td>{b.anonymous.results}</td><td></td></tr></tfoot></table>}</Loaded>
    </section>
  );
}

/** What the server has credited to this tab's worker. Asked with the tab's own worker key, so nobody else can see it this way. */
function MyCredit({ accepted }: { accepted: number }) {
  const [credit, setCredit] = useState<{ creditName: string | null; acceptedGames: number; breakthroughs: { id: string; games: number }[] } | null>(null);
  useEffect(() => {
    const me = currentIdentity();
    if (!me) return;
    api<typeof credit>('/workers/credit', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${me.token}` } }).then(setCredit, () => setCredit(null));
  }, [accepted]);
  if (!credit) return null;
  return <p className="muted">Credited to this tab{credit.creditName ? ` as “${credit.creditName}”` : ' anonymously'}: {credit.acceptedGames} accepted results
    {credit.breakthroughs.length > 0 && <>, and games in {credit.breakthroughs.length} breakthrough{credit.breakthroughs.length > 1 ? 's' : ''}</>}.</p>;
}

const headline = (c: Contribution) => c.phase === 'off' ? 'Not contributing' : c.phase === 'stopping' ? 'Stopping'
  : c.pausedByYou ? 'Paused' : c.pausedHidden ? 'Paused while this tab is hidden' : 'Contributing';

function Controls({ c }: { c: Contribution }) {
  return (
    <div className="actions">
      {c.phase === 'off' ? <button className="primary" onClick={start}>Start contributing</button> : <>
        {c.pausedByYou ? <button className="primary" onClick={resume}>Resume</button> : <button onClick={pause} disabled={c.phase !== 'on'}>Pause</button>}
        <button onClick={stop} disabled={c.phase === 'stopping'}>Stop</button>
      </>}
    </div>
  );
}

/** Shown on every other page while contributing, so computing is never out of sight. */
export function ContributionBar() {
  const c = useContribution();
  if (c.phase === 'off') return null;
  return <div className="bar" role="status"><span><a href="#/contribute">{headline(c)}</a> <small>{c.accepted} accepted</small></span><Controls c={c} /></div>;
}

export function Contribute({ admin = false }: { admin?: boolean }) {
  const c = useContribution();
  return (
    <>
      <header className="page"><h1>Contribute computing</h1></header>
      <p className="lede">Your browser can analyse positions and play engine games for this site’s experiments. It is voluntary, and nothing runs until you press Start.</p>
      <ul className="terms">
        <li>It downloads each chess engine a job needs (about 2 to 3 MB each), checks it against its hashes and searches on one processor thread. A game between two engines runs both, taking turns. This uses power and battery.</li>
        <li>Your browser receives only positions, opening moves and search limits, never code or commands to run. A match game runs two copies of the engine, one move at a time.</li>
        <li>The server stores a random worker number, your browser family, the engine output, timings and counts. The app does not save your IP address to its database (the host, Cloudflare, still sees it), and saves a name only if you type one below to be credited, in which case it is public. A temporary worker key stays in this tab until you close it.</li>
        <li>Stop ends the engine at once. Closing the tab also stops it, and the job goes to someone else.</li>
      </ul>
      <div className="options">
        <label className="field"><span>How hard to work</span>
          <select value={c.duty} onChange={e => setDuty(Number(e.target.value))}>
            <option value={1}>Continuously</option><option value={0.5}>About half the time</option><option value={0.25}>About a quarter of the time</option>
          </select>
          <small>Rests between searches. A search that is running still uses a full thread.</small>
        </label>
        <label className="check"><input type="checkbox" checked={c.whileHidden} onChange={e => setWhileHidden(e.target.checked)} />Keep working when this tab is hidden</label>
        <label className="field"><span>Name to credit (optional, public)</span>
          <input value={c.creditName} maxLength={32} disabled={c.phase !== 'off'} onChange={e => setCreditName(e.target.value)} placeholder="Anonymous" />
          <small>Shown with breakthroughs your games helped confirm and on the contributors table. Letters, digits, spaces, dots, dashes and underscores; 2 to 32 characters. Anyone can type any name. It is sent when this tab first registers and kept with that worker.</small>
        </label>
      </div>
      <section aria-label="Your contribution" className="panel">
        <div role="status"><h2>{headline(c)}</h2></div>
        {c.phase !== 'off' && <p className="muted">{c.pausedByYou || c.pausedHidden ? 'No new work is being taken.' : c.activity}</p>}
        <Controls c={c} />
        {c.error && <p className="notice bad" role="alert">{c.error}</p>}
        <dl className="counts"><div><dt>Accepted this session</dt><dd>{c.accepted}</dd></div><div><dt>Rejected</dt><dd>{c.rejected}</dd></div></dl>
        <MyCredit accepted={c.accepted} />
        {c.job && <div className="current"><h3>Current job</h3><Board fen={c.job.fen} />{c.job.ply !== undefined && <p className="muted">Game in progress, {c.job.ply} half-moves so far. Pausing or stopping discards it.</p>}<p><code>{c.job.fen}</code></p><p className="muted"><code>{c.job.id}</code></p></div>}
        {c.log.length > 0 && <><h3>Recent</h3><ul className="log">{c.log.map((l, i) => <li key={i}><time>{when(l.at)}</time> {l.text}</li>)}</ul></>}
      </section>
      <Breakthroughs />
      <Proposals admin={admin} />
    </>
  );
}
