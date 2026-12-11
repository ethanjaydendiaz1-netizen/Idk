// Fair play review (administrator): the queue of accounts whose rated play is unlike people of their rating, each with its
// evidence, and the decision. Nothing here closes an account by itself.
import { useEffect, useState } from 'react';
import { api } from './lib.tsx';

interface QueueItem { account: string; name: string | null; rating: number; ratedGames: number; reports: number; flagged?: number; status: string; score: number; reasons: string[]; updatedAt: number }
interface Queue { pendingGames: number; items: QueueItem[] }
interface Detail {
  account: { id: string; name: string | null; rating: number; ratedGames: number; peak: number; fairPlay: string };
  case: { status: string; note: string | null; decidedAt: number | null };
  assessment: { games: number; analysed: number; matchRate: number | null; expectedMatch: number; hardRate: number | null; expectedHard: number; acpl: number | null;
    z: Record<string, number | null>; combined: number; streak?: number; perfectGames?: number; instant?: number; flags: Record<string, number>; review: boolean; baseline: { moves: number; games: number; defaults: string[] } };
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
        <table><thead><tr><th>Player</th><th>Rating</th><th>Analysed games</th><th>Reported</th><th>Score</th><th>Status</th><th /></tr></thead><tbody>
          {q.items.map(i => <tr key={i.account}><td>{i.name ?? 'Anonymous'} <small className="muted">{i.account}</small></td><td>{i.rating}</td><td>{i.reports}</td><td>{i.flagged ? `${i.flagged}×` : '–'}</td>
            <td><Z z={i.score} /></td><td>{i.status}</td><td><button onClick={() => setOpen(open === i.account ? null : i.account)}>{open === i.account ? 'Hide' : 'Review'}</button></td></tr>)}
        </tbody></table>}
      {open && <Review key={open} id={open} onDecided={() => { load(); }} />}
    </section>
  );
}

function Review({ id, onDecided }: { id: string; onDecided: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [note, setNote] = useState('');
  const [game, setGame] = useState<string | null>(null);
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
        <tr><td>Longest run of engine moves</td><td>{a.streak ?? '–'}</td><td /><td><Z z={a.z.streak ?? null} /></td></tr>
        <tr><td>Near-perfect games</td><td>{a.perfectGames ?? '–'}</td><td /><td><Z z={a.z.perfect ?? null} /></td></tr>
        <tr><td>Instant engine moves on hard positions</td><td>{a.instant ?? '–'}</td><td /><td><Z z={a.z.instant ?? null} /></td></tr>
        <tr><td>Sudden improvement (recent games)</td><td /><td /><td><Z z={a.z.jump ?? null} /></td></tr>
        <tr><th>Combined</th><td colSpan={2}>{a.games} games; baseline from {a.baseline.moves} moves in {a.baseline.games} games{a.baseline.defaults.length ? `, defaults for ${a.baseline.defaults.join(', ')}` : ''}</td><td><Z z={a.combined} /></td></tr>
      </tbody></table>
      <p className="muted">Page reports: automation {a.flags.automation ?? 0}, script-made input {a.flags.untrusted ?? 0}, site engines running {a.flags.engineTab ?? 0}, foreign elements {a.flags.foreign ?? 0}, modified page {a.flags.tamper ?? 0}, moves with no report {a.flags.noClient ?? 0}.
        {d.context.results && ` Results (context only): ${d.context.results.score} from ${d.context.results.games} games against ${d.context.results.expected} expected (z ${d.context.results.z ?? '–'}).`}
        {d.context.sameNet ? ` ${d.context.sameNet} rated game(s) with both players on one network.` : ''}</p>
      <details><summary>Games ({d.reports.length})</summary>
        <table><thead><tr><th>Game</th><th>Side</th><th>Opponent</th><th>Result</th><th>First choice</th><th>Hard</th><th>ACPL</th><th>Accuracy</th><th>Time spread</th><th>Time vs difficulty</th></tr></thead><tbody>
          {d.reports.map(r => <tr key={r.gameId}><td><button className="link" onClick={() => setGame(game === r.gameId ? null : r.gameId)}>{game === r.gameId ? 'Hide' : 'Inspect'}</button> <a href={`#/play/${r.gameId}`}>{r.gameId}</a></td><td>{r.color}</td><td>{r.opponent ?? 'Anonymous'}</td><td>{r.result} {r.reason}</td>
            <td>{r.matches}/{r.analysed}</td><td>{r.hardMatches}/{r.hard}</td><td>{r.acpl ?? '–'}</td><td>{r.accuracy ?? '–'}</td><td>{r.timeCv?.toFixed(2) ?? '–'}</td><td>{r.timeCorr?.toFixed(2) ?? '–'}</td></tr>)}
        </tbody></table>
        <p className="muted">Analysed by {d.reports[0]?.engine ?? '–'}.</p>
      </details>
      {game && <GameInspector key={game} id={game} />}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <label className="field wide"><span>Note for the record</span><input value={note} onChange={e => setNote(e.target.value)} maxLength={1000} /></label>
      <p className="actions"><button disabled={busy} onClick={() => decide('clear')}>Clear: fair play</button> <button className="danger" disabled={busy} onClick={() => decide('close')}>Close for fair play</button></p>
    </div>
  );
}

