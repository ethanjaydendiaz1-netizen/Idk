import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Equipped } from '../shared/rewards.ts';
import { pieceSetOf, pieceFile } from '../shared/piece-sets.ts';
import { boardClass, boardStyle, useCosmetics } from './cosmetics.ts';

export class RequestError extends Error { constructor(message: string, public status: number) { super(message); } }

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try { res = await fetch(`/api${path}`, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } }); }
  catch { throw new RequestError(navigator.onLine ? 'The server could not be reached.' : 'You are offline. Reconnect and try again.', 0); }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new RequestError(body?.error?.message ?? `The request failed (${res.status}).`, res.status);
  return body as T;
}

export function useLoad<T>(path: string) {
  const [state, set] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    set(s => ({ ...s, loading: true, error: undefined }));
    api<T>(path).then(data => live && set({ data, loading: false }), e => live && set({ error: e.message, loading: false }));
    return () => { live = false; };
  }, [path, n]);
  return { ...state, reload: useCallback(() => setN(x => x + 1), []) };
}

export function Loaded<T>({ q, children }: { q: ReturnType<typeof useLoad<T>>; children: (data: T) => ReactNode }) {
  if (q.error) return <div className="notice bad" role="alert"><p>{q.error}</p><button onClick={q.reload}>Try again</button></div>;
  if (!q.data) return <p className="muted" role="status">Loading…</p>;
  return <>{children(q.data)}</>;
}

/** A form that sends one create request. The idempotency key stays the same while the content does, so retries are safe. */
export function CreateForm({ path, body, submit, onDone, children }: { path: string; body: () => unknown; submit: string; onDone: (res: any) => void; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const last = useRef({ body: '', key: '' });
  async function send(e: FormEvent) {
    e.preventDefault();
    setError('');
    const text = JSON.stringify(body());
    if (text !== last.current.body) last.current = { body: text, key: crypto.randomUUID() };
    setBusy(true);
    try {
      const res = await api(path, { method: 'POST', body: text, headers: { 'idempotency-key': last.current.key } });
      last.current = { body: '', key: '' };
      onDone(res);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={send} className="form">
      {children}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : submit}</button>
    </form>
  );
}

export const Field = ({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) =>
  <label className={wide ? 'field wide' : 'field'}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;

export const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const Status = ({ value }: { value: string }) => <span className={`status s-${value}`}>{value}</span>;

const HOLLOW: Record<string, string> = { k: '♔', q: '♕', r: '♖', b: '♗', n: '♘', p: '♙' };
const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
/** How one piece is drawn with the given looks: a drawn set's image, a letter, or a chess glyph. */
export function pieceContent(p: string, e: Equipped): ReactNode {
  const art = pieceSetOf(e.pieces);
  if (art) return <img src={pieceFile(art.id, p)} alt="" draggable={false} />;
  if (e.pieces === 'pieces-letters') return p.toUpperCase();
  return (e.pieces === 'pieces-outline' ? HOLLOW : GLYPH)[p.toLowerCase()] + '\uFE0E';
}

export function Board({ fen, highlight = [], looks, label, flipped }: { fen: string; highlight?: string[]; looks?: Equipped; label?: string; /** From Black's side. */ flipped?: boolean }) {
  const mine = useCosmetics().equipped;
  const e = looks ?? mine; // a shop preview passes its own looks; everywhere else shows what this browser has equipped
  const squares = fen.split(' ')[0]!.split('/').flatMap(rank => [...rank].flatMap(c => (/\d/.test(c) ? Array<string>(Number(c)).fill('') : [c])));
  const letters = e.pieces === 'pieces-letters', hollow = e.pieces === 'pieces-outline', coords = e.mods.includes('mod-coordinates');
  const art = pieceSetOf(e.pieces); // a set of drawn pieces, served from /pieces/<set>/
  return (
    <div className={`board ${boardClass(e)}`} style={boardStyle(e)} role="img" aria-label={label ?? `Chess position ${fen}`}>
      {squares.map((_, k) => {
        const i = flipped ? 63 - k : k, p = squares[i]!, file = 'abcdefgh'[i % 8]!, rank = 8 - Math.floor(i / 8);
        const piece = !p ? '' : art ? <img src={pieceFile(art.id, p)} alt={p} draggable={false} /> : letters ? p.toUpperCase() : (hollow ? HOLLOW : GLYPH)[p.toLowerCase()] + '\uFE0E';
        return <span key={i} className={`${(i + Math.floor(i / 8)) % 2 ? 'dark' : 'light'} ${p && (p === p.toUpperCase() ? 'white' : 'black')} ${highlight.includes(file + rank) ? 'hl' : ''}`}>
          {piece}{coords && k >= 56 && <i className="cf" aria-hidden>{file}</i>}{coords && k % 8 === 0 && <i className="cr" aria-hidden>{rank}</i>}</span>;
      })}
    </div>
  );
}
