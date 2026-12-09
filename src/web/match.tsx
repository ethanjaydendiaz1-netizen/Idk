import { useMemo, useState } from 'react';
import type { MatchStats, Tally } from '../shared/stats.ts';
import { pgn, steps, type PgnGame } from './pgn.ts';
import { Board, Loaded, useLoad } from './lib.tsx';

interface Game extends PgnGame { id: string; whiteSlot: 0 | 1; plies: number }
export interface SprtView { elo0: number; elo1: number; alpha: number; beta: number; pairs: number; llr: number; lower: number; upper: number; verdict: 'continue' | 'h0' | 'h1'; stoppedEarly: boolean }
export interface GamesPage { jobs: Record<string, number>; items: Game[]; stats: MatchStats; sprt: SprtView | null }

const percent = (x: number) => `${(x * 100).toFixed(1)}%`;
const signed = (x: number | null) => x === null ? 'unbounded' : `${x >= 0 ? '+' : ''}${x.toFixed(0)}`;
const END: Record<string, string> = { checkmate: 'Checkmate', stalemate: 'Stalemate', insufficient_material: 'Too little material', threefold_repetition: 'Repetition', fifty_moves: 'Fifty-move rule', max_plies: 'Length limit' };

const TallyRow = ({ name, t }: { name: string; t: Tally }) => <tr><td>{name}</td><td>{t.games}</td><td>{t.wins}</td><td>{t.draws}</td><td>{t.losses}</td><td>{t.score === null ? '—' : percent(t.score)}</td></tr>;

/** What the sequential test says, in the words of what was and was not shown. */
function Sprt({ t, finished }: { t: SprtView; finished: boolean }) {
  const decided = t.verdict !== 'continue';
  const where = `LLR ${t.llr.toFixed(2)} after ${t.pairs} pair${t.pairs === 1 ? '' : 's'}; it decides at ${t.lower.toFixed(2)} (H0) or +${t.upper.toFixed(2)} (H1)`;
  return (
    <>
      <h2>Sequential test</h2>
      <p className={decided ? 'notice' : 'muted'}>
        {t.verdict === 'h1' && <>Stopped early. H1 accepted: A is better than B by at least {t.elo1} Elo under these conditions. </>}
        {t.verdict === 'h0' && <>Stopped early. H0 accepted: A is not better than B by more than {t.elo0} Elo under these conditions. </>}
        {!decided && !finished && <>No decision yet. </>}
        {!decided && finished && <>Every game was played without reaching a decision. That is not evidence that the engines are equal; it means this many games could not separate them. </>}
        {where}.
      </p>
      <p className="muted">Testing H0: A is {t.elo0} Elo better or less, against H1: A is {t.elo1} Elo better or more, on whole pairs of games, with false-accept rate {t.alpha} and false-reject rate {t.beta}. The error rates are targets that were checked by simulation, not guarantees about these engines. A match that stops early overstates the size of a difference, so the Elo figure below is not corrected for it.</p>
    </>
  );
}

