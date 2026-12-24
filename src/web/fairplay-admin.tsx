// Fair play review (administrator): the queue of accounts whose rated play is unlike people of their rating, each with its
// evidence, and the decision. Nothing here closes an account by itself.
import { useEffect, useState } from 'react';
import { FAIRPLAY, tail, type Assessment } from '../shared/fairplay.ts';
import { MEASURED } from '../shared/fairplay-model.ts';
import { api } from './lib.tsx';

interface QueueItem { account: string; name: string | null; rating: number; ratedGames: number; reports: number; flagged?: number; status: string; score: number; reasons: string[]; updatedAt: number }
interface Queue { pendingGames: number; items: QueueItem[] }
interface Detail {
  account: { id: string; name: string | null; rating: number; ratedGames: number; peak: number; fairPlay: string };
  case: { status: string; note: string | null; decidedAt: number | null };
  assessment: Assessment;
  context: { results: { games: number; score: number; expected: number; z: number | null } | null; pairs: { opponent: string; games: number; score: number; short: number }[]; sameNet: number; manipulation: string[] };
  reasons: string[];
  reports: { gameId: string; color: string; opponent: string | null; result: string; reason: string; rating: number; engine: string; scored: boolean; moves: number; analysed: number; matches: number;
    hard: number; hardMatches: number; acpl: number | null; accuracy: number | null; timeCv: number | null; timeCorr: number | null; flags: Record<string, number> }[];
}

const pct = (x: number | null) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const Z = ({ z }: { z: number | null | undefined }) => <span className={`fp-z${(z ?? 0) >= FAIRPLAY.supportedScore ? ' hot' : ''}`}>{z == null ? '–' : z.toFixed(1)}</span>;

/** What a score means, in words. */
function meaning(a: Assessment): { word: string; tone: string; text: string } {
  if (a.moves < FAIRPLAY.minMoves) return { word: 'Too little play', tone: '', text: `${a.moves} scored moves. The statistics need at least ${FAIRPLAY.minMoves}.` };
  // The measurement had a few hundred honest accounts, so odds longer than this would be a guess about the far tail.
  const odds = 1 / tail(a.score), about = odds >= 100 ? Number(odds.toPrecision(2)).toLocaleString('en-US') : Math.round(odds);
  const rare = odds > 10_000 ? 'No honest account in the measurement came near this.' : odds >= 5 ? `About one honest account in ${about} scores this high.` : 'Honest accounts often score this high.';
  if (a.score >= FAIRPLAY.strongScore) return { word: 'Very strong', tone: 'bad', text: rare };
  if (a.score >= FAIRPLAY.reviewScore) return { word: 'Unusual', tone: 'warn', text: `${rare} That is a reason to look closely, not a finding.` };
  if (a.score >= FAIRPLAY.supportedScore) return { word: 'Above ordinary', tone: 'warn', text: `${rare} On its own that says little.` };
  return { word: 'Ordinary', tone: 'good', text: rare };
}

/** Where the score lies between ordinary play and strong evidence. */
function Scale({ a }: { a: Assessment }) {
  const m = meaning(a), at = (z: number) => `${Math.max(0, Math.min(8, z)) / 8 * 100}%`;
  return (
    <div className="fp-scale">
      <p><strong className={`fp-word ${m.tone}`}>{m.word}</strong> <span className="muted">Score {a.score.toFixed(1)}. {m.text}</span></p>
      <div className="fp-track" aria-hidden="true"><i className="fp-look" style={{ left: at(FAIRPLAY.reviewScore), right: `calc(100% - ${at(FAIRPLAY.strongScore)})` }} /><i className="fp-strong" style={{ left: at(FAIRPLAY.strongScore) }} />{a.moves >= FAIRPLAY.minMoves && <b style={{ left: at(a.score) }} />}</div>
      <div className="fp-ticks muted" aria-hidden="true"><span className="first">ordinary</span><span style={{ left: at(FAIRPLAY.reviewScore) }}>look</span><span style={{ left: at(FAIRPLAY.strongScore) }}>strong</span></div>
    </div>
  );
}

