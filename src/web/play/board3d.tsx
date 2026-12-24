// Wraps the 3D board (public/board3d.js, loaded only when used) for the Play page. Clicking works like the flat board: a piece, then
// a square; promotions ask which piece. The flat button board stays in the page, hidden until it has keyboard focus, so keyboard and
// screen-reader players can still move. If WebGL is not available, the flat board is shown instead.
import { useEffect, useRef, useState } from 'react';
import type { Board3D, Board3DProps } from './board3d-entry.ts';
import { characterOf, figureFile, materialFile } from '../../shared/characters.ts';
import { modelSetOf } from '../../shared/models3d.ts';
import { textureFile, textureOf } from '../../shared/textures.ts';
import { useCosmetics } from '../cosmetics.ts';
import { pieceContent } from '../lib.tsx';
import { PlayBoard, type PlayBoardProps } from './board.tsx';

type Mount = (el: HTMLElement, p: Board3DProps) => Board3D;
let mod: Promise<{ mountBoard3D: Mount }> | null = null;
const load = () => (mod ??= import(/* not bundled: a separate file */ (location.origin + '/board3d.js') as string) as Promise<{ mountBoard3D: Mount }>);
const NAMES: Record<string, string> = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight', k: 'king' };

export function Board3DView(props: PlayBoardProps) {
  const { fen, orientation, legal, onMove, lastMove, visible, label, check } = props;
  const mine = useCosmetics().equipped, e = props.looks ?? mine;
  const host = useRef<HTMLDivElement>(null), board = useRef<Board3D | null>(null);
  const [failed, setFailed] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const [promo, setPromo] = useState<string[] | null>(null);
  const turn = fen.split(' ')[1] === 'b' ? 'black' : 'white';
  const tex = textureOf(e.board), char = characterOf(e.board);
  const click = (sq: string) => {
    if (!onMove) return;
    if (from) {
      const options = legal.filter(m => m.startsWith(`${from}${sq}`));
      if (options.length > 1) { setPromo(options); return; }
      if (options.length === 1) { setFrom(null); onMove(options[0]!); return; }
    }
    setFrom(legal.some(m => m.startsWith(sq)) ? sq : null);
  };
  const p3: Board3DProps = { fen, orientation, legal, lastMove, check, visible, selected: from, onSquare: click, board: e.board, pieces: e.pieces, modelSet: modelSetOf(e.mods), texture: tex ? textureFile(tex.id) : null, colors: e.colors ?? null,
    character: char && { light: char.colors[0], dark: char.colors[1], lightMaterial: materialFile(char.light), darkMaterial: materialFile(char.dark), lightFigure: figureFile(char, 'light'), darkFigure: figureFile(char, 'dark'), frame: char.frame[0] } };
  const latest = useRef(p3); latest.current = p3;
  useEffect(() => {
    let live = true;
    const probe = document.createElement('canvas');
    if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) { setFailed('This browser cannot draw 3D (WebGL is off or missing).'); return; }
    load().then(m => { if (live && host.current) board.current = m.mountBoard3D(host.current, latest.current); }, x => live && setFailed(`The 3D board could not be loaded: ${(x as Error).message}`));
    return () => { live = false; board.current?.dispose(); board.current = null; };
  }, []);
  useEffect(() => { board.current?.update(p3); });
  useEffect(() => { setFrom(null); setPromo(null); }, [fen]);
  if (failed) return <><p className="muted" role="status">{failed} Showing the flat board.</p><PlayBoard {...props} stand3d={false} /></>;
  return (
    <div className="board3d-wrap">
      <div ref={host} className="board3d" aria-hidden="true" />
      {promo && <div className="promo" role="dialog" aria-label="Choose a piece">
        {promo.map(m => <button key={m} onClick={() => { setPromo(null); setFrom(null); onMove?.(m); }} aria-label={`promote to ${NAMES[m[4]!]}`}>
          <span className={turn}>{pieceContent(turn === 'white' ? m[4]!.toUpperCase() : m[4]!, e)}</span></button>)}
        <button onClick={() => { setPromo(null); setFrom(null); }} aria-label="cancel">✕</button>
      </div>}
      <div className="board3d-access"><PlayBoard {...props} stand3d={false} label={`${label ?? 'Chess board'} (buttons)`} /></div>
    </div>
  );
}