interface GameRow { ply: number; side: string; uci: string; ms: number | null; best: string | null; match: boolean | null; hard: boolean | null; cpl: number | null;
  signal: { blurMs?: number; untrusted?: boolean; automation?: boolean; tamper?: number; foreign?: number } | null; suspicious: string[] }
interface GameDetail { id: string; rated: boolean; result: string | null; reason: string | null; white: { name: string | null; rating: number | null }; black: { name: string | null; rating: number | null };
  sameNetwork: boolean; analysed: boolean; engine: string | null; longestRun: { white: number; black: number }; flags: { seat: string; reason: string; at: number }[]; moves: GameRow[] }

/** One game, move by move, for the reviewer: where the time, the page's reports and the engine agree that something is off. */
function GameInspector({ id }: { id: string }) {
  const [g, setG] = useState<GameDetail | null>(null);
  const [only, setOnly] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api<GameDetail>(`/admin/fairplay/games/${id}`).then(setG, e => setError((e as Error).message)); }, [id]);
  if (error) return <p className="notice bad" role="alert">{error}</p>;
  if (!g) return <p className="muted" role="status">Loading the game…</p>;
  const marked = g.moves.filter(m => m.suspicious.length);
  const shown = only ? marked : g.moves;
  return (
    <div className="panel game-inspector" aria-label={`Game ${id} move by move`}>
      <h4>{g.white.name ?? 'Anonymous'} ({g.white.rating ?? '–'}) against {g.black.name ?? 'Anonymous'} ({g.black.rating ?? '–'}) · {g.result ?? ''} {g.reason ?? ''}</h4>
      <p className="muted">{g.analysed ? `Analysed by ${g.engine}.` : 'Not analysed yet: run the analysis command.'} Longest run of engine moves: White {g.longestRun.white}, Black {g.longestRun.black}.
        {g.sameNetwork ? ' Both players joined from the same network.' : ''} {marked.length} move{marked.length === 1 ? '' : 's'} marked.</p>
      {g.flags.map((f, i) => <p key={i} className="notice">Reported by {f.seat}: “{f.reason}”</p>)}
      <label className="check"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> Only marked moves</label>
      <table className="inspector"><thead><tr><th>Move</th><th>Side</th><th>Played</th><th>Engine</th><th>Hard</th><th>Lost (cp)</th><th>Think (s)</th><th>Away (s)</th><th>Page</th><th>Why marked</th></tr></thead><tbody>
        {shown.map(m => <tr key={m.ply} className={m.suspicious.length ? 'sus' : undefined}>
          <td>{Math.floor(m.ply / 2) + 1}{m.side === 'white' ? '.' : '…'}</td><td>{m.side}</td><td><code>{m.uci}</code></td>
          <td>{m.best ? <><code>{m.best}</code> {m.match ? '✓' : ''}</> : '–'}</td><td>{m.hard === null ? '–' : m.hard ? 'yes' : ''}</td><td>{m.cpl ?? '–'}</td>
          <td>{m.ms === null ? '–' : (m.ms / 1000).toFixed(1)}</td><td>{m.signal?.blurMs ? (m.signal.blurMs / 1000).toFixed(1) : ''}</td>
          <td>{m.signal === null ? 'no report' : [m.signal.untrusted && 'script input', m.signal.automation && 'automation', m.signal.tamper && 'modified', m.signal.foreign && 'drawn on'].filter(Boolean).join(', ')}</td>
          <td>{m.suspicious.join('; ')}</td></tr>)}
      </tbody></table>
    </div>
  );
}
