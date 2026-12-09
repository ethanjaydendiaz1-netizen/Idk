import { useEffect, useState } from 'react';
import { WEIGHTS, type Component, type Disagreement, type Fact } from '../shared/disagreement.ts';
import { replay, type SummaryLine } from '../shared/uci.ts';
import { scoreText } from './analyse.tsx';
import { Board, Loaded, useLoad } from './lib.tsx';

interface SideFacts { main: Fact | null; budgets: { nodes: number; fact: Fact }[]; own: Fact | null; other: Fact | null }
interface Item { position: number; fen: string; status: 'compared' | 'waiting' | 'incomplete'; result: Disagreement | null; sides: [SideFacts, SideFacts] }
export interface LabPage { scorer: { version: string; weights: typeof WEIGHTS }; engines: { name: string; limit: { type: string; value: number }; humanModel: boolean }[]; jobs: Record<string, number>; items: Item[] }

const NAMES: Record<Component, [string, string]> = {
  move: ['Different move', 'The engines chose different first moves (1) or the same (0).'],
  regret: ['Regret', 'Each engine searched its own move and the other’s, and judged the loss on its own scale. The two losses are averaged. 0.25 of expected score counts as 1.'],
  pv: ['Lines diverge early', '1 divided by 1 plus the number of opening moves the two main lines share.'],
  instability: ['Unstable choice', 'How often an engine, given a smaller node budget, chose differently from its full search.'],
};
const san = (fen: string, uci: string | null) => (uci ? replay(fen, [uci]).plies[0]?.san ?? uci : 'none');
const fmt = (n: number | null) => (n === null ? '—' : n.toFixed(2));
const line = (f: Fact | null, fen: string) => f && f.score ? scoreText({ score: f.score, wdl: f.wdl ?? undefined, bound: f.bound, multipv: 1, raw: '', pv: [] } as unknown as SummaryLine, fen.split(' ')[1] as 'w' | 'b').replace(/^([+-])/, '$1') : 'no score';

export function Lab({ id, status }: { id: string; status: string }) {
  const q = useLoad<LabPage>(`/experiments/${id}/disagreements`);
  const [selected, setSelected] = useState(0);
  const { reload } = q;
  useEffect(() => { reload(); }, [status, reload]);
  const busy = Object.keys(q.data?.jobs ?? {}).some(s => ['available', 'queued', 'leased', 'running'].includes(s));
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 4000);
    return () => clearInterval(timer);
  }, [busy, reload]);
  return (
    <Loaded q={q}>{({ items, engines, scorer }) => {
      if (!items.length) return <p className="empty">No positions.</p>;
      const current = items.find(i => i.position === selected) ?? items[0]!;
      const fen = current.fen;
      const turn = fen.split(' ')[1] === 'w' ? 'White' : 'Black';
      const human = engines.some(e => e.humanModel);
      return (
        <>
          <h2>Where the engines disagree</h2>
          <dl className="facts"><dt>Engine A</dt><dd>{engines[0]!.name}, {engines[0]!.limit.value} {engines[0]!.limit.type}</dd><dt>Engine B</dt><dd>{engines[1]!.name}, {engines[1]!.limit.value} {engines[1]!.limit.type}</dd></dl>
          <p className="notice">The score ranks positions by research interest. It is not a measure of which engine is right, and scores from different engines are never compared directly. Weights are starting values chosen by hand ({scorer.version}).{human && ' One engine here imitates human play: a difference from it shows a search choice against a likely human choice, not an error in either.'}</p>
          <div className="scroll"><table aria-label="Disagreements">
            <thead><tr><th>Position</th><th>Score</th><th>Engine A move</th><th>Engine B move</th><th>Status</th></tr></thead>
            <tbody>{items.map(i => <tr key={i.position} className={i.position === current.position ? 'chosen' : undefined}>
              <td><button className="link" aria-pressed={i.position === current.position} onClick={() => setSelected(i.position)}>Position {i.position}</button></td>
              <td>{i.result ? i.result.score.toFixed(1) : '—'}</td>
              <td>{san(i.fen, i.sides[0].main?.bestMove ?? null)}</td><td>{san(i.fen, i.sides[1].main?.bestMove ?? null)}</td>
              <td>{i.status === 'compared' ? 'Scored' : i.status === 'waiting' ? 'Still computing' : 'Incomplete'}</td>
            </tr>)}</tbody>
          </table></div>
          <section aria-label="Selected position">
            <h3>Position {current.position}, {turn} to move</h3>
            <div className="analysis">
              <div><Board fen={fen} highlight={[current.sides[0].main?.bestMove, current.sides[1].main?.bestMove].flatMap(m => (m ? [m.slice(0, 2), m.slice(2, 4)] : []))} /><p className="muted mono" style={{ overflowWrap: "anywhere" }}>{fen}</p></div>
              <div>
                {current.sides.map((s, k) => <section key={k} className="pv">
                  <h4>Engine {'AB'[k]}</h4>
                  {s.main ? <p>Chose <strong>{san(fen, s.main.bestMove)}</strong>, {line(s.main, fen)} (White’s side). {s.main.depth !== null && `Depth ${s.main.depth}.`}</p> : <p className="muted">No first search stored.</p>}
                  {s.budgets.length > 0 && <p className="muted">With fewer nodes: {s.budgets.map(b => `${b.nodes} → ${san(fen, b.fact.bestMove)}`).join(', ')}</p>}
                </section>)}
              </div>
            </div>
            {current.result ? <ScoreTable r={current.result} sides={current.sides} fen={fen} /> : <p className="muted">{current.status === 'waiting' ? 'Some searches for this position are still running, so there is no score yet.' : 'A search failed or was cancelled, so this position was not scored.'}</p>}
          </section>
        </>
      );
    }}</Loaded>
  );
}

