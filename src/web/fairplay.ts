// Fair play in the browser.
//
// 1. While you play a rated game, the site's own engines are switched off in every tab of this browser: the Play page's computer
//    opponents, Computer vs computer and the Analyse page refuse to start or to search (a lock in localStorage, renewed while the
//    game page is open, announced to other tabs). This stops casual use of the site to cheat. It cannot stop an engine elsewhere:
//    another browser, another device, a program. Those are what the statistical review (src/shared/fairplay.ts) is for.
//
// 2. For each of your moves in an online game, your page tells the server what it saw while you thought: how long it lost focus,
//    whether the move came from a real click or key (a script's synthetic event is marked untrusted by the browser), whether the
//    browser is under automation (navigator.webdriver), whether the site's engines ran meanwhile, and whether elements the site
//    did not make appeared on the board (arrows or overlays drawn by an extension). A modified page can leave all of this out;
//    it can never make an honest player look worse, because each page reports only about its own player.
import { useSyncExternalStore } from 'react';
import type { MoveSignal } from '../shared/fairplay.ts';

const LOCK = 'ucrn-rated-lock', USED = 'ucrn-engine-used';
const LOCK_MS = 60_000, RENEW_MS = 20_000;
const chan: BroadcastChannel | null = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('ucrn-fairplay') : null;
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };
chan?.addEventListener('message', notify);
if (typeof window !== 'undefined') window.addEventListener('storage', e => { if (e.key === LOCK) notify(); });

/** The id of the rated game being played in this browser, if any. */
export function ratedGameInProgress(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(LOCK) ?? 'null') as { id: string; until: number } | null;
    return v && v.until > Date.now() ? v.id : null;
  } catch { return null; }
}

/** Holds the lock while a rated game is on screen; returns the function that releases it. */
export function holdRatedLock(id: string): () => void {
  const renew = () => { localStorage.setItem(LOCK, JSON.stringify({ id, until: Date.now() + LOCK_MS })); chan?.postMessage('lock'); notify(); };
  renew();
  const t = setInterval(renew, RENEW_MS);
  return () => {
    clearInterval(t);
    if (ratedGameInProgress() === id) localStorage.removeItem(LOCK);
    chan?.postMessage('unlock'); notify();
  };
}

export class EnginesLocked extends Error {}
/** Throws if a rated game is being played in this browser. Every engine the site runs for a person calls this first. */
export function assertEnginesAllowed(): void {
  if (ratedGameInProgress()) throw new EnginesLocked('The site’s engines are off while you play a rated game. They come back when it ends.');
}
/** Records that one of the site's engines searched just now (reported with your moves in a rated game). */
export function noteEngineUse(): void { try { localStorage.setItem(USED, String(Date.now())); } catch { /* private mode */ } }

/** React: the rated game in progress in this browser, re-read when it changes in any tab. */
export function useRatedLock(): string | null {
  return useSyncExternalStore(l => { listeners.add(l); const t = setInterval(l, 5000); return () => { listeners.delete(l); clearInterval(t); }; }, ratedGameInProgress);
}

/** Elements the board itself draws; anything else appearing inside it was put there by something other than this site. */
const BOARD_TAGS = new Set(['DIV', 'SPAN', 'IMG', 'BUTTON', 'I', 'SMALL', 'B', 'CANVAS']);

/**
 * Signs that the page was changed from outside: browser functions the site relies on replaced by script (a userscript or
 * extension wrapping them to read or drive the game), userscript-manager objects in the page, and scripts the site did not
 * serve. Some ordinary extensions also wrap functions, so this is evidence for a reviewer, never a verdict on its own; and a
 * determined person can hide all of it. Counted once per check: the number of distinct signs.
 */
