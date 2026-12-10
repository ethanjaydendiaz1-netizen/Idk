// Cinematic intros, one per opponent, drawn live on a canvas (no video files, nothing downloaded). About 7.5 seconds; any click,
// key or the Skip button ends one at once. With "reduce motion" set in the system, a still title card is shown for a moment instead.
//
//  Leela      Inside a neural network: the camera drifts between neurons while signals fire along synapses, pulls back until the
//             neurons gather into the shape of a brain, and the brain folds flat into the 64 squares of a board.
//  Stockfish  The deep: a search tree grows down through dark water like glowing coral; branch after branch is cut away (alpha-beta
//             pruning) while one line burns gold; the camera dives down that line and the last position opens into a board.
//  Student    A blueprint: a pawn is drafted line by line, weights tick by and a loss curve falls; the grid paper becomes a board.
//  Bot        Clockwork: brass gears mesh and turn, the names of the variants orbit, and the centre gear becomes the board.
//  Online     A globe of lights turns; two points, you and your opponent, are joined by an arc; the arc's pulse lands on a board.
import { useEffect, useRef } from 'react';
import type { IntroKind } from './opponents.ts';

export const INTRO_SECONDS = 7.6;
const FADE = 0.5;

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => { t = clamp(t); return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; };
const easeOut = (t: number) => 1 - (1 - clamp(t)) ** 3;
/** 0 before a, rising to 1 at b. */
const span = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

type Ctx = CanvasRenderingContext2D;
interface Scene { draw(c: Ctx, t: number, w: number, h: number): void }

// ------------------------------------------------------------------ shared film look