/** One bar a game, oldest first: how far each game was above or below what was expected. */
function GameBars({ a, onPick, picked }: { a: Assessment; onPick: (id: string) => void; picked: string | null }) {
  const games = [...a.byGame].reverse();
  if (games.length < 2) return null;
  const h = (z: number) => Math.max(3, Math.min(1, Math.abs(z) / 5) * 46);
  return (
    <figure className="fp-games">
      <div className="fp-bars">{games.map((g, i) => (
        <button key={g.id ?? i} className={`${g.score >= FAIRPLAY.supportedScore ? 'hot' : ''}${picked === g.id ? ' on' : ''}`} onClick={() => g.id && onPick(g.id)}
          title={`${g.hits} engine moves in ${g.moves}, about ${Math.round(g.expected)} expected`} aria-label={`Game ${i + 1}: ${g.hits} engine moves in ${g.moves}, about ${Math.round(g.expected)} expected`}>
          <i style={g.score >= 0 ? { bottom: '50%', height: h(g.score) } : { top: '50%', height: h(g.score) }} /></button>))}</div>
      <figcaption className="muted">Each game against what was expected of this player, oldest first. Choose one to read it move by move.</figcaption>
    </figure>
  );
}

const range = ([lo, hi]: readonly [number, number]) => `${lo.toFixed(2)} to ${hi.toFixed(2)}`;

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
      <p className="muted">{q.pendingGames} finished rated game{q.pendingGames === 1 ? '' : 's'} waiting for analysis. Run <code>UCRN_ADMIN_SECRET=… node dist/ucrn-train.mjs fairplay --server {location.origin}</code> on your computer to analyse them.
        A score compares a player’s moves with those of people of the same rating. It opens a case; only you close an account.</p>
      {q.items.length === 0 ? <p className="empty">No account has been assessed yet.</p> :
        <div className="scroll"><table><thead><tr><th>Player</th><th>Rating</th><th>Analysed games</th><th>Reported</th><th>Score</th><th>Status</th><th /></tr></thead><tbody>
          {q.items.map(i => <tr key={i.account}><td>{i.name ?? 'Anonymous'} <small className="muted">{i.account}</small></td><td>{i.rating}</td><td>{i.reports}</td><td>{i.flagged ? `${i.flagged}×` : '–'}</td>
            <td><Z z={i.score} /></td><td>{i.status}</td><td><button onClick={() => setOpen(open === i.account ? null : i.account)}>{open === i.account ? 'Hide' : 'Review'}</button></td></tr>)}
        </tbody></table></div>}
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
    <div className="panel fp-review" aria-label={`Fair play review of ${d.account.name ?? id}`}>
      <h3>{d.account.name ?? 'Anonymous'} · {d.account.rating} (peak {d.account.peak}, {d.account.ratedGames} rated games) · {d.case.status}{d.account.fairPlay === 'closed' ? ' · closed' : ''}</h3>
      <ul className="fp-reasons">{d.reasons.length ? d.reasons.map((r, i) => <li key={i}>{r}</li>) : <li>Nothing unusual.</li>}</ul>
      <Scale a={a} />
      <GameBars a={a} picked={game} onPick={g => setGame(game === g ? null : g)} />
      <div className="scroll"><table><thead><tr><th>Scored</th><th>This player</th><th>Expected at {a.rating}</th><th>Standard score</th></tr></thead><tbody>
        <tr><td>Engine’s first choice</td><td>{a.moves ? `${a.hits} of ${a.moves} (${pct(a.hits / a.moves)})` : '–'}</td><td>{a.moves ? `${Math.round(a.expectedHits)} (${pct(a.expectedHits / a.moves)})` : '–'}</td><td><Z z={a.z.match} /></td></tr>
        <tr><td>The same, counting hard moves for more</td><td>{a.hard ? `${a.hardHits} of ${a.hard} hard moves` : '–'}</td><td>{a.hard ? Math.round(a.expectedHard) : '–'}</td><td><Z z={a.z.engine} /></td></tr>
        <tr><td>Critical moves alone: few people find them, and they matter</td><td>{a.critical ? `${a.criticalHits} of ${a.critical}` : '–'}</td><td>{a.critical ? Math.round(a.expectedCritical) : '–'}</td><td><Z z={a.z.critical} /></td></tr>
        <tr><td>Winning chances lost a move</td><td>{a.lost === null ? '–' : `${a.lost.toFixed(1)} points`}</td><td>{a.expectedLost === null ? '–' : a.expectedLost.toFixed(1)}</td><td><Z z={a.z.loss} /></td></tr>
        <tr><td>Last {FAIRPLAY.recentGames} games against earlier ones</td><td colSpan={2}>{a.z.change === null ? 'Not enough games yet' : 'Is the play closer to an engine than it used to be?'}</td><td><Z z={a.z.change} /></td></tr>
        <tr><td>After leaving the page</td><td colSpan={2}>{a.z.away === null ? 'Too few such moves reported' : 'Are those moves closer to an engine than the others?'}</td><td><Z z={a.z.away} /></td></tr>
        {a.best && <tr><td>Most unusual game</td><td>{a.best.hits} of {a.best.moves}</td><td>{Math.round(a.best.expected)}</td><td><Z z={a.best.corrected} /></td></tr>}
      </tbody></table></div>
      <div className="scroll"><table><thead><tr><th>Not scored</th><th>This player</th><th>Most ordinary accounts</th></tr></thead><tbody>
        <tr><td>Spread of think times</td><td>{a.signs.timeCv?.toFixed(2) ?? '–'}</td><td>{range(MEASURED.typical.timeCv)}</td></tr>
        <tr><td>Thinks longer when it is hard</td><td>{a.signs.timeCorr?.toFixed(2) ?? '–'}</td><td>{range(MEASURED.typical.timeCorr)}</td></tr>
        <tr><td>Hard moves found in under {FAIRPLAY.instantMs / 1000} s</td><td>{a.signs.instant} of {a.signs.hardTimed}</td><td /></tr>
        <tr><td>Longest run of engine moves in a game</td><td>{a.signs.streak}</td><td>{MEASURED.typical.streak[0]} to {MEASURED.typical.streak[1]}</td></tr>
        <tr><td>Near-perfect games</td><td>{a.signs.perfectGames} of {a.games}</td><td /></tr>
      </tbody></table></div>
      <p className="muted">These are here to read, not to judge by: on real accounts they did not tell the ones that were later closed from the rest.
        {a.scale.shift !== 0 && ` This site’s ratings read about ${Math.abs(a.scale.shift)} points ${a.scale.shift > 0 ? 'low' : 'high'} against the ones the model was measured on, going by ${a.scale.accounts} other account${a.scale.accounts === 1 ? '' : 's'}; that is allowed for.`}</p>
      <p className="muted">Page reports: automation {a.flags.automation ?? 0}, script-made input {a.flags.untrusted ?? 0}, site engines running {a.flags.engineTab ?? 0}, foreign elements {a.flags.foreign ?? 0}, modified page {a.flags.tamper ?? 0}, moves with no report {a.flags.noClient ?? 0}.
        {d.context.results && ` Results (context only): ${d.context.results.score} from ${d.context.results.games} games against ${d.context.results.expected} expected (z ${d.context.results.z ?? '–'}).`}
        {d.context.sameNet ? ` ${d.context.sameNet} rated game(s) with both players on one network.` : ''}</p>
      <details><summary>Games ({d.reports.length})</summary>
        <div className="scroll"><table><thead><tr><th>Game</th><th>Side</th><th>Opponent</th><th>Result</th><th>First choice</th><th>Hard</th><th>ACPL</th><th>Accuracy</th><th>Time spread</th><th>Time vs difficulty</th></tr></thead><tbody>
          {d.reports.map(r => <tr key={r.gameId} className={r.scored || !r.analysed ? undefined : 'off'}><td><button className="link" onClick={() => setGame(game === r.gameId ? null : r.gameId)}>{game === r.gameId ? 'Hide' : 'Inspect'}</button> <a href={`#/play/${r.gameId}`}>{r.gameId}</a></td><td>{r.color}</td><td>{r.opponent ?? 'Anonymous'}</td><td>{r.result} {r.reason}</td>
            <td>{r.matches}/{r.analysed}</td><td>{r.hardMatches}/{r.hard}</td><td>{r.acpl ?? '–'}</td><td>{r.accuracy ?? '–'}</td><td>{r.timeCv?.toFixed(2) ?? '–'}</td><td>{r.timeCorr?.toFixed(2) ?? '–'}</td></tr>)}
        </tbody></table></div>
        <p className="muted">Analysed by {d.reports[0]?.engine ?? '–'}.{d.reports.some(r => r.analysed && !r.scored) ? ' Faded games were analysed another way and are not scored.' : ''}</p>
      </details>
      {game && <GameInspector key={game} id={game} />}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <label className="field wide"><span>Note for the record</span><input value={note} onChange={e => setNote(e.target.value)} maxLength={1000} /></label>
      <p className="actions"><button disabled={busy} onClick={() => decide('clear')}>Clear: fair play</button> <button className="danger" disabled={busy} onClick={() => decide('close')}>Close for fair play</button></p>
    </div>
  );
}

