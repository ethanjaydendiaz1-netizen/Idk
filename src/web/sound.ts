// The sounds of a game, made in the browser from noise and sine waves: there are no recordings to download or license.
import { useEffect, useRef } from 'react';
import { prefs } from './prefs.ts';

export type Sound = 'move' | 'capture' | 'check' | 'start' | 'end' | 'low';
let ctx: AudioContext | null = null;

/** A wooden knock: a very short burst of filtered noise over a quickly fading low tone. */
function knock(a: AudioContext, out: AudioNode, at: number, tone: number, level: number) {
  const n = Math.round(a.sampleRate * 0.04), buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 4;
  const src = a.createBufferSource(); src.buffer = buf;
  const band = a.createBiquadFilter(); band.type = 'bandpass'; band.frequency.value = tone * 7; band.Q.value = 0.9;
  const ng = a.createGain(); ng.gain.value = level * 0.9;
  src.connect(band).connect(ng).connect(out); src.start(at);
  note(a, out, at, tone, 0.09, level);
}
function note(a: AudioContext, out: AudioNode, at: number, freq: number, seconds: number, level: number) {
  const o = a.createOscillator(), g = a.createGain();
  o.frequency.setValueAtTime(freq, at); g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(level, at + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  o.connect(g).connect(out); o.start(at); o.stop(at + seconds + 0.02);
}

export function playSound(s: Sound): void {
  const p = prefs();
  if (!p.sound || p.volume === 0 || typeof AudioContext === 'undefined') return;
  try {
    ctx ??= new AudioContext();
    // Browsers hold sound back until the visitor has clicked or typed; after that it can start.
    if (ctx.state === 'suspended') void ctx.resume();
    const a = ctx, out = a.createGain(), t = a.currentTime + 0.005;
    out.gain.value = p.volume; out.connect(a.destination);
    if (s === 'move') knock(a, out, t, 210, 0.5);
    if (s === 'capture') { knock(a, out, t, 260, 0.55); knock(a, out, t + 0.055, 170, 0.5); }
    if (s === 'check') { knock(a, out, t, 210, 0.5); note(a, out, t + 0.03, 660, 0.22, 0.16); }
    if (s === 'low') { note(a, out, t, 880, 0.08, 0.16); note(a, out, t + 0.14, 880, 0.08, 0.16); }
    if (s === 'start') { note(a, out, t, 392, 0.2, 0.16); note(a, out, t + 0.11, 523, 0.28, 0.16); }
    if (s === 'end') { note(a, out, t, 523, 0.3, 0.17); note(a, out, t + 0.14, 392, 0.34, 0.17); note(a, out, t + 0.28, 330, 0.5, 0.17); }
  } catch { /* no sound device */ }
}

const pieces = (fen: string) => fen.split(' ')[0]!.split('[')[0]!.replace(/[^a-z]/gi, '').length;

/** Plays the sound of each new move: `ply` counts the moves, `fen` is the position now. The position a page opens with is silent. */
export function useMoveSounds(ply: number, fen: string | null, check: boolean, over: boolean): void {
  const last = useRef<{ ply: number; fen: string | null; over: boolean } | null>(null);
  useEffect(() => {
    const before = last.current;
    last.current = { ply, fen, over };
    if (!before) return;
    if (over && !before.over) return playSound('end');
    if (ply > before.ply) playSound(check ? 'check' : fen && before.fen && pieces(fen) < pieces(before.fen) ? 'capture' : 'move');
  }, [ply, over]);
}