function letterbox(c: Ctx, t: number, w: number, h: number) {
  const bar = h * 0.085 * easeOut(span(t, 0, 0.8)) * (1 - easeOut(span(t, INTRO_SECONDS - 0.9, INTRO_SECONDS)));
  c.fillStyle = '#000'; c.fillRect(0, 0, w, bar); c.fillRect(0, h - bar, w, bar);
}
function vignette(c: Ctx, w: number, h: number, strength = 0.75) {
  const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.hypot(w, h) * 0.6);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${strength})`);
  c.fillStyle = g; c.fillRect(0, 0, w, h);
}
function grain(c: Ctx, w: number, h: number, t: number) {
  const r = rng(Math.floor(t * 24) + 7);
  c.fillStyle = 'rgba(255,255,255,0.035)';
  for (let i = 0; i < 220; i++) c.fillRect(r() * w, r() * h, 1.2, 1.2);
}
/** The title: letters close in from wide spacing, with a light sweep, then the subtitle. */
function title(c: Ctx, t: number, w: number, h: number, text: string, sub: string, color: string, glow: string, at: number) {
  const k = span(t, at, at + 1.3), out = 1 - span(t, INTRO_SECONDS - 0.5, INTRO_SECONDS);
  if (k <= 0) return;
  const size = Math.min(w * 0.11, h * 0.16);
  c.save();
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = `800 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const spacing = lerp(size * 0.9, size * 0.12, easeOut(k));
  const letters = [...text];
  const widths = letters.map(l => c.measureText(l).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * (letters.length - 1);
  let x = w / 2 - total / 2;
  const y = h * 0.5;
  c.shadowColor = glow; c.shadowBlur = size * 0.35;
  letters.forEach((l, i) => {
    const li = clamp(k * 1.6 - i / letters.length * 0.6);
    c.globalAlpha = easeOut(li) * out;
    c.fillStyle = color;
    c.fillText(l, x + widths[i]! / 2, y + (1 - easeOut(li)) * size * 0.25);
    x += widths[i]! + spacing;
  });
  // Light sweep across the word.
  const sweep = span(t, at + 0.5, at + 1.6);
  if (sweep > 0 && sweep < 1) {
    c.globalCompositeOperation = 'lighter';
    const sx = w / 2 - total / 2 + sweep * total;
    const g = c.createLinearGradient(sx - size, 0, sx + size, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.shadowBlur = 0; c.globalAlpha = out;
    c.fillRect(w / 2 - total / 2, y - size * 0.6, total, size * 1.2);
    c.globalCompositeOperation = 'source-over';
  }
  c.shadowBlur = 0;
  c.globalAlpha = easeOut(span(t, at + 0.7, at + 1.6)) * out;
  c.font = `500 ${size * 0.2}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  c.fillStyle = 'rgba(235,240,250,0.85)';
  c.fillText(sub.toUpperCase().split('').join(' '), w / 2, y + size * 0.78);
  c.restore();
}
function caption(c: Ctx, t: number, w: number, h: number, text: string) {
  const a = span(t, 0.4, 1.0) * (1 - span(t, 2.0, 2.6));
  if (a <= 0) return;
  c.save(); c.globalAlpha = a; c.fillStyle = 'rgba(230,235,245,0.8)';
  c.font = `600 ${Math.max(11, h * 0.018)}px system-ui, sans-serif`; c.textAlign = 'left';
  c.fillText(text.toUpperCase().split('').join(' '), w * 0.06, h * 0.14);
  c.restore();
}
/** A glowing 8×8 board appearing at (x, y) with side `size`; `k` from 0 to 1. */
function glowBoard(c: Ctx, x: number, y: number, size: number, k: number, light: string, dark: string, edge: string) {
  if (k <= 0) return;
  const s = size / 8;
  c.save();
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const d = Math.hypot(f - 3.5, r - 3.5) / 5;
    const a = easeOut(clamp(k * 1.8 - d));
    if (a <= 0) continue;
    c.globalAlpha = a;
    c.fillStyle = (r + f) % 2 ? dark : light;
    const inset = (1 - a) * s * 0.5;
    c.fillRect(x - size / 2 + f * s + inset, y - size / 2 + r * s + inset, s - inset * 2, s - inset * 2);
  }
  c.globalAlpha = easeOut(k); c.strokeStyle = edge; c.lineWidth = Math.max(1, size * 0.006); c.shadowColor = edge; c.shadowBlur = size * 0.05;
  c.strokeRect(x - size / 2, y - size / 2, size, size);
  c.restore();
}

// ------------------------------------------------------------------ Leela: the brain

function leelaScene(): Scene {
  const r = rng(1913);
  const N = 380;
  type Neuron = { v: [number, number, number]; b: [number, number, number]; g: [number, number]; flash: number; hue: number; edges: number[]; bedges: number[] };
  const neurons: Neuron[] = [];
  // Brain, seen from the side: a folded cerebrum, the cerebellum tucked under its back, and the brain stem.
  const brainPoint = (): [number, number, number] => {
    const part = r();
    if (part < 0.8) {
      const a = r() * Math.PI * 2; // a dome over a flatter underside, with a temporal lobe bulging low at the front
      const fold = 1 + 0.06 * Math.sin(a * 11) + 0.03 * Math.sin(a * 23);
      const shell = (0.35 + 0.65 * Math.sqrt(r())) * fold;
      let x = Math.cos(a) * shell, y = -Math.sin(a) * 0.66 * shell;
      if (y > 0) { y *= 0.42; if (x > 0.1) y += 0.12 * Math.sin(Math.min(1, x) * Math.PI) * shell; }
      return [x, y, (r() * 2 - 1) * 0.42 * Math.sqrt(Math.max(0, 1 - (x * x) / 1.1))];
    }
    if (part < 0.93) { const a = r() * Math.PI * 2, k = Math.sqrt(r()); return [-0.62 + Math.cos(a) * 0.3 * k, 0.3 + Math.sin(a) * 0.17 * k, (r() * 2 - 1) * 0.25]; }
    return [-0.25 + (r() - 0.5) * 0.13, 0.32 + r() * 0.42, (r() * 2 - 1) * 0.06];
  };
  for (let i = 0; i < N; i++) {
    const sq = i % 64;
    neurons.push({ v: [(r() * 2 - 1) * 2.2, (r() * 2 - 1) * 1.4, 0.3 + r() * 7], b: brainPoint(), g: [(sq % 8) - 3.5 + (r() - 0.5) * 0.5, Math.floor(sq / 8) - 3.5 + (r() - 0.5) * 0.5], flash: 0, hue: r(), edges: [], bedges: [] });
  }
  const nearest = (key: 'v' | 'b', i: number, k: number) => neurons.map((n, j) => [j, (n[key][0] - neurons[i]![key][0]) ** 2 + (n[key][1] - neurons[i]![key][1]) ** 2 + (n[key][2] - neurons[i]![key][2]) ** 2] as const)
    .filter(([j]) => j !== i).sort((x, y) => x[1] - y[1]).slice(0, k).map(([j]) => j);
  for (let i = 0; i < N; i++) { neurons[i]!.edges = nearest('v', i, 3); neurons[i]!.bedges = nearest('b', i, 2); }
  const pulses = Array.from({ length: 70 }, () => ({ from: Math.floor(r() * N), to: 0, k: r(), speed: 1.4 + r() * 2.2 }));
  for (const p of pulses) p.to = neurons[p.from]!.edges[0]!;
  let last = 0;
  return {
    draw(c, t, w, h) {
      const dt = Math.min(0.05, Math.max(0, t - last)); last = t;
      const bg = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) / 2);
      bg.addColorStop(0, '#160b33'); bg.addColorStop(0.6, '#08041a'); bg.addColorStop(1, '#020108');
      c.fillStyle = bg; c.fillRect(0, 0, w, h);
      const toBrain = ease(span(t, 2.5, 4.6)), toBoard = ease(span(t, 4.7, 6.1));
      // Camera: drift forward inside, then pull back fast as the brain forms.
      const camZ = lerp(lerp(-0.3, 1.6, easeOut(span(t, 0, 2.6))), -2.3, toBrain);
      const spin = (Math.sin(t * 0.7) * 0.35 - 0.2) * (1 - toBoard);
      const f = Math.min(w, h) * 0.9;
      const proj = (n: Neuron) => {
        let x: number, y: number, z: number;
        const bx = n.b[0] * Math.cos(spin) - n.b[2] * Math.sin(spin), bz = n.b[0] * Math.sin(spin) + n.b[2] * Math.cos(spin) + 0.9;
        x = lerp(n.v[0], bx * 1.9, toBrain); y = lerp(n.v[1], n.b[1] * 1.9, toBrain); z = lerp(n.v[2], bz * 1.9, toBrain);
        const gx = n.g[0] * 0.19, gy = n.g[1] * 0.19;
        x = lerp(x, gx, toBoard); y = lerp(y, gy, toBoard); z = lerp(z, 1.9, toBoard);
        const d = z - camZ;
        if (d <= 0.05) return null;
        return { x: w / 2 + (x * f) / d, y: h / 2 + (y * f) / d, s: f / d, d };
      };
      const pts = neurons.map(proj);
      c.globalCompositeOperation = 'lighter';
      // Synapses: the network's own wiring inside, the brain's folds once it has formed.
      c.lineWidth = 1;
      for (let i = 0; i < N; i++) {
        const a = pts[i];
        if (!a) continue;
        for (const [list, weight, col] of [[neurons[i]!.edges, 1 - toBrain, '140,120,255'], [neurons[i]!.bedges, toBrain, '170,150,255']] as const) {
          if (weight <= 0.01) continue;
          for (const j of list) {
            const b = pts[j];
            if (!b) continue;
            c.strokeStyle = `rgba(${col},${clamp(1.6 / a.d) * (1 - toBoard) * 0.24 * weight})`;
            c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();
          }
        }
      }
      // Signals travelling along synapses; arriving lights the neuron and sends the signal on.
      for (const p of pulses) {
        p.k += dt * p.speed * (1 + toBrain);
        if (p.k >= 1) { neurons[p.to]!.flash = 1; p.from = p.to; p.to = neurons[p.to]!.edges[Math.floor(r() * 3)]!; p.k = 0; }
        const a = pts[p.from], b = pts[p.to];
        if (!a || !b || toBoard > 0.8) continue;
        const x = lerp(a.x, b.x, p.k), y = lerp(a.y, b.y, p.k), s = Math.max(1.5, lerp(a.s, b.s, p.k) * 0.012);
        const g = c.createRadialGradient(x, y, 0, x, y, s * 4);
        g.addColorStop(0, 'rgba(255,255,255,0.9)'); g.addColorStop(1, 'rgba(120,230,255,0)');
        c.fillStyle = g; c.fillRect(x - s * 4, y - s * 4, s * 8, s * 8);
      }
      // Neurons.
      for (let i = 0; i < N; i++) {
        const n = neurons[i]!, p = pts[i];
        n.flash = Math.max(0, n.flash - dt * 1.8);
        if (!p) continue;
        const size = Math.max(1, p.s * (0.012 + n.flash * 0.02)) * (1 - toBoard * 0.6);
        const col = n.hue < 0.5 ? [124, 243, 255] : [199, 125, 255];
        const a = clamp(2.2 / p.d) * (0.55 + n.flash * 0.45);
        const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, size * 3);
        g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(0.3, `rgba(${col},${a * 0.8})`); g.addColorStop(1, `rgba(${col},0)`);
        c.fillStyle = g; c.fillRect(p.x - size * 3, p.y - size * 3, size * 6, size * 6);
      }
      c.globalCompositeOperation = 'source-over';
      const boardSize = (0.19 * 8 * f) / (1.9 - camZ);
      glowBoard(c, w / 2, h / 2, boardSize, span(t, 5.4, 6.4), 'rgba(200,180,255,0.55)', 'rgba(60,30,120,0.75)', '#b48cff');
      if (t > 5.9) { c.fillStyle = `rgba(4,2,12,${0.55 * span(t, 5.9, 6.4)})`; c.fillRect(0, 0, w, h); }
      caption(c, t, w, h, 'UCRN · Play');
      title(c, t, w, h, 'LEELA', 'neural network · guided search', '#f3ecff', '#9b6dff', 5.9);
    },
  };
}

// ------------------------------------------------------------------ Stockfish: the deep

function stockfishScene(): Scene {
  const r = rng(2008);
  type Node = { x: number; y: number; depth: number; parent: number; pv: boolean; cut: boolean; at: number };
  const nodes: Node[] = [{ x: 0.5, y: 0.1, depth: 0, parent: -1, pv: true, cut: false, at: 0.4 }];
  const DEPTH = 6;
  const grow = (i: number) => {
    const n = nodes[i]!;
    if (n.depth >= DEPTH) return;
    const kids = n.depth < 2 ? 4 : 3;
    const spread = 0.42 / 2 ** (n.depth * 0.82);
    const pvKid = n.pv ? Math.floor(r() * kids) : -1;
    for (let k = 0; k < kids; k++) {
      const x = n.x + (k - (kids - 1) / 2) * spread / (kids - 1) * 2 + (r() - 0.5) * spread * 0.2;
      const child: Node = { x, y: n.y + 0.13 + r() * 0.015, depth: n.depth + 1, parent: i, pv: k === pvKid, cut: k !== pvKid && r() < 0.72, at: 0.4 + (n.depth + 1) * 0.42 + r() * 0.2 };
      nodes.push(child);
      if (!child.cut || child.depth < 2) grow(nodes.length - 1);
    }
  };
  grow(0);
  const leaf = nodes.filter(n => n.pv).sort((a, b) => b.depth - a.depth)[0]!;
  const snow = Array.from({ length: 160 }, () => ({ x: r(), y: r(), s: 0.5 + r() * 1.8, v: 0.01 + r() * 0.03 }));
  return {
    draw(c, t, w, h) {
      const bg = c.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#04364a'); bg.addColorStop(0.45, '#021822'); bg.addColorStop(1, '#00070b');
      c.fillStyle = bg; c.fillRect(0, 0, w, h);
      // Light from the surface: slow, swaying shafts.
      c.save(); c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 6; i++) {
        const x = w * (0.1 + i * 0.17) + Math.sin(t * 0.6 + i) * w * 0.03;
        const g = c.createLinearGradient(0, 0, 0, h * 0.8);
        g.addColorStop(0, 'rgba(120,220,230,0.10)'); g.addColorStop(1, 'rgba(120,220,230,0)');
        c.fillStyle = g; c.beginPath(); c.moveTo(x - w * 0.02, 0); c.lineTo(x + w * 0.02, 0); c.lineTo(x + w * 0.09, h * 0.8); c.lineTo(x - w * 0.05, h * 0.8); c.fill();
      }
      c.restore();
      // The dive: zoom towards the end of the principal line.
      const dive = ease(span(t, 4.3, 5.9));
      const zoom = lerp(1, 9, dive);
      const fx = leaf.x * w, fy = leaf.y * h;
      c.save();
      c.translate(lerp(0, w / 2 - fx * zoom, dive), lerp(0, h / 2 - fy * zoom, dive)); c.scale(zoom, zoom);
      // Marine snow drifting up.
      c.fillStyle = 'rgba(200,240,255,0.35)';
      for (const p of snow) { const y = ((p.y - t * p.v) % 1 + 1) % 1; c.fillRect(p.x * w, y * h, p.s / zoom, p.s / zoom); }
      // Sonar rings from the root.
      for (let k = 0; k < 3; k++) {
        const age = ((t - 0.3 - k * 1.1) % 3.3 + 3.3) % 3.3;
        if (t < 0.3 + k * 1.1) continue;
        c.strokeStyle = `rgba(120,240,220,${0.35 * (1 - age / 3.3)})`; c.lineWidth = 2 / zoom;
        c.beginPath(); c.arc(nodes[0]!.x * w, nodes[0]!.y * h, age * w * 0.22, 0, Math.PI * 2); c.stroke();
      }
      c.globalCompositeOperation = 'lighter';
      for (const n of nodes) {
        if (n.parent < 0) continue;
        const p = nodes[n.parent]!;
        const k = easeOut(span(t, n.at - 0.3, n.at));
        if (k <= 0) continue;
        // Cut branches flash red-orange as they are pruned, then fade to a faint trace.
        const cutAt = n.at + 0.35;
        const pruned = n.cut ? span(t, cutAt, cutAt + 0.5) : 0;
        const flash = n.cut ? Math.max(0, 1 - Math.abs(t - cutAt) * 5) : 0;
        const alpha = n.pv ? 0.95 : lerp(0.7, 0.1, pruned);
        const col = n.pv && t > n.at ? `rgba(255,${lerp(220, 200, span(t, n.at, n.at + 0.6))},120,${alpha})` : flash > 0 ? `rgba(255,120,80,${0.5 + flash * 0.5})` : `rgba(90,230,210,${alpha})`;
        const x1 = p.x * w, y1 = p.y * h, x2 = lerp(x1, n.x * w, k), y2 = lerp(y1, n.y * h, k);
        c.strokeStyle = col; c.lineWidth = (n.pv ? 3 : 1.4) / Math.sqrt(zoom) * (1 - n.depth * 0.08);
        c.shadowColor = '#ffcf70'; c.shadowBlur = n.pv ? 12 : 0;
        c.beginPath(); c.moveTo(x1, y1); c.quadraticCurveTo(x1, (y1 + y2) / 2, x2, y2); c.stroke();
        if (k >= 1) { c.fillStyle = col; c.beginPath(); c.arc(x2, y2, (n.pv ? 3.2 : 1.8) / Math.sqrt(zoom), 0, Math.PI * 2); c.fill(); }
      }
      c.restore();
      c.shadowBlur = 0;
      const boardK = span(t, 5.1, 6.2);
      glowBoard(c, w / 2, h / 2, Math.min(w, h) * lerp(0.05, 0.62, easeOut(boardK)), boardK, 'rgba(140,230,220,0.45)', 'rgba(10,60,70,0.85)', '#ffcf70');
      if (t > 5.8) { c.fillStyle = `rgba(0,8,12,${0.6 * span(t, 5.8, 6.3)})`; c.fillRect(0, 0, w, h); }
      caption(c, t, w, h, 'UCRN · Play');
      title(c, t, w, h, 'STOCKFISH', 'alpha-beta search · NNUE', '#e9fbff', '#2fd4c0', 5.8);
    },
  };
}

// ------------------------------------------------------------------ Student: the blueprint

function studentScene(): Scene {
  const r = rng(77);
  const weights = Array.from({ length: 40 }, () => (r() * 2 - 1).toFixed(3));
  // A pawn's profile, drawn as a lathe outline.
  const profile: [number, number][] = [[-0.34, 0.5], [-0.34, 0.42], [-0.22, 0.36], [-0.14, 0.12], [-0.2, 0.06], [-0.2, 0.0], [-0.1, -0.03], [-0.13, -0.18], [-0.13, -0.3], [-0.08, -0.38], [0, -0.41]];
  const path = [...profile, ...profile.slice().reverse().map(([x, y]) => [-x, y] as [number, number])];
  return {
    draw(c, t, w, h) {
      c.fillStyle = '#0c2f57'; c.fillRect(0, 0, w, h);
      const cell = Math.min(w, h) / 24;
      const toBoard = ease(span(t, 4.6, 6.0));
      // Graph paper.
      c.lineWidth = 1;
      for (let x = 0; x < w; x += cell) { c.strokeStyle = Math.round(x / cell) % 4 ? 'rgba(160,200,255,0.10)' : 'rgba(160,200,255,0.22)'; c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
      for (let y = 0; y < h; y += cell) { c.strokeStyle = Math.round(y / cell) % 4 ? 'rgba(160,200,255,0.10)' : 'rgba(160,200,255,0.22)'; c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
      const cx = w * 0.4, cy = h * 0.5, s = Math.min(w, h) * 0.6 * (1 - toBoard * 0.5);
      // Construction lines, then the pen tracing the pawn.
      const k = span(t, 0.5, 3.6);
      c.strokeStyle = `rgba(220,235,255,${0.25 * (1 - toBoard)})`; c.setLineDash([6, 6]);
      c.beginPath(); c.moveTo(cx, cy - s * 0.55); c.lineTo(cx, cy + s * 0.6); c.moveTo(cx - s * 0.5, cy + s * 0.5); c.lineTo(cx + s * 0.5, cy + s * 0.5); c.stroke();
      c.setLineDash([]);
      c.beginPath(); c.arc(cx, cy - s * 0.3, s * 0.13 * easeOut(span(t, 0.3, 1)), 0, Math.PI * 2); c.stroke();
      const n = Math.floor(k * (path.length - 1));
      c.strokeStyle = `rgba(240,248,255,${1 - toBoard})`; c.lineWidth = 2.2; c.shadowColor = '#bfe0ff'; c.shadowBlur = 8;
      c.beginPath();
      path.slice(0, n + 1).forEach(([x, y], i) => (i ? c.lineTo(cx + x * s, cy + y * s) : c.moveTo(cx + x * s, cy + y * s)));
      const frac = k * (path.length - 1) - n;
      if (n < path.length - 1) { const [x1, y1] = path[n]!, [x2, y2] = path[n + 1]!; const px = cx + lerp(x1, x2, frac) * s, py = cy + lerp(y1, y2, frac) * s; c.lineTo(px, py); c.stroke(); c.fillStyle = '#fff'; c.beginPath(); c.arc(px, py, 3.5, 0, Math.PI * 2); c.fill(); }
      else c.stroke();
      c.shadowBlur = 0;
      // Weights ticking, and the loss curve falling: it is learning.
      const px = w * 0.68, a = 1 - toBoard;
      c.fillStyle = `rgba(200,225,255,${0.75 * a})`; c.font = `${Math.max(10, h * 0.018)}px ui-monospace, monospace`;
      for (let i = 0; i < 12; i++) c.fillText(`w[${(i + Math.floor(t * 9)) % 768}] = ${weights[(i + Math.floor(t * 9)) % weights.length]}`, px, h * 0.24 + i * h * 0.026);
      const gx = px, gy = h * 0.62, gw = w * 0.24, gh = h * 0.18;
      c.strokeStyle = `rgba(200,225,255,${0.5 * a})`; c.lineWidth = 1; c.strokeRect(gx, gy, gw, gh);
      c.strokeStyle = `rgba(255,214,120,${a})`; c.lineWidth = 2; c.beginPath();
      const L = span(t, 1, 4.2);
      for (let i = 0; i <= 60 * L; i++) { const x = i / 60; const y = 0.15 + 0.8 * Math.exp(-x * 3.2) + 0.03 * Math.sin(i * 1.7); i ? c.lineTo(gx + x * gw, gy + (1 - y) * gh) : c.moveTo(gx + x * gw, gy + (1 - y) * gh); }
      c.stroke();
      c.fillStyle = `rgba(200,225,255,${0.7 * a})`; c.fillText('validation loss', gx, gy - 6);
      glowBoard(c, w / 2, h / 2, Math.min(w, h) * 0.6, span(t, 5.0, 6.2), 'rgba(220,236,255,0.6)', 'rgba(40,90,150,0.85)', '#ffd678');
      if (t > 5.9) { c.fillStyle = `rgba(6,22,40,${0.55 * span(t, 5.9, 6.4)})`; c.fillRect(0, 0, w, h); }
      caption(c, t, w, h, 'UCRN · Play');
      title(c, t, w, h, 'UCRN STUDENT', 'learning from the network', '#ffffff', '#7fb8ff', 5.9);
    },
  };
}

// ------------------------------------------------------------------ Variant bot: clockwork

function gear(c: Ctx, x: number, y: number, radius: number, teeth: number, angle: number) {
  c.save(); c.translate(x, y); c.rotate(angle);
  c.beginPath();
  for (let i = 0; i < teeth * 2; i++) {
    const a0 = (i / (teeth * 2)) * Math.PI * 2, a1 = ((i + 1) / (teeth * 2)) * Math.PI * 2;
    const rr = i % 2 ? radius : radius * 1.12;
    c.lineTo(Math.cos(a0) * rr, Math.sin(a0) * rr); c.lineTo(Math.cos(a1) * rr, Math.sin(a1) * rr);
  }
  c.closePath();
  const g = c.createRadialGradient(-radius * 0.3, -radius * 0.3, radius * 0.1, 0, 0, radius * 1.2);
  g.addColorStop(0, '#ffe7a8'); g.addColorStop(0.45, '#c8922f'); g.addColorStop(1, '#6b4513');
  c.fillStyle = g; c.fill();
  c.strokeStyle = 'rgba(40,24,6,0.6)'; c.lineWidth = 1.5; c.stroke();
  c.fillStyle = '#2a1a08';
  for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; c.beginPath(); c.arc(Math.cos(a) * radius * 0.55, Math.sin(a) * radius * 0.55, radius * 0.16, 0, Math.PI * 2); c.fill(); }
  c.beginPath(); c.arc(0, 0, radius * 0.18, 0, Math.PI * 2); c.fill();
  c.restore();
}
function botScene(): Scene {
  const names = ['CHESS960', 'FOG OF WAR', 'KING OF THE HILL', 'THREE-CHECK', 'ATOMIC', 'ANTICHESS', 'HORDE', 'RACING KINGS', 'CRAZYHOUSE'];
  return {
    draw(c, t, w, h) {
      const bg = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) / 2);
      bg.addColorStop(0, '#2a1d10'); bg.addColorStop(1, '#0a0704');
      c.fillStyle = bg; c.fillRect(0, 0, w, h);
      const zoom = lerp(1, 3.2, ease(span(t, 4.4, 5.9)));
      const R = Math.min(w, h) * 0.16;
      // A tick every half second: the gears turn in steps, like an escapement.
      const step = Math.floor(t * 2) + easeOut((t * 2) % 1);
      const base = step * 0.18;
      c.save(); c.translate(w / 2, h / 2); c.scale(zoom, zoom); c.translate(-w / 2, -h / 2);
      const gears: [number, number, number, number, number][] = [[w / 2, h / 2, R, 16, 1], [w / 2 + R * 2.05, h / 2 - R * 0.35, R * 0.75, 12, -16 / 12], [w / 2 - R * 1.95, h / 2 + R * 0.6, R * 0.8, 13, -16 / 13], [w / 2 + R * 1.4, h / 2 + R * 1.7, R * 0.55, 9, 16 / 9 * 0.9], [w / 2 - R * 1.1, h / 2 - R * 1.8, R * 0.6, 10, 16 / 10 * 0.95]];
      c.globalAlpha = 1 - span(t, 4.9, 5.7);
      gears.forEach(([x, y, rad, teeth, ratio], i) => gear(c, x, y, rad, teeth, base * ratio + i * 0.3));
      c.globalAlpha = 1;
      c.restore();
      // Variant names on an orbit.
      c.save(); c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = `700 ${Math.max(11, h * 0.024)}px system-ui, sans-serif`;
      const orbit = Math.min(w, h) * 0.42, fade = span(t, 0.6, 1.6) * (1 - span(t, 4.4, 5.0));
      names.forEach((n, i) => {
        const a = (i / names.length) * Math.PI * 2 + t * 0.35;
        const x = w / 2 + Math.cos(a) * orbit * 1.25, y = h / 2 + Math.sin(a) * orbit * 0.62;
        const front = (Math.sin(a) + 1) / 2;
        c.globalAlpha = fade * (0.35 + front * 0.65); c.fillStyle = '#ffe2a0'; c.shadowColor = '#ffb640'; c.shadowBlur = 10 * front;
        c.fillText(n, x, y);
      });
      c.restore();
      glowBoard(c, w / 2, h / 2, Math.min(w, h) * lerp(0.1, 0.6, easeOut(span(t, 5.0, 6.1))), span(t, 5.0, 6.1), 'rgba(255,226,160,0.55)', 'rgba(110,70,20,0.85)', '#ffcf70');
      if (t > 5.9) { c.fillStyle = `rgba(10,7,4,${0.55 * span(t, 5.9, 6.4)})`; c.fillRect(0, 0, w, h); }
      caption(c, t, w, h, 'UCRN · Play');
      title(c, t, w, h, 'VARIANT BOT', 'every mode · no peeking through the fog', '#fff3d6', '#ffb640', 5.9);
    },
  };
}

// ------------------------------------------------------------------ Online: the globe

function humanScene(opponent: string): Scene {
  const r = rng(5);
  const dots = Array.from({ length: 900 }, () => { const u = r() * Math.PI * 2, v = Math.acos(2 * r() - 1); return [Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u)] as const; });
  const A = [0.75, 0.38] as const, B = [2.25, -0.3] as const; // longitude, latitude of the two players
  const on = ([lon, lat]: readonly [number, number], rot: number) => { const x = Math.cos(lat) * Math.cos(lon + rot), y = -Math.sin(lat), z = Math.cos(lat) * Math.sin(lon + rot); return [x, y, z] as const; };
  return {
    draw(c, t, w, h) {
      c.fillStyle = '#03060d'; c.fillRect(0, 0, w, h);
      const R = Math.min(w, h) * 0.32 * lerp(1, 0.2, ease(span(t, 4.6, 5.8)));
      const rot = -0.25 + t * 0.06;
      const cx = w / 2, cy = h / 2;
      const glow = c.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.35);
      glow.addColorStop(0, 'rgba(80,150,255,0.25)'); glow.addColorStop(1, 'rgba(80,150,255,0)');
      c.fillStyle = glow; c.fillRect(0, 0, w, h);
      for (const [x, y, z] of dots) {
        const xr = x * Math.cos(rot) - z * Math.sin(rot), zr = x * Math.sin(rot) + z * Math.cos(rot);
        if (zr < -0.05) continue;
        c.fillStyle = `rgba(120,180,255,${0.15 + zr * 0.6})`;
        c.fillRect(cx + xr * R, cy + y * R, 1.6, 1.6);
      }
      const pa = on(A, rot), pb = on(B, rot);
      const k = ease(span(t, 1.4, 3.8));
      c.save(); c.globalCompositeOperation = 'lighter';
      // The arc: a great-circle path lifted off the surface.
      c.strokeStyle = 'rgba(255,214,120,0.9)'; c.lineWidth = 2.5; c.shadowColor = '#ffcf70'; c.shadowBlur = 14;
      c.beginPath();
      let tip: [number, number] | null = null;
      for (let i = 0; i <= 80 * k; i++) {
        const s = i / 80;
        const x = lerp(pa[0], pb[0], s), y = lerp(pa[1], pb[1], s), z = lerp(pa[2], pb[2], s);
        const n = Math.hypot(x, y, z) || 1, lift = 1 + Math.sin(s * Math.PI) * 0.45;
        const X = cx + (x / n) * R * lift, Y = cy + (y / n) * R * lift - Math.sin(s * Math.PI) * R * 0.35;
        i ? c.lineTo(X, Y) : c.moveTo(X, Y); tip = [X, Y];
      }
      c.stroke();
      for (const [p, label] of [[pa, 'YOU'], [pb, opponent.toUpperCase()]] as const) {
        if (p[2] < -0.1) continue;
        const X = cx + p[0] * R, Y = cy + p[1] * R, pulse = 6 + Math.sin(t * 6) * 2;
        c.fillStyle = '#ffd678'; c.beginPath(); c.arc(X, Y, pulse, 0, Math.PI * 2); c.fill();
        c.globalCompositeOperation = 'source-over'; c.shadowBlur = 0; c.fillStyle = 'rgba(255,240,210,0.9)';
        c.font = `700 ${Math.max(11, h * 0.02)}px system-ui, sans-serif`; c.globalAlpha = span(t, 0.8, 1.6) * (1 - span(t, 4.4, 5));
        c.fillText(label, X + 12, Y - 10); c.globalAlpha = 1; c.globalCompositeOperation = 'lighter'; c.shadowBlur = 14;
      }
      if (tip && k > 0 && k < 1) { c.fillStyle = '#fff'; c.beginPath(); c.arc(tip[0], tip[1], 4, 0, Math.PI * 2); c.fill(); }
      c.restore();
      glowBoard(c, w / 2, h / 2, Math.min(w, h) * lerp(0.08, 0.6, easeOut(span(t, 5.0, 6.1))), span(t, 5.0, 6.1), 'rgba(190,215,255,0.55)', 'rgba(25,45,90,0.85)', '#ffd678');
      if (t > 5.9) { c.fillStyle = `rgba(3,6,13,${0.55 * span(t, 5.9, 6.4)})`; c.fillRect(0, 0, w, h); }
      caption(c, t, w, h, 'UCRN · Play online');
      title(c, t, w, h, 'ONLINE', `you vs ${opponent}`, '#ffffff', '#6aa8ff', 5.9);
    },
  };
}

function sceneFor(kind: IntroKind, opponent: string): Scene {
  return kind === 'lc0' ? leelaScene() : kind === 'stockfish' ? stockfishScene() : kind === 'student' ? studentScene() : kind === 'bot' ? botScene() : humanScene(opponent);
}
const NAMES: Record<IntroKind, [string, string]> = { lc0: ['Leela', 'neural network'], stockfish: ['Stockfish', 'alpha-beta search'], student: ['UCRN Student', 'learning engine'], bot: ['Variant bot', 'every mode'], human: ['Online', 'a person'] };

/** Draws one frame of an intro at time `t` (seconds). Exported for tests and previews. */
export function renderIntroFrame(canvas: HTMLCanvasElement, kind: IntroKind, t: number, opponent = 'opponent') {
  const c = canvas.getContext('2d')!;
  const scene = sceneFor(kind, opponent);
  for (let s = 0; s <= t; s += 1 / 30) scene.draw(c, s, canvas.width, canvas.height); // replays so animated state (pulses) is consistent
}

export function Intro({ kind, opponent = 'opponent', onDone }: { kind: IntroKind; opponent?: string; onDone: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const done = useRef(false);
  const finish = () => { if (!done.current) { done.current = true; onDone(); } };
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    const keys = (e: KeyboardEvent) => { if (['Escape', 'Enter', ' '].includes(e.key)) { e.preventDefault(); finish(); } };
    addEventListener('keydown', keys);
    if (still) { const id = setTimeout(finish, 1600); return () => { clearTimeout(id); removeEventListener('keydown', keys); }; }
    const canvas = ref.current!;
    const scene = sceneFor(kind, opponent);
    const dpr = Math.min(2, devicePixelRatio || 1);
    const size = () => { canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr); };
    size(); addEventListener('resize', size);
    const start = performance.now();
    let raf = 0;
    const frame = () => {
      const t = (performance.now() - start) / 1000;
      const c = canvas.getContext('2d')!;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = canvas.width / dpr, h = canvas.height / dpr;
      scene.draw(c, t, w, h);
      vignette(c, w, h); grain(c, w, h, t); letterbox(c, t, w, h);
      // Fade in from black, and out at the end.
      const black = 1 - span(t, 0, 0.6) + span(t, INTRO_SECONDS, INTRO_SECONDS + FADE);
      if (black > 0) { c.fillStyle = `rgba(0,0,0,${clamp(black)})`; c.fillRect(0, 0, w, h); }
      if (t >= INTRO_SECONDS + FADE) return finish();
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); removeEventListener('resize', size); removeEventListener('keydown', keys); };
  }, [kind]);
  const [name, sub] = NAMES[kind];
  return (
    <div className="intro" role="dialog" aria-modal="true" aria-label={`Intro: ${kind === 'human' ? `online game against ${opponent}` : name}`} onClick={finish}>
      {still ? <div className="intro-still"><h2>{kind === 'human' ? `You vs ${opponent}` : name}</h2><p>{sub}</p></div> : <canvas ref={ref} />}
      <button className="intro-skip" onClick={e => { e.stopPropagation(); finish(); }} autoFocus>Skip intro</button>
    </div>
  );
}
