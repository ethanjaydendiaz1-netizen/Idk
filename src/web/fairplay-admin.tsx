// Fair play review (administrator): the queue of accounts whose rated play is unlike people of their rating, each with its
// evidence, and the decision. Nothing here closes an account by itself.
import { useEffect, useState } from 'react';
import { api } from './lib.tsx';

interface QueueItem { account: string; name: string | null; rating: number; ratedGames: number; reports: number; status: string; score: number; reasons: string[]; updatedAt: number }
interface Queue { pendingGames: number; items: QueueItem[] }
interface Detail {
  account: { id: string; name: string | null; rating: number; ratedGames: number; peak: number; fairPlay: string };
  case: { status: string; note: string | null; decidedAt: number | null };
  assessment: { games: number; analysed: number; matchRate: number | null; expectedMatch: number; hardRate: number | null; expectedHard: number; acpl: number | null;
    z: Record<string, number | null>; combined: number; flags: Record<string, number>; review: boolean; baseline: { moves: number; games: number; defaults: string[] } };
  context: { results: { games: number; score: number; expected: number; z: number | null } | null; pairs: { opponent: string; games: number; score: number; short: number }[]; sameNet: number; manipulation: string[] };
  reasons: string[];
  reports: { gameId: string; color: string; opponent: string | null; result: string; reason: string; rating: number; engine: string; moves: number; analysed: number; matches: number;
    hard: number; hardMatches: number; acpl: number | null; accuracy: number | null; timeCv: number | null; timeCorr: number | null; flags: Record<string, number>; perMove: [number, string, string | null, number, number, number | null][] }[];
}

const pct = (x: number | null) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const Z = ({ z }: { z: number | null | undefined }) => <span className={`fp-z${(z ?? 0) >= 2 ? ' hot' : ''}`}>{z == null ? '–' : z.toFixed(2)}</span>;

export function FairPlayReview() {
  const [q, setQ] = useState<Queue | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  const load = () => api<Queue>('/admin/fairplay').then(setQ, e => setError((e as Error).message));
  useEffect(() => { load(); }, []);
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!q) return <p className="muted" role="status">Loading…</p>;
  return (
    <section aria-labelledby="fp-h">
      <h2 id="fp-h">Fair play</h2>
      <p className="muted">{q.pendingGames} finished rated game{q.pendingGames === 1 ? '' : 's'} waiting for analysis. Run <code>UCRN_ADMIN_SECRET=… node dist/ucrn-train.mjs fairplay --server {location.origin} --engine catalog:&lt;id&gt; --deep depth:16 --shallow depth:6</code> on your computer to analyse them.
        Statistics open a case; only you close an account. Results and rating manipulation are shown for context.</p>
      {q.items.length === 0 ? <p className="empty">No account has been assessed yet.</p> :
        <table><thead><tr><th>Player</th><th>Rating</th><th>Analysed games</th><th>Score</th><th>Status</th><th /></tr></thead><tbody>
          {q.items.map(i => <tr key={i.account}><td>{i.name ?? 'Anonymous'} <small className="muted">{i.account}</small></td><td>{i.rating}</td><td>{i.reports}</td>
            <td><Z z={i.score} /></td><td>{i.status}</td><td><button onClick={() => setOpen(open === i.account ? null : i.account)}>{open === i.account ? 'Hide' : 'Review'}</button></td></tr>)}
        </tbody></table>}
      {open && <Review key={open} id={open} onDecided={() => { load(); }} />}
    </section>
  );
}