interface GameRow { ply: number; side: string; uci: string; ms: number | null; best: string | null; match: boolean | null; hard: boolean | null; chance: number | null; cpl: number | null;
  signal: { blurMs?: number; untrusted?: boolean; automation?: boolean; tamper?: number; foreign?: number } | null; suspicious: string[] }
interface GameDetail { id: string; rated: boolean; result: string | null; reason: string | null; white: { name: string | null; rating: number | null }; black: { name: string | null; rating: number | null };
  sameNetwork: boolean; analysed: boolean; engine: string | null; longestRun: { white: number; black: number }; flags: { seat: string; reason: string; at: number }[]; moves: GameRow[] }

/** One game, move by move, for the reviewer: what was played, how likely a player of that rating was to find it, the time taken and what the page reported. */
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
      <div className="scroll fp-moves"><table className="inspector"><thead><tr><th>Move</th><th>Side</th><th>Played</th><th>Engine</th><th title="How often players of this rating find the engine’s move here">Found by</th><th>Lost (cp)</th><th>Think (s)</th><th>Away (s)</th><th>Page</th><th>Why marked</th></tr></thead><tbody>
        {shown.map(m => <tr key={m.ply} className={m.suspicious.length ? 'sus' : undefined}>
          <td>{Math.floor(m.ply / 2) + 1}{m.side === 'white' ? '.' : '…'}</td><td>{m.side}</td><td><code>{m.uci}</code></td>
          <td>{m.best ? <><code>{m.best}</code> {m.match ? '✓' : ''}</> : '–'}</td><td>{m.chance !== null ? pct(m.chance) : m.hard ? 'hard' : '–'}</td><td>{m.cpl ?? '–'}</td>
          <td>{m.ms === null ? '–' : (m.ms / 1000).toFixed(1)}</td><td>{m.signal?.blurMs ? (m.signal.blurMs / 1000).toFixed(1) : ''}</td>
          <td>{m.signal === null ? 'no report' : [m.signal.untrusted && 'script input', m.signal.automation && 'automation', m.signal.tamper && 'modified', m.signal.foreign && 'drawn on'].filter(Boolean).join(', ')}</td>
          <td>{m.suspicious.join('; ')}</td></tr>)}
      </tbody></table></div>
    </div>
  );
}
