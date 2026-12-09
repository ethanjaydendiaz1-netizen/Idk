import { pause, resume, setDuty, setWhileHidden, start, stop, useContribution, type Contribution } from './contribution.ts';
import { Board, when } from './lib.tsx';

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

export function Contribute() {
  const c = useContribution();
  return (
    <>
      <header className="page"><h1>Contribute computing</h1></header>
      <p className="lede">Your browser can analyse positions and play engine games for this site’s experiments. It is voluntary, and nothing runs until you press Start.</p>
      <ul className="terms">
        <li>It downloads each chess engine a job needs (about 2 to 3 MB each), checks it against its hashes and searches on one processor thread. A game between two engines runs both, taking turns. This uses power and battery.</li>
        <li>Your browser receives only positions, opening moves and search limits, never code or commands to run. A match game runs two copies of the engine, one move at a time.</li>
        <li>The server stores a random worker number, your browser family, the engine output, timings and counts. The app does not save your name or IP address to its database, though the host, Cloudflare, still sees your address. A temporary worker key stays in this tab until you close it.</li>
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
      </div>
      <section aria-label="Your contribution" className="panel">
        <div role="status"><h2>{headline(c)}</h2></div>
        {c.phase !== 'off' && <p className="muted">{c.pausedByYou || c.pausedHidden ? 'No new work is being taken.' : c.activity}</p>}
        <Controls c={c} />
        {c.error && <p className="notice bad" role="alert">{c.error}</p>}
        <dl className="counts"><div><dt>Accepted this session</dt><dd>{c.accepted}</dd></div><div><dt>Rejected</dt><dd>{c.rejected}</dd></div></dl>
        {c.job && <div className="current"><h3>Current job</h3><Board fen={c.job.fen} />{c.job.ply !== undefined && <p className="muted">Game in progress, {c.job.ply} half-moves so far. Pausing or stopping discards it.</p>}<p><code>{c.job.fen}</code></p><p className="muted"><code>{c.job.id}</code></p></div>}
        {c.log.length > 0 && <><h3>Recent</h3><ul className="log">{c.log.map((l, i) => <li key={i}><time>{when(l.at)}</time> {l.text}</li>)}</ul></>}
      </section>
    </>
  );
}
