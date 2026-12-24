// The board you play on: drag a piece, or click it and then a square. Shows legal targets, a king in check, the last move, fog, Crazyhouse pockets and promotion
// choices. Every square is a button with a spoken name, so the board works from the keyboard and with a screen reader.
import { useRef, useState, type PointerEvent } from 'react';
import { parseFen } from 'chessops/fen';
import type { Equipped } from '../../shared/rewards.ts';
import { boardClass, boardStyle, useCosmetics } from '../cosmetics.ts';
import { pieceContent } from '../lib.tsx';

const FILES = 'abcdefgh';
const NAMES: Record<string, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

export interface PlayBoardProps {
  fen: string; orientation: 'white' | 'black'; legal: string[]; onMove?: (uci: string) => void;
  lastMove?: string | null; visible?: string[] | null; looks?: Equipped; stand3d?: boolean; label?: string; /** The square of a king in check. */ check?: string | null; /** A square to point out. */ hint?: string | null;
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

export function PlayBoard({ fen, orientation, legal, onMove, lastMove, visible, looks, stand3d, label, check, hint }: PlayBoardProps) {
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

  /** Moves from one square (or pocket) to another if that is legal; asks which piece when a pawn promotes. */
  function go(a: string, sq: string): boolean {
    const options = legal.filter(m => (a.includes('@') ? m === `${a}${sq}` : m.startsWith(`${a}${sq}`)));
    if (!options.length) return false;
    if (options.length > 1) { setFrom(a); setPromo({ from: a, to: sq, options }); return true; }
    setFrom(null); onMove!(options[0]!);
    return true;
  }
  const canStart = (sq: string) => !!onMove && legal.some(m => m.startsWith(sq));
  function click(sq: string) {
    if (!onMove || dragged.current) { dragged.current = false; return; }
    if (from && go(from, sq)) return;
    setFrom(from === sq ? null : canStart(sq) ? sq : null);
  }

  // Dragging: the piece follows the pointer and the move is made where it is let go. Letting go anywhere else puts it back.
  const board = useRef<HTMLDivElement>(null);
  const drag = useRef<{ sq: string; piece: HTMLElement; x: number; y: number; moving: boolean; over: Element | null } | null>(null);
  const dragged = useRef(false);
  const squareAt = (e: PointerEvent) => document.elementsFromPoint(e.clientX, e.clientY).find(x => x instanceof HTMLElement && x.dataset.sq && board.current?.contains(x)) as HTMLElement | undefined;
  function pointerDown(e: PointerEvent<HTMLButtonElement>, sq: string) {
    dragged.current = false;
    const piece = e.currentTarget.querySelector<HTMLElement>('.pc');
    if (e.button === 0 && !promo && piece && canStart(sq)) drag.current = { sq, piece, x: e.clientX, y: e.clientY, moving: false, over: null };
  }
  function pointerMove(e: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moving) {
      if (Math.hypot(dx, dy) < 6) return;
      d.moving = true; setFrom(d.sq);
      board.current?.setPointerCapture(e.pointerId);
      d.piece.classList.add('dragging');
    }
    d.piece.style.transform = `translate(${dx}px, ${dy}px) scale(1.12)`;
    const over = squareAt(e) ?? null;
    if (over !== d.over) { d.over?.classList.remove('over'); over?.classList.add('over'); d.over = over; }
  }
  function pointerUp(e: PointerEvent, cancelled = false) {
    const d = drag.current;
    drag.current = null;
    if (!d?.moving) return;
    d.piece.style.transform = ''; d.piece.classList.remove('dragging'); d.over?.classList.remove('over');
    dragged.current = !cancelled; // the click that follows a drag is not another choice of square
    setTimeout(() => { dragged.current = false; });
    const sq = cancelled ? undefined : squareAt(e)?.dataset.sq;
    if (!sq || (sq !== d.sq && !go(d.sq, sq))) setFrom(null);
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
      <div className={`board play ${boardClass(e)}${stand3d ? ' stand3d' : ''}`} style={boardStyle(e)} ref={board} onPointerMove={pointerMove} onPointerUp={e => pointerUp(e)} onPointerCancel={e => pointerUp(e, true)} role="grid" aria-label={label ?? 'Chess board'}>
        {ranks.map(rank => files.map(file => {
          const sq = `${file}${rank}`, p = pieces.get(sq);
          const dark = (FILES.indexOf(file) + rank) % 2 === 0;
          const hidden = fog && !fog.has(sq);
          const cls = [dark ? 'dark' : 'light', p ? (p === p.toUpperCase() ? 'white' : 'black') : '', last.includes(sq) ? 'last' : '', from === sq ? 'from' : '',
            (drops ? drops.has(sq) : targets.has(sq)) ? (p ? 'target capture' : 'target') : '', hidden ? 'fog' : '', check === sq ? 'check' : '', hint === sq ? 'hinted' : '', canStart(sq) ? 'can-move' : ''].filter(Boolean).join(' ');
          const name = `${sq}${p ? `, ${p === p.toUpperCase() ? 'white' : 'black'} ${NAMES[p.toLowerCase()]}` : hidden ? ', hidden' : ''}${check === sq ? ', in check' : ''}${hint === sq ? ', hint: move this piece' : ''}`;
          return <button key={sq} data-sq={sq} className={cls} onPointerDown={e => pointerDown(e, sq)} onClick={() => click(sq)} aria-label={name} aria-pressed={from === sq} tabIndex={onMove ? 0 : -1}>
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
