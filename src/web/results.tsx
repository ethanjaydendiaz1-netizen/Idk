import { useState } from 'react';
import { replay, type SummaryLine } from '../shared/uci.ts';
import { scoreText } from './analyse.tsx';
import { Board, Loaded, useLoad, when } from './lib.tsx';

/** A stored line. Its score is already from White's side. */
type Line = Pick<SummaryLine, 'multipv' | 'depth' | 'nodes' | 'pv' | 'deeperBound'> & { fromWhite: Pick<SummaryLine, 'score' | 'bound' | 'wdl'> };
interface Result {
  id: string; jobId: string; status: 'accepted' | 'rejected' | 'pending'; verification: string; rejectionReason: string | null;
  engine: string; fen: string; multipv: number; limit: { type: string; value: number }; replica: number;
  environment: { userAgentFamily: string; threads: number; wallMs: number } | null; submittedAt: number;
  bestMove: { uci: string; san: string } | null; lines: Line[];
}
export interface ResultPage { jobs: Record<string, number>; items: Result[]; nextOffset: number | null }

const VERIFICATION: Record<string, [label: string, meaning: string]> = {
  none: ['Not verified', 'This output failed the checks.'],
  structural: ['Format checked', 'The output is well formed and its moves are legal. This does not prove an engine computed it.'],
  replicated_match: ['Runs match', 'Different workers returned the same moves, scores, depth and node counts. Workers are anonymous, so this is evidence, not proof.'],
  replicated_mismatch: ['Runs differ', 'Different workers returned different output. At least one is wrong, or the devices differ. Neither was discarded.'],
  admin_reproduced: ['Reproduced', 'An administrator reproduced this result.'],
};
const score = (l: Line) => scoreText({ ...l.fromWhite, multipv: l.multipv } as SummaryLine, 'w');
const outcome = (r: Result) => r.status !== 'accepted' ? 'Rejected' : r.bestMove?.san ?? 'No legal move';

export function Results({ q, offset, setOffset, admin }: { q: ReturnType<typeof useLoad<ResultPage>>; offset: number; setOffset: (n: number) => void; admin: boolean }) {
  const [selected, setSelected] = useState('');
  return (
    <>
      <h2>Results</h2>
      <Loaded q={q}>{({ items, nextOffset }) => {
        if (!items.length) return <p className="empty">No {admin ? '' : 'accepted '}results yet.</p>;
        const current = items.find(r => r.id === selected) ?? items[0]!;
        return (
          <>
            <div className="scroll"><table>
              <thead><tr><th>Position</th><th>Engine</th><th>Best move</th><th>Score (White)</th><th>Check</th></tr></thead>
              <tbody>{items.map(r => <tr key={r.id} className={r.id === current.id ? 'chosen' : undefined}>
                <td><button className="link mono" aria-pressed={r.id === current.id} onClick={() => setSelected(r.id)}>{r.fen}</button></td>
                <td>{r.engine}<br /><small>run {r.replica + 1}</small></td><td>{outcome(r)}</td>
                <td>{r.lines[0] ? score(r.lines[0]) : '—'}</td>
                <td><span className={`status v-${r.verification}`}>{VERIFICATION[r.verification]?.[0] ?? r.verification}</span></td>
              </tr>)}</tbody>
            </table></div>
            {(offset > 0 || nextOffset !== null) && <div className="pager">
              {offset > 0 && <button onClick={() => setOffset(0)}>First page</button>}
              {nextOffset !== null && <button onClick={() => setOffset(nextOffset)}>Next page</button>}
            </div>}
            <ResultView key={current.id} r={current} />
          </>
        );
      }}</Loaded>
    </>
  );
}

function ResultView({ r }: { r: Result }) {
  const [view, setView] = useState({ line: 0, ply: 0 });
  const variation = r.lines[view.line] ? replay(r.fen, r.lines[view.line]!.pv) : null;
  const ply = Math.min(view.ply, variation?.plies.length ?? 0);
  const current = ply > 0 ? variation!.plies[ply - 1]! : null;
  return (
    <section aria-label="Selected result">
      <h3>Selected result: {outcome(r)}</h3>
      <p className="muted">{VERIFICATION[r.verification]?.[1]}</p>
      {r.rejectionReason && <p className="notice bad">Rejected because {r.rejectionReason}.</p>}
      <div className="analysis">
        <div>
          <Board fen={current?.fen ?? r.fen} highlight={current ? [current.from, current.to] : []} />
          {variation && variation.plies.length > 0 && <div className="actions">
            <button disabled={ply === 0} onClick={() => setView({ ...view, ply: 0 })}>Start</button>
            <button disabled={ply === 0} onClick={() => setView({ ...view, ply: ply - 1 })}>Back</button>
            <button disabled={ply >= variation.plies.length} onClick={() => setView({ ...view, ply: ply + 1 })}>Next</button>
          </div>}
        </div>
        <div>
          {r.lines.map((l, i) => (
            <section key={l.multipv} className={i === view.line ? 'pv selected' : 'pv'}>
              <h3>{score(l)}</h3>
              <p className="muted">Depth {l.depth ?? '?'}{l.nodes !== undefined && `, ${l.nodes.toLocaleString()} nodes`}</p>
              {l.deeperBound && <p className="muted">A deeper search of this line was unfinished, so the last complete one is shown.</p>}
              <p className="moves">{replay(r.fen, l.pv).plies.map((p, n) => <button key={n} className="link mono" aria-pressed={i === view.line && ply === n + 1} onClick={() => setView({ line: i, ply: n + 1 })}>{p.san}</button>)}</p>
            </section>
          ))}
          <dl className="facts">
            <dt>Position</dt><dd><code>{r.fen}</code></dd>
            <dt>Limit</dt><dd>{r.limit.value.toLocaleString()} {r.limit.type === 'movetime' ? 'ms' : r.limit.type}</dd>
            <dt>Submitted</dt><dd>{when(r.submittedAt)}</dd>
            {r.environment && <><dt>Worker reported</dt><dd>{r.environment.userAgentFamily}, {r.environment.threads} thread, {(r.environment.wallMs / 1000).toFixed(1)} s</dd></>}
            <dt>Job</dt><dd><code>{r.jobId}</code></dd>
          </dl>
        </div>
      </div>
    </section>
  );
}
