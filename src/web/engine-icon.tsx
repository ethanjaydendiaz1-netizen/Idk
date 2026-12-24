import { useState } from 'react';

const LOGOS: [RegExp, string][] = [[/stockfish/i, '/brand/stockfish.png'], [/leela|lc0|maia/i, '/brand/lc0.svg'], [/triumviratus/i, '/brand/triumviratus.svg'], [/pawnocchio/i, '/brand/pawnocchio.png']];

const STUDENT = 'M6 21h12v-2H6zM7.5 17.5h9L15.4 10H8.6zM6.5 3.5h2.5v2h2v-2h2v2h2v-2h2.5v4.2L16 9H8L6.5 7.7z';
const BOT = 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z';

const PERSON = 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4.5 20.5c0-4 3.3-6.5 7.5-6.5s7.5 2.5 7.5 6.5z';

const initials = (name: string) => name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?';

/** The engine's own logo where the site has it, else a lettered tile. */
export function EngineIcon({ name, size = 36 }: { name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size };
  if (/ucrn student|^mini\b/i.test(name)) return <span className="engine-icon own" style={style} aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d={STUDENT} /></svg></span>;
  if (/^practice partner/i.test(name)) return <span className="engine-icon own" style={style} aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d={PERSON} /></svg></span>;
  if (/variant bot/i.test(name)) return <span className="engine-icon bot" style={style} aria-hidden="true"><svg viewBox="0 0 24 24"><path d={BOT} fill="currentColor" /></svg></span>;
  const logo = LOGOS.find(([re]) => re.test(name))?.[1];
  if (logo && !failed) return <span className={`engine-icon logo ${logo.endsWith('.svg') ? 'dark' : ''}`} style={style} aria-hidden="true"><img src={logo} alt="" onError={() => setFailed(true)} /></span>;
  return <span className="engine-icon letters" style={{ ...style, fontSize: size * 0.38 }} aria-hidden="true">{initials(name)}</span>;
}
