// Settings: how the site looks and sounds in this browser, what it keeps here, and the owner's part.
import { useComputerGames } from './play/computer-games.ts';
import { usePuzzleRecord } from './puzzle-store.ts';
import { useEffect, useState, type FormEvent } from 'react';
import { rewardKey, useCosmetics } from './cosmetics.ts';
import { FairPlayReview } from './fairplay-admin.tsx';
import type { SiteInfo } from './help.tsx';
import { api, Field, Loaded, useLoad } from './lib.tsx';
import { listMyEngines, removeMyEngine } from './play/my-engines.ts';
import { setPrefs, usePrefs, type Theme } from './prefs.ts';
import { Reviewers } from './reviewers.tsx';
import { playSound } from './sound.ts';

export interface Session { configured: boolean; admin: boolean }

const THEMES: [Theme, string, string][] = [['dark', 'Dark', 'The site’s own look'], ['light', 'Light', 'For bright rooms'], ['system', 'Like my device', 'Follows your device’s setting']];

function Preferences() {
  const p = usePrefs();
  const [bar, setBar] = useState(() => localStorage.getItem('ucrn-evalbar') !== 'off');
  return (
    <section aria-label="This browser" className="prefs">
      <h2>Colours</h2>
      <div className="theme-picker" role="radiogroup" aria-label="Colours">{THEMES.map(([id, name, note]) => <label key={id} className={p.theme === id ? 'on' : ''}>
        <input type="radio" name="theme" checked={p.theme === id} onChange={() => setPrefs({ theme: id })} /><span className={`swatch ${id}`} aria-hidden="true"><i /><i /><i /></span><b>{name}</b><small>{note}</small></label>)}</div>
      <p className="muted">Boards and pieces are chosen in the <a href="#/rewards/items">shop</a>.</p>
      <h2>Playing</h2>
      <div className="switches">
        <label className="switch"><span><b>Move sounds</b><small>A knock for a move, two for a capture, a note for check</small></span><input type="checkbox" role="switch" checked={p.sound} onChange={e => { setPrefs({ sound: e.target.checked }); if (e.target.checked) playSound('move'); }} /></label>
        {p.sound && <label className="switch"><span><b>Volume</b></span><input type="range" min={0} max={1} step={0.05} value={p.volume} aria-valuetext={`${Math.round(p.volume * 100)}%`} onChange={e => setPrefs({ volume: Number(e.target.value) })} onPointerUp={() => playSound('capture')} onKeyUp={() => playSound('capture')} /></label>}
        <label className="switch"><span><b>Confirm each online move</b><small>Shows the move on the board and waits for you to press “Play it”. Your clock keeps running.</small></span><input type="checkbox" role="switch" checked={p.confirmMoves} onChange={e => setPrefs({ confirmMoves: e.target.checked })} /></label>
        <label className="switch"><span><b>Evaluation bar</b><small>Beside the board, in games against the computer only</small></span><input type="checkbox" role="switch" checked={bar} onChange={e => { localStorage.setItem('ucrn-evalbar', e.target.checked ? 'on' : 'off'); setBar(e.target.checked); }} /></label>
        <label className="switch"><span><b>Less movement</b><small>Turns off transitions and animated looks. Your device’s own setting for this is followed too.</small></span><input type="checkbox" role="switch" checked={p.calm} onChange={e => setPrefs({ calm: e.target.checked })} /></label>
      </div>
    </section>
  );
}

