// The front page: a board you can start playing on at once, your own games, open games, boards from the shop, and what the
// research side is doing. Every number and game here comes from the server.
import { useEffect, useState } from 'react';
import { CHARACTER_BOARDS } from '../shared/characters.ts';
import { DEFAULT_EQUIPPED } from '../shared/rewards.ts';
import { legalMoves, startFen, variantOf, type VariantId } from '../shared/variants.ts';
import { useCosmetics } from './cosmetics.ts';
import { ExperimentTable, type Experiment } from './experiments.tsx';
import { Icon } from './icons.tsx';
import { api, Board, Loaded, useLoad } from './lib.tsx';
import { MyGames } from './play.tsx';
import { DailyCard } from './puzzles.tsx';
import { PlayBoard } from './play/board.tsx';

const START = startFen('standard'), FIRST = legalMoves('standard', START), EMPTY = '8/8/8/8/8/8/8/8 w - - 0 1';

const WAYS = [
  ['#/play', 'play', 'Play the computer', 'From a beginner to Stockfish, in ten kinds of chess. You can add an engine of your own.'],
  ['#/play?tab=online', 'people', 'Play a person', 'Casual or rated. Send a friend a link, or be matched near your rating.'],
  ['#/review', 'review', 'Review a game', 'Every move marked and explained. Paste a game from anywhere.'],
  ['#/analyse', 'analyse', 'Analyse a position', 'Set up any position and let an engine search it on your device.'],
] as const;

/** Boards shown on the front page: a new handful each day. */
const daily = <T,>(list: T[], n: number) => { const d = Math.floor(Date.now() / 86_400_000) * n; return Array.from({ length: Math.min(n, list.length) }, (_, i) => list[(d + i) % list.length]!); };

interface OpenGame { id: string; variant: VariantId; host: string | null; minutes: number; incrementSeconds: number; rated: boolean; hostRating: number | null }

function OpenGames() {
  const [lobby, setLobby] = useState<{ items: OpenGame[]; active: number } | null>(null);
  useEffect(() => { let live = true; api<{ items: OpenGame[]; active: number }>('/play/games').then(l => live && setLobby(l), () => {}); return () => { live = false; }; }, []);
  if (!lobby) return null;
  return (
    <section aria-label="Open games">
      <div className="section-head"><h2>Waiting for an opponent</h2><a href="#/play?tab=online">Open a game</a></div>
      {lobby.items.length === 0 ? <p className="empty">Nobody is waiting right now{lobby.active > 0 && `; ${lobby.active} ${lobby.active === 1 ? 'game is' : 'games are'} being played`}. Open a game and send someone the link.</p>
        : <ul className="open-games">{lobby.items.slice(0, 6).map(g => <li key={g.id}><a href="#/play?tab=online"><b>{g.host ?? 'Anonymous'}{g.hostRating !== null && <small> {g.hostRating}</small>}</b>
          <span>{variantOf(g.variant)?.name}</span><span>{g.minutes ? `${g.minutes}+${g.incrementSeconds}` : 'No clock'}</span><em>{g.rated ? 'Rated' : 'Casual'}</em></a></li>)}</ul>}
    </section>
  );
}

export function Home() {
  const q = useLoad<{ games: number; engines: number; experiments: number; activeWorkers: number; positionsAnalysed: number; recentExperiments: Experiment[] }>('/overview');
  const mine = useCosmetics().equipped;
  return (
    <>
      <section className="hero">
        <div>
          <h1>Play chess and find out why you won or lost</h1>
          <p className="lede">Play the computer or another person, then go through the game move by move and see where it turned. No account needed.</p>
          <div className="cta"><a className="button primary lg" href="#/play">Play now</a><a className="button lg" href="#/review">Review a game</a></div>
        </div>
        <div className="hero-board">
          <PlayBoard fen={START} orientation="white" legal={FIRST} looks={mine} label="Make a first move to start a game" onMove={uci => { location.hash = `#/play?first=${uci}`; }} />
          <p>You have White. Move a piece to start.</p>
        </div>
      </section>
      <MyGames />
      <DailyCard />
      <ul className="start" aria-label="Start here">
        {WAYS.map(([href, icon, title, text]) => <li key={href}><a href={href}><span className="ic"><Icon name={icon} /></span><b>{title}</b><span>{text}</span></a></li>)}
      </ul>
      <OpenGames />
      <section aria-label="Boards">
        <div className="section-head"><h2>Boards with a character</h2><a href="#/rewards">See all {CHARACTER_BOARDS.length} in the shop</a></div>
        <ul className="board-strip">{daily(CHARACTER_BOARDS, 4).map(c => <li key={c.id}><a href="#/rewards"><Board fen={EMPTY} looks={{ ...DEFAULT_EQUIPPED, board: `board-char-${c.id}` }} label={c.name} /><b>{c.name}</b></a></li>)}</ul>
      </section>
      <section aria-label="Research" className="research">
        <div className="section-head"><h2>Engine research</h2><a href="#/contribute">Lend your computer</a></div>
        <p className="muted">The other half of this site tests chess engines. Volunteers’ computers play the matches, the server checks every move, and the results are open to read.</p>
        <Loaded q={q}>{d => (
          <>
            <dl className="counts">{([['Engines registered', d.engines], ['Match games stored', d.games], ['Positions analysed', d.positionsAnalysed], ['Computers helping now', d.activeWorkers]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v.toLocaleString('en')}</dd></div>)}</dl>
            <h3>Recent experiments</h3>
            {d.recentExperiments.length ? <ExperimentTable items={d.recentExperiments} /> : <p className="empty">None yet. The first one starts on the <a href="#/experiments">Experiments</a> page.</p>}
          </>
        )}</Loaded>
      </section>
    </>
  );
}
