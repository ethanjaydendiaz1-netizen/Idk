// Parts shared by local and online games: the move list, stepping back through a game, captured pieces and the players' bars.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { captured, type VariantId } from '../../shared/variants.ts';
import { useCosmetics } from '../cosmetics.ts';
import { pieceContent } from '../lib.tsx';

/** Which position of a game is on the board: `at` counts moves from the start, and follows the game until you step back. */
export function useBrowse(count: number) {
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => { setPicked(null); }, [count]);
  const at = Math.min(picked ?? count, count);
  const go = (n: number) => setPicked(n >= count ? null : Math.max(0, n));
  const latest = useRef({ at, count, go });
  latest.current = { at, count, go };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement).closest?.('input, select, textarea, [role=tablist], [contenteditable]')) return;
      const { at, count, go } = latest.current;
      const to = e.key === 'ArrowLeft' ? at - 1 : e.key === 'ArrowRight' ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? count : null;
      if (to === null || !count) return;
      e.preventDefault(); go(to);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  return { at, live: at === count, go };
}

const ARROWS = [['First position', 'M18 6 10 12l8 6zM6 6v12'], ['Back one move', 'M16 6l-8 6 8 6z'], ['Forward one move', 'M8 6l8 6-8 6z'], ['Latest position', 'M6 6l8 6-8 6zM18 6v12']] as const;
export function Steps({ at, count, go }: { at: number; count: number; go: (n: number) => void }) {
  const to = [0, at - 1, at + 1, count];
  return <div className="steps-bar" role="group" aria-label="Step through the game">
    {ARROWS.map(([name, d], i) => <button key={name} type="button" aria-label={name} title={name} disabled={i < 2 ? at === 0 : at === count} onClick={() => go(to[i]!)}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg></button>)}
  </div>;
}

/** The moves in two columns. With `onPick`, choosing one shows the position after it. A hidden move is dots. */
export function MoveList({ moves, at, onPick }: { moves: (string | null)[]; at?: number; onPick?: (n: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current, on = box?.querySelector<HTMLElement>('[aria-current]');
    if (box && on) box.scrollTop = Math.max(0, on.offsetTop - box.offsetTop - box.clientHeight / 2); else box?.scrollTo(0, box.scrollHeight);
  }, [moves.length, at]);
  const cell = (i: number) => (i >= moves.length ? <span /> : moves[i] === null ? <span className="hidden-move">••••</span>
    : onPick ? <button type="button" aria-current={at === i + 1 || undefined} onClick={() => onPick(i + 1)}>{moves[i]}</button> : <span>{moves[i]}</span>);
  return <div className="movelist" ref={ref} role="group" aria-label="Moves" tabIndex={0}>
    {moves.length ? Array.from({ length: Math.ceil(moves.length / 2) }, (_, n) => <div key={n}><span className="num">{n + 1}.</span> {cell(2 * n)} {cell(2 * n + 1)}</div>) : <p className="muted">No moves yet.</p>}
  </div>;
}

const NAMES: Record<string, string> = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
/** What a side has captured, and its lead in material. */
export function Taken({ variant, fen, side }: { variant: VariantId; fen: string; side: 'white' | 'black' }) {
  const e = useCosmetics().equipped;
  const c = captured(variant, fen);
  if (!c) return null;
  const list = side === 'white' ? c.byWhite : c.byBlack, lead = side === 'white' ? c.lead : -c.lead;
  if (!list.length && lead <= 0) return null;
  const said = Object.entries(NAMES).map(([k, n]) => { const m = list.filter(p => p.toLowerCase() === k).length; return m ? `${m} ${n}${m > 1 ? 's' : ''}` : ''; }).filter(Boolean).join(', ');
  return <span className="taken" role="img" aria-label={`Captured: ${said || 'nothing'}${lead > 0 ? `; ahead by ${lead}` : ''}`}>
    {list.map((p, i) => <span key={i} className={`${p === p.toUpperCase() ? 'white' : 'black'}${i && list[i - 1] !== p ? ' next' : ''}`}>{pieceContent(p, e)}</span>)}{lead > 0 && <b>+{lead}</b>}</span>;
}

/** One player's bar above or below the board. */
export const PlayerBar = ({ icon, children, taken, end }: { icon?: ReactNode; children: ReactNode; taken?: ReactNode; end?: ReactNode }) =>
  <div className="seat">{icon}<span className="seat-name">{children}{taken}</span>{end}</div>;

/** Copies text and says so, or saves it as a file where copying is not allowed. */
export function CopyPgn({ text, file }: { text: () => string; file: string }) {
  const [done, setDone] = useState('');
  const save = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: 'application/x-chess-pgn' }));
    Object.assign(document.createElement('a'), { href: url, download: file }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return <button type="button" onClick={async () => {
    try { await navigator.clipboard.writeText(text()); setDone('Copied'); } catch { save(); setDone('Saved'); }
    setTimeout(() => setDone(''), 2000);
  }}>{done || 'Copy PGN'}</button>;
}