export function Match({ q, name, engines, finished = false }: { q: ReturnType<typeof useLoad<GamesPage>>; name: string; engines: [string, string]; finished?: boolean }) {
  const [selected, setSelected] = useState('');
  return (
    <Loaded q={q}>{({ items, stats, sprt }) => {
      if (!items.length) return <>{sprt && <Sprt t={sprt} finished={finished} />}<h2>Games</h2><p className="empty">No games yet.</p></>;
      const player = (g: Game, white: boolean) => (white === (g.whiteSlot === 0) ? 'A' : 'B');
      const current = items.find(g => g.id === selected) ?? items[0]!;
      const toPgn = (g: Game) => pgn(g, name, location.host, engines[g.whiteSlot]!, engines[g.whiteSlot === 0 ? 1 : 0]!);
      function download() {
        const url = URL.createObjectURL(new Blob([items.map(toPgn).join('\n')], { type: 'application/x-chess-pgn' }));
        const a = Object.assign(document.createElement('a'), { href: url, download: 'ucrn-match.pgn' });
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      const { pairs, elo } = stats;
      return (
        <>
          {sprt && <Sprt t={sprt} finished={finished} />}
          <h2>Score of engine A</h2>
          <dl className="facts"><dt>A</dt><dd>{engines[0]}</dd><dt>B</dt><dd>{engines[1]}</dd></dl>
          <div className="scroll"><table aria-label="Match score">
            <thead><tr><th></th><th>Games</th><th>Won</th><th>Drawn</th><th>Lost</th><th>Score</th></tr></thead>
            <tbody><TallyRow name="All games" t={stats.all} /><TallyRow name="A as White" t={stats.asWhite} /><TallyRow name="A as Black" t={stats.asBlack} /></tbody>
          </table></div>
          {stats.duplicates > 0 && <p className="notice">{stats.duplicates} of {stats.played} games repeated another game move for move. Each distinct game is counted once. Engines at a fixed node count often replay games, so use more openings than repeats.</p>}
          <dl className="facts">
            <dt>Different complete pairs</dt><dd>{pairs.distinct}{pairs.complete !== pairs.distinct && ` (${pairs.complete} played)`}</dd>
            <dt>Mean pair score</dt><dd>{pairs.score === null ? '—' : percent(pairs.score)}</dd>
            <dt>95% interval</dt><dd>{pairs.interval ? `${percent(pairs.interval[0])} to ${percent(pairs.interval[1])}` : pairs.intervalNote}</dd>
            <dt>Elo difference</dt><dd>{elo ? `${signed(elo.value)} (${signed(elo.low)} to ${signed(elo.high)})` : stats.eloNote}</dd>
          </dl>
          <p className="muted">These describe these two configurations, openings and limits only. The interval is a normal approximation over pairs. It is not a rating.{sprt ? '' : ' No stopping test is applied.'}</p>
          <details><summary>By opening</summary><div className="scroll"><table>
            <thead><tr><th>Opening</th><th>Games</th><th>Won</th><th>Drawn</th><th>Lost</th><th>Score</th></tr></thead>
            <tbody>{stats.openings.map(o => <TallyRow key={o.name} name={o.name} t={o} />)}</tbody>
          </table></div></details>

          <header className="page"><h2>Games</h2><button onClick={download}>Download PGN</button></header>
          <div className="scroll games"><table aria-label="Games">
            <thead><tr><th>Game</th><th>Opening</th><th>White</th><th>Result</th><th>Ended by</th><th>Half-moves</th></tr></thead>
            <tbody>{items.map(g => <tr key={g.id} className={g.id === current.id ? 'chosen' : undefined}>
              <td><button className="link" aria-pressed={g.id === current.id} onClick={() => setSelected(g.id)}>Game {g.gameNo + 1}</button></td>
              <td>{g.opening}</td><td>{player(g, true)}</td><td>{g.result}</td><td>{END[g.termination] ?? g.termination}</td><td>{g.plies}</td>
            </tr>)}</tbody>
          </table></div>
          <GameView key={current.id} g={current} />
          <p className="muted">The server replayed every move and worked out each result from the board. That shows the games are legal, not that these engines played them.</p>
        </>
      );
    }}</Loaded>
  );
}

function GameView({ g }: { g: Game }) {
  const all = useMemo(() => steps(g.startFen, g.moves), [g]);
  const [ply, setPly] = useState(g.openingPlies);
  const at = ply > 0 ? all[ply - 1]! : null;
  return (
    <section aria-label="Selected game">
      <h3>Game {g.gameNo + 1}: {g.opening}, {g.result}</h3>
      <div className="analysis">
        <div>
          <Board fen={at?.fen ?? g.startFen} highlight={at ? [at.from, at.to] : []} />
          <div className="actions">
            <button disabled={ply === 0} onClick={() => setPly(0)}>Start</button>
            <button disabled={ply === 0} onClick={() => setPly(ply - 1)}>Back</button>
            <button disabled={ply >= all.length} onClick={() => setPly(ply + 1)}>Next</button>
            <button disabled={ply >= all.length} onClick={() => setPly(all.length)}>End</button>
          </div>
        </div>
        <p className="moves movelist">{all.map((s, i) => <button key={i} className={`link mono${i < g.openingPlies ? ' book' : ''}`} aria-pressed={ply === i + 1} onClick={() => setPly(i + 1)}>{s.white ? `${s.number}. ` : i === 0 ? `${s.number}... ` : ''}{s.san}</button>)}</p>
      </div>
    </section>
  );
}
