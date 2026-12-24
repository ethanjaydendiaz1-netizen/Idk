// Help: how to play here, how ratings, points and fair play work, what is stored about you, and who made what.
import { useEffect } from 'react';
import { CHARACTER_BOARDS } from '../shared/characters.ts';
import { HUMAN_MOVES } from '../shared/human-model.ts';
import { MODEL_SETS } from '../shared/models3d.ts';
import { PIECE_SETS } from '../shared/piece-sets.ts';
import { ESTABLISHED } from '../shared/rating.ts';
import { CLASSES, CLASS_INFO } from '../shared/review.ts';
import { ACTIVITY } from '../shared/rewards.ts';
import { TEXTURE_BOARDS } from '../shared/textures.ts';
import { VARIANTS } from '../shared/variants.ts';
import { useLoad } from './lib.tsx';

const SECTIONS = [
  ['playing', 'Playing'], ['puzzles', 'Puzzles'], ['ratings', 'Ratings'], ['review', 'Game review'], ['points', 'Points and the shop'], ['fair-play', 'Fair play'], ['engines', 'Your own engine'],
  ['contributing', 'Contributing'], ['research', 'Research terms'], ['privacy', 'Privacy'], ['credits', 'Credits and licences'],
] as const;

export interface SiteInfo { status: string; release: string; schemaVersion: number; source: string | null; contact: string | null }
const Out = ({ href, children }: { href: string; children: string }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;

function Credits() {
  const artists = [...new Map(CHARACTER_BOARDS.map(c => [c.art.author, c.art.authorUrl])).entries()];
  return (
    <>
      <h3>Puzzles and people’s moves</h3>
      <p>The puzzles are from the <Out href="https://database.lichess.org/#puzzles">Lichess puzzle database</Out>, and the practice partner was made from games in the <Out href="https://database.lichess.org/">Lichess game database</Out>. Both are in the public domain (CC0). This site is not connected with Lichess.</p>
      <h3>Board figures</h3>
      <p>The figures on the character boards are from <Out href="https://game-icons.net">Game-icons.net</Out>, used under <Out href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</Out> and recoloured, engraved and enlarged for this site.
        Icons made by {artists.map(([name, url], i) => <span key={name}>{i > 0 && (i === artists.length - 1 ? ' and ' : ', ')}<Out href={url}>{name}</Out></span>)}.</p>
      <details><summary>Each figure ({CHARACTER_BOARDS.length})</summary><ul className="credit-list">{CHARACTER_BOARDS.map(c => <li key={c.id}>{c.name}: <Out href={c.art.source}>{c.art.title}</Out> by {c.art.author}</li>)}</ul></details>
      <h3>Piece sets</h3>
      <div className="scroll"><table><thead><tr><th>Set</th><th>Artist</th><th>Licence</th></tr></thead><tbody>{PIECE_SETS.map(p => <tr key={p.id}><td>{p.name}</td><td>{p.author}</td><td><Out href={p.licenseUrl}>{p.license}</Out></td></tr>)}</tbody></table></div>
      {TEXTURE_BOARDS.length > 0 && <><h3>Photo textures</h3><ul className="credit-list">{TEXTURE_BOARDS.map(t => <li key={t.id}><Out href={t.source}>{t.name}</Out> by {t.authors.join(', ')}, {t.license}</li>)}</ul></>}
      {MODEL_SETS.length > 0 && <><h3>3D pieces</h3><ul className="credit-list">{MODEL_SETS.map(m => <li key={m.id}><Out href={m.source}>{m.name}</Out> by {m.author}, <Out href={m.licenseUrl}>{m.license}</Out></li>)}</ul></>}
      <h3>Engines</h3>
      <p>Stockfish is by the <Out href="https://stockfishchess.org">Stockfish developers</Out>, in the WebAssembly build by <Out href="https://github.com/nmrugg/stockfish.js">Nathan Rugg</Out> (GPL-3.0).
        pawnocchio is by <Out href="https://github.com/JonathanHallstrom/pawnocchio">Jonathan Hallström</Out> (GPL-3.0; its network CC BY-SA 4.0). Leela Chess Zero is by the <Out href="https://lczero.org">LCZero authors</Out>, in the build by <Out href="https://github.com/lichess-org/zerofish">Lichess</Out> (AGPL-3.0 or later).
        Which of them this site offers is listed on the <a href="#/engines">Engines</a> page, with the licence files, source and hashes of every file. Engine names and logos belong to their projects, which have no part in this site.</p>
      <h3>Software</h3>
      <p>The rules of chess and its variants come from <Out href="https://github.com/niklasf/chessops">chessops</Out> (GPL-3.0 or later). The site also uses <Out href="https://react.dev">React</Out>, <Out href="https://threejs.org">three.js</Out> and <Out href="https://zod.dev">Zod</Out> (MIT).</p>
    </>
  );
}

export function Help({ section }: { section?: string }) {
  const info = useLoad<SiteInfo>('/health').data;
  useEffect(() => { if (section) document.getElementById(`help-${section}`)?.scrollIntoView(); }, [section]);
  const H = ({ id }: { id: (typeof SECTIONS)[number][0] }) => <h2 id={`help-${id}`}>{SECTIONS.find(s => s[0] === id)![1]}</h2>;
  return (
    <>
      <header className="page"><h1>Help</h1></header>
      <div className="help">
        <ul className="help-toc" aria-label="On this page">{SECTIONS.map(([id, name]) => <li key={id}><a href={`#/docs/${id}`} aria-current={section === id || undefined}>{name}</a></li>)}</ul>
        <div className="help-body">
          <H id="playing" />
          <p>On the <a href="#/play">Play</a> page you can play the computer, watch two engines play each other, or play another person. There are no accounts. An online game belongs to the browser that opened or joined it: you can close the page and come back to it there, but not from another device.</p>
          <p>Move a piece by dragging it, or click it and then its square. The arrow keys step back and forward through the game, and so do the buttons under the board. Sounds, colours and a step to confirm each online move are under <a href="#/settings">Settings</a>.</p>
          <details><summary>The {VARIANTS.length} kinds of chess</summary><dl className="facts">{VARIANTS.map(v => <div className="pair" key={v.id}><dt>{v.name}</dt><dd>{v.description}</dd></div>)}</dl></details>

          <p>Games against the computer are kept in this browser while you play. Close the page whenever you like: an unfinished game waits under “Carry on”, and finished ones are listed on the <a href="#/review">Review</a> page.</p>
          <p>The <b>practice partner</b> chooses its moves the way people of a given rating do. It was made from {HUMAN_MOVES.toLocaleString('en')} moves people played in rated games on Lichess: an engine scores every legal move, and the partner then picks one with about the chance that a person of that rating would. So it finds the easy moves, misses some hard ones, and is not the same twice. Its rating says whose choices it copies. It is not a measured strength.</p>

          <H id="puzzles" />
          <p>Every <a href="#/puzzles">puzzle</a> comes from a real game. Your opponent makes the first move, then you find the best answer. If there is more than one checkmate, any of them counts.</p>
          <p>Your puzzle rating starts at 1500. It goes up when you solve a rated puzzle at the first try, and down after a wrong move, a hint or the solution. Today’s puzzle, themes and runs do not change it. It is separate from your playing ratings, and earns no points, because the solutions are sent to your browser along with the puzzles.</p>

          <H id="ratings" />
          <p>Rated online games use Glicko-2. You start at 1500 and your rating moves quickly at first, because little is known about you. A question mark means it is still provisional: the site cannot yet place you within about {2 * ESTABLISHED} points. Ordinary chess has one rating at every speed, and each other kind of chess has its own.</p>
          <p>Ratings compare people on this site with each other. They are not on the same scale as FIDE or any other site.</p>

          <H id="review" />
          <p>After a game, or with any game you paste in, an engine looks at each position before and after the move. A move is judged by how much of your winning chance it gave away, not by raw engine score, so a small slip in a level game counts for more than a large one in a won game.</p>
          <dl className="facts">{CLASSES.map(c => <div className="pair" key={c}><dt>{CLASS_INFO[c].label}</dt><dd>{CLASS_INFO[c].text}</dd></div>)}</dl>
          <p>The review runs on your device, so a longer search takes longer on a slower one. The names of the classes are this site’s own judgement and will not always agree with another site’s.</p>

          <H id="points" />
          <p>Points come from rated games ({ACTIVITY.perGame} for each that counts, up to {ACTIVITY.perDay} a day), from lending your computer, and from improving an engine; <a href="#/rewards/earn">Earn points</a> has the exact rules. They buy boards, pieces and features in the <a href="#/rewards">shop</a>. Points have no money value and cannot be exchanged.</p>
          <p>Your points belong to a reward key, a long random code kept in this browser. <b>Copy it somewhere safe.</b> Nobody can recover a lost key, including the site’s owner, and anyone who has yours can spend your points.</p>

          <H id="fair-play" />
          <p>In an online game, use only your own head. While you play one, this site’s engines are switched off in every tab of your browser. The server times every move itself.</p>
          <p>After a rated game an engine goes over the moves. The site compares how often you found its first choice, and what your mistakes cost, with what people of your rating do in positions as hard as yours. A good game is not a problem. A history far beyond your rating, or one game that is extremely so, puts the account in front of a person, who decides. Your page also reports whether it lost focus during a move and whether something other than you moved the pieces.</p>
          <p>None of this closes an account by itself. It decides which games a person looks at, and that person decides. If an account is closed for cheating, its opponents get back the rating they lost to it. You can ask for an opponent to be looked at when a game is over.</p>

          <H id="engines" />
          <p>You can play against an engine you have built, if it is a UCI engine compiled to WebAssembly for WASI. Add the file under “Your engines” on the <a href="#/play">Play</a> page. It is checked, kept in this browser and never sent to the server, so nobody else can see or play it.</p>

          <H id="contributing" />
          <p>Engine changes are tested by playing thousands of games, which takes a lot of computing. On the <a href="#/contribute">Contribute</a> page your browser can play some of them. Nothing runs until you press Start, and Stop ends it at once.</p>

          <H id="research" />
          <h3>Build statuses</h3>
          <dl className="facts"><dt>planned</dt><dd>Recorded without files.</dd><dt>registered</dt><dd>Files and hashes recorded. Not tested, and not approved to run.</dd><dt>approved</dt><dd>Files match this release and an administrator’s browser passed the self-test. The server records what that browser reported.</dd><dt>revoked</dt><dd>Withdrawn. Cannot be selected again.</dd></dl>
          <h3>What a stored result tells you</h3>
          <p>Accepted means the output was well formed and its moves were legal; for a game, that every move was legal and the game had ended. It does not prove that an engine computed it. Each match game is played once, by one worker, so match results rest on that worker. When an experiment asks for independent runs of a build that repeats exactly, matching and differing runs are labelled.</p>
          <h3>What a match tells you</h3>
          <p>Games are played in pairs from the same opening with colours swapped. The interval shown beside a result covers luck in the games. It does not cover everything else that differs between two engines, and it holds only for the limits the match was played at.</p>
          <h3>What a hash tells you</h3>
          <p>It identifies a file exactly. It does not show that the file is safe, correct or built from any particular source.</p>

          <H id="privacy" />
          <p>The site sets no advertising or tracking cookies and loads nothing from other companies. A cookie is set only when an administrator signs in.</p>
          <dl className="facts">
            <dt>Playing the computer, puzzles, reviewing, analysing</dt><dd>Happens on your device. The games, your puzzle results and the positions are not sent to the server.</dd>
            <dt>Online games</dt><dd>The server keeps the moves, the time of each, the result and the name you typed, and shows them to anyone with the link. The names and ratings of rated players are on the public rating list. For rated games it also keeps a scrambled form of the network you played from, to notice one person on both sides, and what your page reported for fair play.</dd>
            <dt>Reward keys</dt><dd>The server keeps a scrambled form of the key with your points, items and ratings. It does not know who you are.</dd>
            <dt>Contributing</dt><dd>The server keeps a random worker number, your browser family, the results and their timing, and a name only if you type one.</dd>
            <dt>Payments</dt><dd>If this site sells items for money, Stripe handles the payment on its own page. This site never sees your card.</dd>
            <dt>Hosting</dt><dd>The site runs on Cloudflare, which sees your IP address, as any web host does. The site uses the address in memory to limit repeated requests and does not save it.</dd>
          </dl>
          <p>What is kept in this browser, and how to remove it, is under <a href="#/settings">Settings</a>.{info?.contact && <> Questions about your data: {info.contact.startsWith('https:') ? <Out href={info.contact}>contact the owner</Out> : <a href={`mailto:${info.contact}`}>{info.contact}</a>}.</>}</p>

          <H id="credits" />
          <p>UCRN is free software under the <Out href="https://www.gnu.org/licenses/agpl-3.0.html">GNU Affero General Public License</Out>, version 3 or later, without any warranty. {info?.source ? <>You can <Out href={info.source}>get the source code of this site</Out>.</> : 'The licence entitles you to the source code of the version running here; ask the site’s owner for it.'}</p>
          <Credits />
        </div>
      </div>
    </>
  );
}
