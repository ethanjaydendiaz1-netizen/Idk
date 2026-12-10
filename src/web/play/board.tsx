// The board you play on: click a piece, then a square. Shows legal targets, the last move, fog, Crazyhouse pockets and promotion
// choices. Every square is a button with a spoken name, so the board works from the keyboard and with a screen reader.
import { useState } from 'react';
import { parseFen } from 'chessops/fen';
import type { Equipped } from '../../shared/rewards.ts';
import { boardClass, boardStyle, useCosmetics } from '../cosmetics.ts';
import { pieceContent } from '../lib.tsx';

const FILES = 'abcdefgh';
const NAMES: Record<string, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

export interface PlayBoardProps {
  fen: string; orientation: 'white' | 'black'; legal: string[]; onMove?: (uci: string) => void;
  lastMove?: string | null; visible?: string[] | null; looks?: Equipped; stand3d?: boolean; label?: string;
}

function squaresOf(fen: string): Map<string, string> {
  const out = new Map<string, string>();
  fen.split(' ')[0]!.split('[')[0]!.split('/').forEach((rank, r) => {
    let f = 0;
    for (const c of rank) { if (/\d/.test(c)) f += Number(c); else { out.set(`${FILES[f]}${8 - r}`, c); f++; } }
  });
  return out;
}

function pockets(fen: string): { white: Record<string, number>; black: Record<string, number> } | null {
  const s = parseFen(fen);
  if (s.isErr || !s.value.pockets) return null;
  const side = (c: 'white' | 'black') => Object.fromEntries((['pawn', 'knight', 'bishop', 'rook', 'queen'] as const).map(r => [r, s.value.pockets![c][r]]));
  return { white: side('white'), black: side('black') };
}
const ROLE_LETTER: Record<string, string> = { pawn: 'P', knight: 'N', bishop: 'B', rook: 'R', queen: 'Q' };

export function PlayBoard({ fen, orientation, legal, onMove, lastMove, visible, looks, stand3d, label }: PlayBoardProps) {
  const mine = useCosmetics().equipped;
  const e = looks ?? mine;
  const [from, setFrom] = useState<string | null>(null);
  const [promo, setPromo] = useState<{ from: string; to: string; options: string[] } | null>(null);
  const pieces = squaresOf(fen);
  const turn = fen.split(' ')[1] === 'b' ? 'black' : 'white';
  const targets = new Set(from ? legal.filter(m => m.startsWith(from)).map(m => m.slice(from.includes('@') ? 2 : 2, 4)) : []);
  const drops = from?.includes('@') ? new Set(legal.filter(m => m.startsWith(from)).map(m => m.slice(2, 4))) : null;
  const last = lastMove ? (lastMove.includes('@') ? [lastMove.slice(2, 4)] : [lastMove.slice(0, 2), lastMove.slice(2, 4)]) : [];
  const fog = visible ? new Set(visible) : null;
  const ranks = orientation === 'white' ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
  const files = orientation === 'white' ? [...FILES] : [...FILES].reverse();
  const coords = e.mods.includes('mod-coordinates');

  function click(sq: string) {
    if (!onMove) return;
    if (from && (drops ? drops.has(sq) : targets.has(sq))) {
      const options = legal.filter(m => (drops ? m === `${from}${sq}` : m.startsWith(`${from}${sq}`)));
      if (options.length > 1) { setPromo({ from, to: sq, options }); return; }
      setFrom(null); onMove(options[0]!); return;
    }
    setFrom(legal.some(m => m.startsWith(sq)) ? sq : null);
  }
  const pocket = pockets(fen);
  const Pocket = ({ color }: { color: 'white' | 'black' }) => pocket && <div className="pocket" aria-label={`${color} pocket`}>
    {Object.entries(pocket[color]).map(([role, n]) => {
      const key = `${ROLE_LETTER[role]}@`;
      const usable = color === turn && n > 0 && legal.some(m => m.startsWith(key));
      return <button key={role} disabled={!usable || !onMove} aria-pressed={from === key} onClick={() => setFrom(from === key ? null : key)} aria-label={`drop ${color} ${role}, ${n} in hand`}>
        <span className={color}>{pieceContent(color === 'white' ? ROLE_LETTER[role]! : ROLE_LETTER[role]!.toLowerCase(), e)}</span><small>{n}</small></button>;
    })}
  </div>;

  return (
    <div className={`playboard${stand3d ? ' stage3d' : ''}`}>
      <Pocket color={orientation === 'white' ? 'black' : 'white'} />
      <div className={`board play ${boardClass(e)}${stand3d ? ' stand3d' : ''}`} style={boardStyle(e)} role="grid" aria-label={label ?? 'Chess board'}>
        {ranks.map(rank => files.map(file => {
          const sq = `${file}${rank}`, p = pieces.get(sq);
          const dark = (FILES.indexOf(file) + rank) % 2 === 0;
          const hidden = fog && !fog.has(sq);
          const cls = [dark ? 'dark' : 'light', p ? (p === p.toUpperCase() ? 'white' : 'black') : '', last.includes(sq) ? 'last' : '', from === sq ? 'from' : '',
            (drops ? drops.has(sq) : targets.has(sq)) ? (p ? 'target capture' : 'target') : '', hidden ? 'fog' : ''].filter(Boolean).join(' ');
          const name = `${sq}${p ? `, ${p === p.toUpperCase() ? 'white' : 'black'} ${NAMES[p.toLowerCase()]}` : hidden ? ', hidden' : ''}`;
          return <button key={sq} className={cls} onClick={() => click(sq)} aria-label={name} aria-pressed={from === sq} tabIndex={onMove ? 0 : -1}>
            {p && <span className="pc">{pieceContent(p, e)}</span>}
            {coords && rank === (orientation === 'white' ? 1 : 8) && <i className="cf" aria-hidden>{file}</i>}
            {coords && file === (orientation === 'white' ? 'a' : 'h') && <i className="cr" aria-hidden>{rank}</i>}
          </button>;
        }))}
        {promo && <div className="promo" role="dialog" aria-label="Choose a piece">
          {promo.options.map(m => <button key={m} onClick={() => { setPromo(null); setFrom(null); onMove?.(m); }} aria-label={`promote to ${NAMES[m[4]!]}`}>
            <span className={turn}>{pieceContent(turn === 'white' ? m[4]!.toUpperCase() : m[4]!, e)}</span></button>)}
          <button onClick={() => { setPromo(null); setFrom(null); }} aria-label="cancel">✕</button>
        </div>}
      </div>
      <Pocket color={orientation} />
    </div>
  );
}