export function tamperSigns(): string[] {
  const out: string[] = [];
  const nativeToString = Function.prototype.toString;
  const isNative = (f: unknown) => { try { return typeof f === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(nativeToString.call(f)); } catch { return false; } };
  const checks: [string, unknown][] = [
    ['fetch', window.fetch], ['XMLHttpRequest.open', XMLHttpRequest.prototype.open], ['XMLHttpRequest.send', XMLHttpRequest.prototype.send],
    ['WebSocket.send', WebSocket.prototype.send], ['addEventListener', EventTarget.prototype.addEventListener], ['dispatchEvent', EventTarget.prototype.dispatchEvent],
    ['MutationObserver', window.MutationObserver], ['Function.toString', nativeToString], ['HTMLElement.click', HTMLElement.prototype.click],
    ['setTimeout', window.setTimeout], ['requestAnimationFrame', window.requestAnimationFrame], ['Storage.setItem', Storage.prototype.setItem],
    ['Storage.getItem', Storage.prototype.getItem], ['JSON.parse', JSON.parse], ['postMessage', window.postMessage],
  ];
  for (const [name, f] of checks) if (!isNative(f)) out.push(`patched ${name}`);
  for (const k of ['GM_info', 'GM', 'unsafeWindow', 'GM_xmlhttpRequest', 'GM_addElement', '__tampermonkey', '__violentmonkey']) if (k in window) out.push(`userscript manager (${k})`);
  for (const sc of document.querySelectorAll('script')) {
    let ours = false;
    try { ours = !!sc.src && new URL(sc.src, location.href).origin === location.origin && /\/(app|board3d)[\w.-]*\.js$/.test(new URL(sc.src, location.href).pathname); } catch { /* bad URL: not ours */ }
    if (!ours) out.push(sc.src ? `script from ${(() => { try { return new URL(sc.src).host; } catch { return 'elsewhere'; } })()}` : 'inline script');
  }
  return out;
}

/** Watches one player's thinking time in an online game and produces the report sent with each move. */
export class MoveMonitor {
  private thinkingSince = Date.now();
  private blurMs = 0; private blurs = 0; private hiddenAt: number | null = null;
  private foreign = 0;
  private lastInput: { trusted: boolean; at: number } | null = null;
  private observer: MutationObserver | null = null;
  private readonly onInput = (e: Event) => { this.lastInput = { trusted: e.isTrusted, at: Date.now() }; };
  private readonly onHide = () => { if (this.hiddenAt === null) { this.hiddenAt = Date.now(); this.blurs++; } };
  private readonly onShow = () => { if (this.hiddenAt !== null) { this.blurMs += Date.now() - this.hiddenAt; this.hiddenAt = null; } };
  private readonly onVisibility = () => (document.visibilityState === 'hidden' ? this.onHide() : this.onShow());

  constructor(private readonly root: () => Element | null) {
    for (const t of ['pointerdown', 'mousedown', 'click', 'keydown', 'touchstart']) document.addEventListener(t, this.onInput, true);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onHide); window.addEventListener('focus', this.onShow);
    this.observer = new MutationObserver(records => {
      const board = this.root();
      for (const r of records) for (const n of r.addedNodes) {
        if (!(n instanceof Element)) continue;
        if (n.tagName === 'SCRIPT' || n.tagName === 'IFRAME') this.foreign++;
        else if (board?.contains(n) && (!BOARD_TAGS.has(n.tagName) || n.querySelector('svg, line, polygon, path'))) this.foreign++;
      }
    });
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  /** It is this player's turn: thinking starts now. */
  turnStarted(): void {
    this.thinkingSince = Date.now(); this.blurMs = 0; this.blurs = 0; this.foreign = 0;
    this.hiddenAt = document.visibilityState === 'hidden' || !document.hasFocus() ? Date.now() : null;
  }

  /** The report for the move being sent now. */
  report(): MoveSignal {
    const now = Date.now();
    const blurMs = this.blurMs + (this.hiddenAt !== null ? now - this.hiddenAt : 0);
    const used = Number(localStorage.getItem(USED) ?? 0);
    return {
      blurMs: Math.round(blurMs), blurs: this.blurs, foreign: this.foreign,
      untrusted: this.lastInput !== null && !this.lastInput.trusted,
      automation: navigator.webdriver === true,
      engineTab: used >= this.thinkingSince - 1000,
      tamper: Math.min(20, tamperSigns().length),
    };
  }

  dispose(): void {
    for (const t of ['pointerdown', 'mousedown', 'click', 'keydown', 'touchstart']) document.removeEventListener(t, this.onInput, true);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('blur', this.onHide); window.removeEventListener('focus', this.onShow);
    this.observer?.disconnect();
  }
}