const count = (prefix: string) => Object.keys(localStorage).filter(k => k.startsWith(prefix)).length;
/** What this site has stored in this browser, and a way to remove all of it. */
function Stored() {
  const { key } = useCosmetics(), games = useComputerGames(), puzzles = usePuzzleRecord();
  const [engines, setEngines] = useState<{ id: string; name: string; sizeBytes: number }[]>([]);
  const [gone, setGone] = useState(false);
  useEffect(() => { void listMyEngines().then(setEngines); }, []);
  const seats = count('ucrn-play-seat:');
  async function clear() {
    if (!confirm(`Remove everything this site keeps in this browser?${rewardKey() ? '\n\nThis includes your reward key. Without a copy of it, its points, items and rating are lost for good.' : ''}${seats ? '\n\nYou will not be able to go on with online games you are playing.' : ''}`)) return;
    for (const e of engines) await removeMyEngine(e.id);
    for (const s of [localStorage, sessionStorage]) for (const k of Object.keys(s)) if (k.startsWith('ucrn')) s.removeItem(k);
    setGone(true);
    setTimeout(() => location.reload(), 600);
  }
  return (
    <section aria-label="Kept in this browser">
      <h2>Kept in this browser</h2>
      <dl className="facts">
        <dt>Reward key</dt><dd>{key ? <>One key. <a href="#/rewards/key">Copy it somewhere safe</a>: nobody can recover it.</> : <>None. <a href="#/rewards/key">Make one</a> to keep a rating and points.</>}</dd>
        <dt>Online games</dt><dd>{seats ? `The seat keys of ${seats} game${seats === 1 ? '' : 's'}, which prove that you are the player` : 'None'}</dd>
        <dt>Computer games</dt><dd>{games.length ? `${games.length} game${games.length === 1 ? '' : 's'}, to carry on or review` : 'None'}</dd>
        <dt>Puzzles</dt><dd>{puzzles.tried ? `Your puzzle rating and the results of ${puzzles.tried.toLocaleString('en')} puzzles` : 'None'}</dd>
        <dt>Your engines</dt><dd>{engines.length ? engines.map(e => `${e.name} (${(e.sizeBytes / 1e6).toFixed(1)} MB)`).join(', ') : 'None'}</dd>
        <dt>Other</dt><dd>The settings above, the name you play under, your board and pieces, review settings, and mistakes saved for practice</dd>
      </dl>
      <p><button className="danger" onClick={clear} disabled={gone}>{gone ? 'Removed' : 'Remove everything from this browser'}</button></p>
    </section>
  );
}

function Administrator({ session, refresh }: { session: Session; refresh: () => void }) {
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const health = useLoad<SiteInfo>('/health');
  async function signIn(e: FormEvent) {
    e.preventDefault(); setError('');
    try { await api('/admin/session', { method: 'POST', body: JSON.stringify({ secret }) }); setSecret(''); refresh(); }
    catch (x) { setError((x as Error).message); }
  }
  return (
    <>
      <h2>Administrator</h2>
      {!session.configured ? <p className="notice">Sign-in is off. Set the ADMIN_SECRET and SESSION_KEY secrets on the Worker, each at least 24 characters. The README shows how.</p>
        : session.admin ? <><p>You are signed in for up to 8 hours.</p><button onClick={async () => { try { await api('/admin/session', { method: 'DELETE' }); refresh(); } catch (x) { setError((x as Error).message); } }}>Sign out</button></>
        : <><p className="muted">For the owner of this site.</p><form onSubmit={signIn} className="form narrow"><Field label="Administrator secret" wide><input type="password" autoComplete="current-password" required value={secret} onChange={e => setSecret(e.target.value)} /></Field><button className="primary">Sign in</button></form></>}
      {error && <p className="notice bad" role="alert">{error}</p>}
      {session.admin && health.data && (!health.data.source || !health.data.contact) && <div className="notice"><p><b>Before you open the site to the public:</b></p><ul className="terms">
        {!health.data.source && <li>Set the variable <code>SOURCE_URL</code> to the address of this site’s source code. Its licence, the AGPL, entitles visitors to it, and Help says where to get it.</li>}
        {!health.data.contact && <li>Set <code>CONTACT</code> to an email or web address where people can ask about their data. Help shows it.</li>}</ul></div>}
      <Reviewers admin={session.admin} />
      {session.admin && <FairPlayReview />}
      <h2>This server</h2>
      <Loaded q={health}>{h => <dl className="facts"><dt>Status</dt><dd>{h.status}</dd><dt>Release</dt><dd>{h.release}</dd><dt>Database schema</dt><dd>{h.schemaVersion}</dd></dl>}</Loaded>
    </>
  );
}

export const Settings = (p: { session: Session; refresh: () => void }) => (
  <>
    <header className="page"><h1>Settings</h1></header>
    <Preferences />
    <Stored />
    <Administrator {...p} />
  </>
);