function ScoreTable({ r, sides, fen }: { r: Disagreement; sides: [SideFacts, SideFacts]; fen: string }) {
  const present = (Object.keys(WEIGHTS) as Component[]).filter(k => r.components[k] !== null);
  const total = present.reduce((n, k) => n + WEIGHTS[k], 0);
  return (
    <>
      <h4>How the score of {r.score.toFixed(1)} is made</h4>
      <div className="scroll"><table aria-label="Score components">
        <thead><tr><th>Component</th><th>Value (0 to 1)</th><th>Weight used</th><th>Points</th></tr></thead>
        <tbody>{(Object.keys(WEIGHTS) as Component[]).map(k => <tr key={k}>
          <td title={NAMES[k][1]}>{NAMES[k][0]}</td><td>{fmt(r.components[k])}</td>
          <td>{r.components[k] === null ? 'not measured' : `${WEIGHTS[k]} of ${total.toFixed(2)}`}</td>
          <td>{r.components[k] === null ? '—' : ((100 * WEIGHTS[k] * r.components[k]!) / total).toFixed(1)}</td>
        </tr>)}</tbody>
      </table></div>
      <ul className="muted">{(Object.keys(WEIGHTS) as Component[]).map(k => <li key={k}><strong>{NAMES[k][0]}.</strong> {NAMES[k][1]}</li>)}</ul>
      {r.regrets.some(Boolean) && <p>{r.regrets.map((g, k) => g && `Engine ${'AB'[k]} expects ${(g.own * 100).toFixed(1)}% with its move and ${(g.other * 100).toFixed(1)}% with the other (loss ${(g.loss * 100).toFixed(1)} points). `)}Each figure is that engine’s own estimate for the side to move.</p>}
      {r.missing.length > 0 && <p className="notice">Not measured: {r.missing.map(m => NAMES[m][0].toLowerCase()).join(', ')}. They are left out of the score, not counted as zero.</p>}
      <p className="muted">Shared opening moves of the main lines: {r.sharedPlies}. {sides.map((s, k) => s.own && `Engine ${'AB'[k]} on its own move: ${line(s.own, fen)}. `)}</p>
    </>
  );
}