function Review({ id, onDecided }: { id: string; onDecided: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = () => api<Detail>(`/admin/fairplay/accounts/${id}`).then(setD, e => setError((e as Error).message));
  useEffect(() => { load(); }, [id]);
  async function decide(decision: 'clear' | 'close') {
    if (decision === 'close' && !confirm('Close this account for fair play? It loses rated play and its winnings go back to the opponents who lost them. Points returned stay returned.')) return;
    setBusy(true); setError('');
    try { await api(`/admin/fairplay/accounts/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision, ...(note ? { note } : {}) }) }); await load(); onDecided(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!d) return <p className="muted" role="status">Loading the evidence…</p>;
  const a = d.assessment;
  return (
    <div className="panel" aria-label={`Fair play review of ${d.account.name ?? id}`}>
      <h3>{d.account.name ?? 'Anonymous'} · {d.account.rating} (peak {d.account.peak}, {d.account.ratedGames} rated games) · {d.case.status}{d.account.fairPlay === 'closed' ? ' · closed' : ''}</h3>
      <ul className="fp-reasons">{d.reasons.length ? d.reasons.map((r, i) => <li key={i}>{r}</li>) : <li>Nothing unusual.</li>}</ul>
      <table><thead><tr><th>Evidence</th><th>This player</th><th>Players near this rating</th><th>z</th></tr></thead><tbody>
        <tr><td>Engine first choice</td><td>{pct(a.matchRate)} of {a.analysed}</td><td>{pct(a.expectedMatch)}</td><td><Z z={a.z.match} /></td></tr>
        <tr><td>First choice on hard positions</td><td>{pct(a.hardRate)}</td><td>{pct(a.expectedHard)}</td><td><Z z={a.z.hard} /></td></tr>
        <tr><td>Average centipawn loss</td><td>{a.acpl == null ? '–' : Math.round(a.acpl)}</td><td /><td><Z z={a.z.acpl} /></td></tr>
        <tr><td>Even think times</td><td /><td /><td><Z z={a.z.cv} /></td></tr>
        <tr><td>Think time ignores difficulty</td><td /><td /><td><Z z={a.z.corr} /></td></tr>
        <tr><td>Better after losing focus</td><td /><td /><td><Z z={a.z.blur} /></td></tr>
        <tr><th>Combined</th><td colSpan={2}>{a.games} games; baseline from {a.baseline.moves} moves in {a.baseline.games} games{a.baseline.defaults.length ? `, defaults for ${a.baseline.defaults.join(', ')}` : ''}</td><td><Z z={a.combined} /></td></tr>
      </tbody></table>
      <p className="muted">Page reports: automation {a.flags.automation ?? 0}, script-made input {a.flags.untrusted ?? 0}, site engines running {a.flags.engineTab ?? 0}, foreign elements {a.flags.foreign ?? 0}, moves with no report {a.flags.noClient ?? 0}.
        {d.context.results && ` Results (context only): ${d.context.results.score} from ${d.context.results.games} games against ${d.context.results.expected} expected (z ${d.context.results.z ?? '–'}).`}
        {d.context.sameNet ? ` ${d.context.sameNet} rated game(s) with both players on one network.` : ''}</p>
      <details><summary>Games ({d.reports.length})</summary>
        <table><thead><tr><th>Game</th><th>Side</th><th>Opponent</th><th>Result</th><th>First choice</th><th>Hard</th><th>ACPL</th><th>Accuracy</th><th>Time spread</th><th>Time vs difficulty</th></tr></thead><tbody>
          {d.reports.map(r => <tr key={r.gameId}><td><a href={`#/play/${r.gameId}`}>{r.gameId}</a></td><td>{r.color}</td><td>{r.opponent ?? 'Anonymous'}</td><td>{r.result} {r.reason}</td>
            <td>{r.matches}/{r.analysed}</td><td>{r.hardMatches}/{r.hard}</td><td>{r.acpl ?? '–'}</td><td>{r.accuracy ?? '–'}</td><td>{r.timeCv?.toFixed(2) ?? '–'}</td><td>{r.timeCorr?.toFixed(2) ?? '–'}</td></tr>)}
        </tbody></table>
        <p className="muted">Analysed by {d.reports[0]?.engine ?? '–'}.</p>
      </details>
      {error && <p className="notice bad" role="alert">{error}</p>}
      <label className="field wide"><span>Note for the record</span><input value={note} onChange={e => setNote(e.target.value)} maxLength={1000} /></label>
      <p className="actions"><button disabled={busy} onClick={() => decide('clear')}>Clear: fair play</button> <button className="danger" disabled={busy} onClick={() => decide('close')}>Close for fair play</button></p>
    </div>
  );
}
