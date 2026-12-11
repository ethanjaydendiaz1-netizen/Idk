// Page side of the game: settings, input, drawing. The match itself runs in
// worker.js (or here, if the browser cannot start a module worker).
import { RULESETS } from '../src/sim/rulesets.js';

const $ = (id) => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
const TEAM = ['#7fa2ff', '#ff9a6b'];
const COLORS = ['#3d6df2', '#ff6a2b', '#d43c8f', '#e0a526', '#1fa3a3', '#a0663a', '#7a55d6', '#5f9e2f'];
const PU = {
  laser: ['L', 'Laser', 'instant beam that bounces; freezes you for a moment'],
  shotgun: ['S', 'Shotgun', '3 blasts of 20 short-range pellets'],
  double: ['D', 'Double barrel', '10 shots from two barrels'],
  homing: ['H', 'Homing missile', 'hunts the nearest tank after 2 s, maybe you'],
  shield: ['◯', 'Shield', 'deflects everything for 6 s'],
  gatling: ['G', 'Gatling', 'hold fire for a stream of 24 rounds'],
  frag: ['F', 'Frag bomb', 'fire to launch, fire again to burst it'],
  deathray: ['X', 'Death ray', 'charges, then cuts through inner walls'],
  rc: ['RC', 'RC missile', 'steer it with the turn keys; you stand still'],
  mine: ['M', 'Booby traps', '3 mines, invisible once armed'],
};
const S = { snap: null, maze: null, thoughts: false, running: false, paused: false, keys: new Set(), host: null, watch: false };

// ---- settings ---------------------------------------------------------------
$('rules').innerHTML = Object.entries(RULESETS).map(([k, r]) => `<option value="${k}">${esc(r.label)}</option>`).join('');
$('rules').value = load('rules', 'modern');
$('ais').value = load('ais', '1'); $('humans').value = load('humans', '1'); $('diff').value = load('diff', 'hard');
$('flex').checked = load('flex', '0') === '1'; $('thoughts').checked = load('thoughts', '0') === '1';
$('tanks').value = load('tanks', '4'); $('speed').value = load('speed', '1');
function setMode(watch) {
  S.watch = watch; save('mode', watch ? 'watch' : 'play');
  $('modePlay').setAttribute('aria-pressed', String(!watch)); $('modeWatch').setAttribute('aria-pressed', String(watch));
  $('aisField').hidden = watch; $('humansField').hidden = watch; $('tanksField').hidden = !watch; $('speedField').hidden = !watch;
  syncPlayers();
  document.body.classList.toggle('watch', watch);
  renderStyles();
  if (!S.running) {
    $('coverTitle').textContent = watch ? 'AI vs AI' : 'Ready when you are';
    $('coverText').textContent = watch ? 'Pick the rules and how many tanks, then watch them fight. P pauses; 1–8 follow a tank, 0 shows everyone.' : controlsText(+$('humans').value);
    $('go').textContent = watch ? 'Start watching' : 'Start match';
  }
}
// Fighting style per computer tank (remembered per seat).
const MODES = {
  balanced: ['Balanced', 'reads the fight and switches between attack, ambush, trap and retreat'],
  attack: ['All-out attack', 'non-stop pressure from just outside ramming range; fires on thin chances'],
  defense: ['Full defence', 'keeps away and in cover, never lets itself be cornered, fires only near-certain shots'],
  sniper: ['Sniper', 'long range, long bank shots, only high-quality shots'],
  trapper: ['Trapper', 'corners tanks in dead ends and covers the exit; lays mines'],
  ambusher: ['Ambusher', 'waits hidden, pre-aimed where you will appear'],
  collector: ['Collector', 'ranks power-ups by strength and safety, skips risky boxes, then attacks while armed'],
  trickster: ['Trickster', 'hunts multi-bounce trick shots and flashy close dodges'],
  hunter: ['Hunter', 'always goes after the tank with the most kills'],
  vulture: ['Vulture', 'lets others fight, then preys on tanks low on shells or busy'],
  ghost: ['Ghost', 'never stays in a line of fire; bank shots from cover'],
  flexer: ['Flexer', 'goes where the shells are thickest and weaves through all of them on purpose'],
};
// Local players: keyboard layouts for seats 1–4, gamepads for any seat.
const SEAT_KEYS = [
  { KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right', Space: 'fire', KeyQ: 'fire' },
  { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'fire', Slash: 'fire' },
  { KeyI: 'up', KeyK: 'down', KeyJ: 'left', KeyL: 'right', KeyU: 'fire', KeyO: 'fire' },
  { Numpad8: 'up', Numpad5: 'down', Numpad4: 'left', Numpad6: 'right', Numpad0: 'fire', NumpadEnter: 'fire' },
];
const SEAT_HELP = ['P1: WASD, fire Space or Q', 'P2: arrow keys, fire Enter or /', 'P3: IJKL, fire U or O', 'P4: numpad 8456, fire 0'];
function controlsText(h) {
  if (h <= 1) return 'Arrow keys or WASD to drive, Space or M to fire. P pauses.';
  const lines = SEAT_HELP.slice(0, Math.min(4, h));
  if (h > 4) lines.push(`P5–P${h}: gamepads 5–${h}`);
  return lines.join(' · ') + '. Any gamepad also drives the seat with its number. P pauses.';
}
function syncPlayers() {
  const h = +$('humans').value;
  for (const o of $('ais').options) o.disabled = +o.value > 8 - h || (h === 1 && +o.value === 0);
  if (+$('ais').value > 8 - h) $('ais').value = String(8 - h);
  if (h === 1 && +$('ais').value === 0) $('ais').value = '1';
  $('controlsNote').hidden = S.watch || h <= 1;
  $('controlsNote').textContent = controlsText(h);
  if (!S.running && !S.watch) $('coverText').textContent = controlsText(h);
}
let styles = [];
try { styles = JSON.parse(load('styles', '[]')) || []; } catch { styles = []; }
function renderStyles() {
  const watch = S.watch, h = watch ? 0 : +$('humans').value, n = watch ? +$('tanks').value : +$('ais').value + h;
  const rows = [];
  for (let i = h; i < n; i++) {
    const v = styles[i] || 'balanced', name = watch ? `Tank ${i + 1}` : n - h > 1 ? `AI ${i - h + 1}` : 'AI';
    rows.push(`<label><span><i style="background:${COLORS[i]}"></i>${name}</span><select data-i="${i}">${Object.entries(MODES).map(([k, [t, d]]) => `<option value="${k}" title="${esc(d)}"${v === k ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select><small>${esc((MODES[v] || MODES.balanced)[1])}</small></label>`);
  }
  $('styles').innerHTML = rows.join('');
  for (const sel of $('styles').querySelectorAll('select')) sel.addEventListener('change', () => { styles[+sel.dataset.i] = sel.value; save('styles', JSON.stringify(styles)); sel.nextElementSibling.textContent = MODES[sel.value][1]; });
}
for (const c of document.querySelectorAll('[data-mod]')) {
  c.checked = load('mod.' + c.dataset.mod, '0') === '1';
  c.addEventListener('change', () => save('mod.' + c.dataset.mod, c.checked ? '1' : '0'));
}
$('modePlay').addEventListener('click', () => setMode(false));
$('modeWatch').addEventListener('click', () => setMode(true));
$('tanks').addEventListener('change', () => { save('tanks', $('tanks').value); renderStyles(); });
$('ais').addEventListener('change', () => renderStyles());
$('humans').addEventListener('change', () => { save('humans', $('humans').value); syncPlayers(); renderStyles(); });
$('speed').addEventListener('change', () => { save('speed', $('speed').value); send({ type: 'speed', speed: +$('speed').value }); });
function syncRules() {
  const r = RULESETS[$('rules').value];
  $('rulesNote').textContent = r.note;
  if (typeof renderStyles === 'function' && $('styles')) renderStyles();
  const types = r.cfg.powerups === false ? [] : r.cfg.powerupTypes;
  $('legend').innerHTML = types.length ? types.map((t) => `<dt>${esc(PU[t][0])}</dt><dd><b>${esc(PU[t][1])}</b>: ${esc(PU[t][2])}</dd>`).join('') : '<dd style="grid-column:1/-1">No power-ups in this preset.</dd>';
}
syncRules();
$('rules').addEventListener('change', () => { save('rules', $('rules').value); syncRules(); });
for (const id of ['ais', 'diff']) $(id).addEventListener('change', () => save(id, $(id).value));
$('flex').addEventListener('change', () => save('flex', $('flex').checked ? '1' : '0'));
$('thoughts').addEventListener('change', () => { S.thoughts = $('thoughts').checked; save('thoughts', S.thoughts ? '1' : '0'); send({ type: 'thoughts', on: S.thoughts }); });
S.thoughts = $('thoughts').checked;
setMode(load('mode', 'play') === 'watch');

// ---- content creation: roulette, slow motion, custom rules, record mode ----
$('gmode').value = load('gmode', 'classic');
$('gmode').addEventListener('change', () => save('gmode', $('gmode').value));
$('map').value = load('map', 'classic');
$('map').addEventListener('change', () => save('map', $('map').value));
// spectating: whose view to show (matters in fog of war)
S.view = -1;
function setView(v) {
  S.view = v; $('view').value = String(v);
  send({ type: 'view', i: v });
}
$('view').addEventListener('change', () => setView(+$('view').value));
for (const id of ['untouchable', 'lowend']) { $(id).checked = load(id, '0') === '1'; $(id).addEventListener('change', () => { save(id, $(id).checked ? '1' : '0'); if (id === 'lowend') fit(); }); }
$('roulette').checked = load('roulette', '0') === '1';
$('roulette').addEventListener('change', () => save('roulette', $('roulette').checked ? '1' : '0'));
$('slowmo').checked = load('slowmo', '0') === '1';
$('slowmo').addEventListener('change', () => { save('slowmo', $('slowmo').checked ? '1' : '0'); send({ type: 'slowmo', on: $('slowmo').checked }); });
// [key, label, min, max, step, arena default, format]
const CUSTOM = [
  ['bulletSpeed', 'Shell speed', 80, 340, 5, 175, (v) => v],
  ['maxBullets', 'Shells per tank', 1, 40, 1, 10, (v) => v],
  ['fireCooldown', 'Cooldown between shots', 0.01, 0.5, 0.01, 0.04, (v) => v.toFixed(2) + ' s'],
  ['bulletLife', 'Shell life', 2, 20, 0.5, 7, (v) => v + ' s'],
  ['tankSpeed', 'Tank speed', 40, 170, 5, 80, (v) => v],
  ['tankTurnRate', 'Turn speed', 1.5, 8, 0.1, 3.6, (v) => v.toFixed(1)],
];
let custom = {};
try { custom = JSON.parse(load('custom', '{}')) || {}; } catch { custom = {}; }
function renderCustom() {
  $('custom').innerHTML = CUSTOM.map(([k, label, mn, mx, st, def, fmt]) => {
    const v = custom[k] ?? def;
    return `<label>${esc(label)}<output id="o_${k}">${esc(fmt(v))}</output><input type="range" data-cfg="${k}" min="${mn}" max="${mx}" step="${st}" value="${v}"></label>`;
  }).join('');
  for (const r of $('custom').querySelectorAll('input')) r.addEventListener('input', () => {
    const k = r.dataset.cfg, c = CUSTOM.find((x) => x[0] === k), v = +r.value;
    if (v === c[5]) delete custom[k]; else custom[k] = v;
    $('o_' + k).textContent = c[6](v);
    save('custom', JSON.stringify(custom));
  });
}
renderCustom();
$('customReset').addEventListener('click', () => { custom = {}; save('custom', '{}'); renderCustom(); });

let cursorTimer = 0;
function setRecord(on) {
  document.body.classList.toggle('rec', on);
  S.rec = on;
  if (on) {
    if (!S.running) start();
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => {});
  } else if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  requestAnimationFrame(fit);
}
$('record').addEventListener('click', () => setRecord(true));
$('recExit').addEventListener('click', () => setRecord(false));
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && S.rec) setRecord(false); });
$('fig').addEventListener('pointermove', () => {
  document.body.classList.remove('hidecursor'); clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => S.rec && document.body.classList.add('hidecursor'), 1500);
});

function load(k, d) { try { return localStorage.getItem('ricochet.' + k) ?? d; } catch { return d; } }
function save(k, v) { try { localStorage.setItem('ricochet.' + k, v); } catch { /* storage unavailable */ } }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---- match host: worker, or the page itself ---------------------------------
function makeHost() {
  try {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => onSnap(e.data);
    w.onerror = () => { w.terminate(); S.host = inlineHost(); start(); };
    return { send: (m) => w.postMessage(m) };
  } catch { return inlineHost(); }
}
function inlineHost() {
  let match = null, inputs = [], fires = new Set(), paused = false, thoughts = S.thoughts, last = performance.now(), acc = 0, speed = 1;
  const ready = import('./engine.js');
  const frame = (now) => {
    acc += Math.min(now - last, 100); last = now;
    if (match && !paused) {
      let n = 0;
      while (acc >= 1000 / 60 / speed && n < 3 * speed) {
        match.step(seatInputs(match, inputs, fires));
        fires.clear(); acc -= 1000 / 60 / speed; n++;
      }
      if (n) onSnap(match.snapshot(thoughts));
    } else acc = 0;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return {
    send: async (m) => {
      if (m.type === 'start') { const { Match } = await ready; match = new Match(m.opts); paused = false; onSnap(match.snapshot(thoughts)); }
      else if (m.type === 'input') inputs = m.inputs;
      else if (m.type === 'fire') fires.add(m.seat || 0);
      else if (m.type === 'view') { if (match) match.view = m.i; }
      else if (m.type === 'pause') paused = m.paused;
      else if (m.type === 'thoughts') thoughts = m.on;
      else if (m.type === 'speed') speed = m.speed;
    },
  };
}
function send(m) { if (S.host) S.host.send(m); }
// controls for every local seat (gatling fires while the key is held)
function seatInputs(match, inputs, fires) {
  const out = [];
  for (let i = 0; i < match.humans; i++) {
    const inp = inputs[i] || {}, t = match.world.tanks[i], g = t.weapon && t.weapon.type === 'gatling';
    out.push({ drive: inp.drive, turn: inp.turn, fire: fires.has(i) || (inp.hold && g) });
  }
  return out;
}

function start() {
  if (!S.host) S.host = makeHost();
  S.maze = null; S.snap = null;
  const opts = { rules: $('rules').value, ais: +$('ais').value, difficulty: $('diff').value, flex: $('flex').checked, seed: (Math.random() * 1e9) | 0, watch: S.watch, tanks: +$('tanks').value, styles: styles.slice(), mods: [...document.querySelectorAll('[data-mod]:checked')].map((c) => c.dataset.mod), roulette: $('roulette').checked, custom, mode: $('gmode').value, map: $('map').value, humans: S.watch ? 0 : +$('humans').value, untouchable: $('untouchable').checked, lowEnd: $('lowend').checked, noPool: /[?&]nopool\b/.test(location.search) };
  send({ type: 'thoughts', on: S.thoughts });
  send({ type: 'slowmo', on: $('slowmo').checked });
  S.fx = [];
  send({ type: 'speed', speed: S.watch ? +$('speed').value : 1 });
  send({ type: 'start', opts });
  const n = S.watch ? opts.tanks : opts.humans + opts.ais;
  $('view').innerHTML = '<option value="-1">Everyone (no fog)</option>' + Array.from({ length: n }, (_, i) => `<option value="${i}">${S.watch ? 'Tank ' + (i + 1) : i < opts.humans ? (opts.humans === 1 ? 'You' : 'P' + (i + 1)) : 'AI ' + (i - opts.humans + 1)}</option>`).join('');
  $('viewField').hidden = !(S.watch || opts.humans > 1);
  setView(-1);
  S.humans = S.watch ? 0 : opts.humans;
  S.seatKeys = Array.from({ length: Math.max(1, S.humans) }, () => new Set());
  S.running = true; setPause(false);
  $('cover').hidden = true;
  cv.focus?.();
}
function setPause(p) {
  S.paused = p; send({ type: 'pause', paused: p });
  $('pause').setAttribute('aria-pressed', String(p)); $('pause').textContent = p ? 'Resume' : 'Pause';
  if (S.running) {
    $('cover').hidden = !p;
    if (p) { $('coverTitle').textContent = 'Paused'; $('coverText').textContent = 'P or the button below to carry on.'; $('go').textContent = 'Resume'; }
  }
}
$('start').addEventListener('click', start);
$('go').addEventListener('click', () => (S.running ? setPause(false) : start()));
$('pause').addEventListener('click', () => S.running && setPause(!S.paused));
document.addEventListener('visibilitychange', () => { if (document.hidden && S.running && !S.paused) setPause(true); });

// ---- input -------------------------------------------------------------------
// One human: arrows or WASD, Space or M. Several: a layout per seat (P1 WASD,
// P2 arrows, P3 IJKL, P4 numpad) and gamepads for any seat.
const SOLO = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'fire', KeyM: 'fire' };
S.seatKeys = [new Set()]; S.pads = [];
function keyOf(code) {
  if ((S.humans || 1) <= 1) return SOLO[code] ? [0, SOLO[code]] : null;
  for (let i = 0; i < Math.min(4, S.humans); i++) if (SEAT_KEYS[i][code]) return [i, SEAT_KEYS[i][code]];
  return null;
}
function pushInput() {
  const inputs = S.seatKeys.map((k, i) => {
    const p = S.pads[i] || {};
    const drive = Math.max(-1, Math.min(1, (k.has('up') ? 1 : 0) - (k.has('down') ? 1 : 0) + (p.drive || 0)));
    const turn = Math.max(-1, Math.min(1, (k.has('right') ? 1 : 0) - (k.has('left') ? 1 : 0) + (p.turn || 0)));
    return { drive, turn, hold: k.has('fire') || !!p.fire };
  });
  send({ type: 'input', inputs });
}
function press(seat, k) {
  const keys = S.seatKeys[seat];
  if (!keys) return;
  if (k === 'fire' && !keys.has('fire')) send({ type: 'fire', seat });
  keys.add(k); pushInput();
}
function release(seat, k) { const keys = S.seatKeys[seat]; if (keys) { keys.delete(k); pushInput(); } }
const anyKeys = () => S.seatKeys.some((k) => k.size);
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  if (e.code === 'Escape' && S.rec) { setRecord(false); return; }
  if (e.code === 'KeyR' && !anyKeys() && (S.watch || !S.running)) { setRecord(!S.rec); return; }
  if (e.code === 'KeyH' && (S.watch || !S.running || S.paused)) { if (S.replay) endReplay(); else playClip(S.clips[0]); return; }
  if (e.code === 'KeyP' || e.code === 'Escape') { if (S.running) setPause(!S.paused); return; }
  // spectating: 0 = everyone, 1–8 = follow that tank's view
  if (S.running && (S.watch || S.humans > 1) && /^Digit[0-8]$/.test(e.code)) { const v = +e.code.slice(5) - 1; if (v < (S.snap ? S.snap.n : 8)) setView(v); return; }
  const m = keyOf(e.code);
  if (!m || !S.running) return;
  e.preventDefault();
  if (!e.repeat) press(m[0], m[1]);
});
document.addEventListener('keyup', (e) => { const m = keyOf(e.code); if (m) release(m[0], m[1]); });
window.addEventListener('blur', () => { for (const k of S.seatKeys) k.clear(); pushInput(); });
for (const b of document.querySelectorAll('#pad [data-k]')) {
  const k = b.dataset.k;
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); press(0, k); });
  for (const ev of ['pointerup', 'pointercancel']) b.addEventListener(ev, () => release(0, k));
}
// gamepads: pad j drives seat j (stick or d-pad; A, RB or RT fires)
function pollPads() {
  if (!S.running || S.watch || !navigator.getGamepads) return;
  let changed = false;
  const gp = navigator.getGamepads();
  for (let j = 0; j < Math.min(gp.length, S.humans); j++) {
    const g = gp[j], old = S.pads[j] || {};
    if (!g || !g.connected) { if (S.pads[j]) { S.pads[j] = null; changed = true; } continue; }
    const b = (i) => g.buttons[i] && g.buttons[i].pressed, ax = (i) => (Math.abs(g.axes[i] || 0) > 0.4 ? Math.sign(g.axes[i]) : 0);
    const now = { drive: b(12) ? 1 : b(13) ? -1 : -ax(1), turn: b(15) ? 1 : b(14) ? -1 : ax(0), fire: b(0) || b(5) || b(7) };
    if (now.fire && !old.fire) send({ type: 'fire', seat: j });
    if (now.drive !== old.drive || now.turn !== old.turn || now.fire !== old.fire) changed = true;
    S.pads[j] = now;
  }
  if (changed) pushInput();
}

// ---- drawing -----------------------------------------------------------------
function onSnap(s) {
  window.__sim = { time: s.time, round: s.round, q: s.q, par: s.par, tanks: s.tanks.map((t) => [t[0], t[1], t[2], t[3]]), banner: s.banner, err: s.err };
  if (s.maze) { S.maze = s.maze; S.prev = null; }
  const now = performance.now();
  if (S.snap && !s.maze) { S.prev = S.snap; S.gap = S.gap ? 0.8 * S.gap + 0.2 * Math.min(now - S.tSnap, 100) : now - S.tSnap; }
  S.snap = s; S.tSnap = now;
  // last ~7 s of frames, for highlight replays
  S.buf = S.buf || [];
  S.buf.push({ s, t: now, maze: S.maze });
  while (S.buf.length && now - S.buf[0].t > 7000) S.buf.shift();
  renderSide(s);
  if (s.view !== undefined && s.view !== S.view && !S.replay) { S.view = s.view; $('view').value = String(s.view); }
  for (const f of s.fx || []) onFx(f, s);
  renderOverlay(s);
}

// Big call-outs (streaks, overtime, chaos roulette) and kill flashes.
function callout(text, sub, color) {
  const el = $('callout');
  el.classList.remove('show'); void el.offsetWidth;
  el.innerHTML = esc(text) + (sub ? `<small>${esc(sub)}</small>` : '');
  el.style.color = color || '#fff';
  el.classList.add('show');
}
function onFx(f, s) {
  S.fx = S.fx || [];
  if (f.type === 'kill') S.fx.push({ ...f, t0: performance.now() });
  else if (f.type === 'call') callout(f.text, f.who >= 0 ? s.names[f.who] : '', f.who >= 0 ? COLORS[f.who] : '#ffd36b');
  else if (f.type === 'chaos') callout('CHAOS ROULETTE', f.text, '#ff6a2b');
  else if (f.type === 'call' && f.sub) callout(f.text, f.sub, '#ffd36b');
  else if (f.type === 'art') S.fx.push({ ...f, t0: performance.now() });
  else if (f.type === 'hl') {
    // keep 4.5 s before the moment and 1.5 s after it
    const at = performance.now();
    setTimeout(() => saveClip(f, at), 1500);
  }
}

// ---- highlight replays ------------------------------------------------------
S.clips = [];
function saveClip(f, at) {
  const frames = (S.buf || []).filter((b) => b.t >= at - 4500 && b.maze === (S.buf[S.buf.length - 1] || {}).maze);
  if (frames.length < 20) return;
  S.clips.unshift({ id: Date.now(), label: f.label, name: f.name, who: f.who, frames, maze: frames[0].maze });
  if (S.clips.length > 12) S.clips.pop();
  renderClips();
}
function renderClips() {
  $('hlEmpty').hidden = S.clips.length > 0;
  const rec = typeof MediaRecorder !== 'undefined' && cv.captureStream;
  $('hlList').innerHTML = S.clips.map((c) => `<li><i style="background:${COLORS[c.who] || '#fff'}"></i><span>${esc(c.name)}: ${esc(c.label)}</span><button type="button" data-play="${c.id}">Replay</button>${rec ? `<button type="button" data-save="${c.id}">Save video</button>` : ''}</li>`).join('');
  for (const b of $('hlList').querySelectorAll('[data-play]')) b.addEventListener('click', () => playClip(S.clips.find((c) => c.id === +b.dataset.play)));
  for (const b of $('hlList').querySelectorAll('[data-save]')) b.addEventListener('click', () => playClip(S.clips.find((c) => c.id === +b.dataset.save), true));
}
function playClip(clip, record = false) {
  if (!clip || S.replay) return;
  const wasPaused = S.paused;
  if (S.running && !S.paused) send({ type: 'pause', paused: true });
  S.replay = { clip, frames: clip.frames, t0: performance.now(), speed: 0.6, i: 1, wasPaused, fx: 0 };
  $('replayTag').textContent = `Replay · ${clip.name}: ${clip.label}`; $('replayTag').hidden = false;
  if (record) {
    try {
      const chunks = [], rec = new MediaRecorder(cv.captureStream(60), { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm' });
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
        a.download = `highlight-${clip.label.replace(/[^a-z0-9]+/gi, '-')}.webm`;
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      };
      rec.start(); S.replay.rec = rec;
    } catch { /* recording unsupported: just replay */ }
  }
}
function endReplay() {
  const r = S.replay; S.replay = null;
  $('replayTag').hidden = true;
  if (r.rec) r.rec.stop();
  if (S.running && !r.wasPaused && !S.paused) send({ type: 'pause', paused: false });
}
let lastOverlay = '';
function renderOverlay(s) {
  const key = s.scores.join() + (s.lives ? s.lives.join() : '') + (s.map || '') + (s.hill ? s.hill.times.map(Math.floor).join() : '') + s.tanks.map((t) => t[3]).join() + (s.chaos || []).join() + (s.banner || '') + s.feed.length + (s.feed.length ? s.feed[s.feed.length - 1].t : 0);
  if (key === lastOverlay) return;
  lastOverlay = key;
  $('recScore').innerHTML = s.scores.map((v, i) => `<li class="${s.tanks[i][3] ? '' : 'dead'}"><i style="background:${COLORS[i]}${s.teams ? ';outline:2px solid ' + TEAM[s.teams[i]] : ''}"></i>${esc(s.names[i])}${s.hill ? `<small>${Math.floor(s.hill.times[i])}/${s.hill.goal}s</small>` : ''}${s.lives ? `<small>${'♥'.repeat(Math.max(0, s.lives[i]))}</small>` : ''}<b>${v}</b></li>`).join('');
  const now = Date.now();
  $('recFeed').innerHTML = s.feed.filter((f) => now - f.t < 6000).slice(-5).reverse().map((f) => `<p style="color:${f.who >= 0 ? COLORS[f.who] : '#eef0f3'}">${esc(f.text)}</p>`).join('');
  // chaos modes: a line under the arena; in record mode one small corner
  // pill, shown in full for 5 s when it changes
  const chaos = (s.chaos || []).join(' + ');
  $('chaosLine').hidden = !chaos;
  $('chaosLine').innerHTML = chaos ? `<b>Chaos</b>${esc(chaos)}` : '';
  if (chaos !== S.lastChaos) {
    S.lastChaos = chaos;
    $('chaosTag').textContent = chaos ? 'Chaos: ' + chaos : '';
    $('chaosTag').classList.add('fresh');
    clearTimeout(S.chaosTimer); S.chaosTimer = setTimeout(() => $('chaosTag').classList.remove('fresh'), 5000);
  }
  $('mapTag').textContent = s.map || '';
  const rs = $('roundStats');
  if (s.banner && s.stats) {
    const rows = s.stats.map((st, i) => ({ i, ...st })).sort((a, b) => b.kills - a.kills || b.alive - a.alive);
    rs.innerHTML = `<h3>${esc(s.banner)}</h3><table><tr><th>Tank</th><th>Kills</th><th>Shots</th><th>Close dodges</th><th>Alive</th></tr>${rows.map((r) => `<tr><td><i style="background:${COLORS[r.i]}"></i>${esc(s.names[r.i])}</td><td>${r.kills}</td><td>${r.shots}</td><td>${r.near}</td><td>${r.alive} s</td></tr>`).join('')}</table>`;
    rs.hidden = false;
  } else rs.hidden = true;
}
function renderSide(s) {
  $('score').innerHTML = s.scores.map((v, i) => `<li><i style="background:${COLORS[i]}${s.teams ? ';outline:2px solid ' + TEAM[s.teams[i]] : ''}"></i>${esc(s.names[i])}${s.lives ? ` <small>${'♥'.repeat(Math.max(0, s.lives[i]))}</small>` : ''}<b>${v}</b></li>`).join('');
  const now = Date.now();
  $('feed').innerHTML = s.feed.filter((f) => now - f.t < 9000).slice(-4).map((f) => `<p class="${f.who === 0 && s.humans === 1 ? 'you' : 'ai'}"${s.humans !== 1 && f.who >= 0 ? ` style="color:${COLORS[f.who]}"` : ''}>${esc(f.text)}</p>`).join('');
  const me = s.tanks[0], solo = s.humans === 1, chips = [`<span class="chip">Round <b>${s.round}</b></span>`];
  if (s.map) chips.push(`<span class="chip">Map <b>${esc(s.map)}</b></span>`);
  if (s.watch || s.humans > 1) chips.push(`<span class="chip">Alive <b>${s.tanks.filter((t) => t[3]).length} of ${s.n}</b></span>`);
  if (solo && me[5]) chips.push(`<span class="chip you">Your weapon <b>${esc(PU[me[5]] ? PU[me[5]][1] : me[5])}${me[8] ? ' ×' + me[8] : ''}</b></span>`);
  if (solo && me[7]) chips.push('<span class="chip you">Steering the RC missile</span>');
  for (let i = solo ? 1 : 0; i < s.n; i++) if (s.tanks[i][6]) chips.push('<span class="chip warn">Death ray charging</span>');
  if (s.hill) {
    const lead = s.hill.times.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0])[0];
    chips.push(`<span class="chip">Hill <b>${s.hill.owner >= 0 ? esc(s.names[s.hill.owner]) : s.hill.owner === -2 ? 'contested' : 'free'}</b></span>`);
    if (lead[0] >= 1) chips.push(`<span class="chip">Leader <b>${esc(s.names[lead[1]])} ${Math.floor(lead[0])}/${s.hill.goal} s</b></span>`);
  }
  if (s.mode === 'fog') chips.push(`<span class="chip">Fog of war${s.view >= 0 && !solo ? ': <b>' + esc(s.names[s.view]) + '\'s view</b>' : ''}</span>`);
  if (s.zone) chips.push('<span class="chip warn">Stay inside the circle</span>');
  if (s.teams) chips.push('<span class="chip"><b style="color:#7fa2ff">Blue</b> vs <b style="color:#ff9a6b">Orange</b></span>');
  if (s.banner) chips.push(`<span class="chip warn">${esc(s.banner)}</span>`);
  $('hud').innerHTML = chips.join('');
}

function draw() {
  requestAnimationFrame(draw);
  pollPads();
  let s = S.snap, m = S.maze, rpv = null, rf = 1;
  if (S.replay) {
    const r = S.replay, fr = r.frames, el = fr[0].t + (performance.now() - r.t0) * r.speed;
    while (r.i < fr.length - 1 && fr[r.i].t <= el) {
      for (const f of fr[r.i].s.fx || []) if (f.type === 'kill' || f.type === 'art') { S.fx = S.fx || []; S.fx.push({ ...f, t0: performance.now() }); }
      r.i++;
    }
    if (r.i >= fr.length - 1 && fr[fr.length - 1].t <= el) { endReplay(); return; }
    s = fr[r.i].s; rpv = fr[r.i - 1].s; m = r.clip.maze;
    rf = Math.max(0, Math.min(1, (el - fr[r.i - 1].t) / Math.max(1, fr[r.i].t - fr[r.i - 1].t)));
  }
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  if (!s || !m) return;
  const d = dpr(), pad = 10 * d, low = $('lowend').checked;
  const sc = Math.min((W - 2 * pad) / m.w, (H - 2 * pad) / m.h);
  const ox = (W - m.w * sc) / 2, oy = (H - m.h * sc) / 2;
  const X = (x) => ox + x * sc, Y = (y) => oy + y * sc;
  ctx.fillStyle = '#e8e5de'; ctx.fillRect(X(0), Y(0), m.w * sc, m.h * sc);
  ctx.fillStyle = '#2a2d34';
  for (const [x0, y0, x1, y1] of m.walls) ctx.fillRect(X(x0), Y(y0), (x1 - x0) * sc, (y1 - y0) * sc);
  const line = (pts, color, w, dash) => {
    if (!pts || pts.length < 2) return;
    ctx.beginPath(); ctx.moveTo(X(pts[0][0]), Y(pts[0][1]));
    for (const p of pts.slice(1)) ctx.lineTo(X(p[0]), Y(p[1]));
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.setLineDash(dash || []); ctx.stroke(); ctx.setLineDash([]);
  };
  // AI thoughts: predicted shell paths, planned route, best shot
  if (s.dbg) s.dbg.forEach((g, i) => {
    if (!g) return;
    for (const t of g.thr || []) line(t, 'rgba(229,48,74,.4)', 1.4 * sc / 2, [4 * sc / 2, 3 * sc / 2]);
    line(g.plan, COLORS[i], 2.2 * sc / 2, [2 * sc, 2 * sc]);
  });
  for (const [x, y, trig] of s.mines) {
    ctx.fillStyle = trig && (Date.now() / 120 | 0) % 2 ? '#e5304a' : '#3a3d44';
    ctx.beginPath(); ctx.arc(X(x), Y(y), 5 * sc, 0, 7); ctx.fill();
    ctx.strokeStyle = '#e5304a'; ctx.lineWidth = 1.5 * sc / 2; ctx.beginPath(); ctx.arc(X(x), Y(y), 7.5 * sc, 0, 7); ctx.stroke();
  }
  for (const [x, y, type] of s.u) {
    const h = 9 * sc;
    ctx.fillStyle = '#9b59ff'; ctx.beginPath(); ctx.roundRect(X(x) - h, Y(y) - h, 2 * h, 2 * h, 3 * sc); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `700 ${(PU[type][0].length > 1 ? 9 : 11) * sc}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(PU[type][0], X(x), Y(y) + sc * 0.5);
  }
  for (const b of s.beams) line(b.pts, b.kind === 'deathray' ? 'rgba(229,48,74,.85)' : '#ff3d7f', (b.kind === 'deathray' ? 7 : 3) * sc / 2);
  const R = m.R;
  // Smooth motion: draw tanks between the last two updates.
  const pv = S.replay ? rpv : S.prev, f = S.replay ? rf : pv && S.gap ? Math.min(1, (performance.now() - S.tSnap) / S.gap) : 1;
  // king of the hill zone, tinted by whoever holds it
  if (s.hill) {
    const h = s.hill, col = h.owner >= 0 ? COLORS[h.owner] : h.owner === -2 ? '#e5304a' : '#ffd36b';
    ctx.fillStyle = col + '33'; ctx.strokeStyle = col; ctx.lineWidth = 2.5 * sc / 2; ctx.setLineDash([6 * sc / 2, 4 * sc / 2]);
    ctx.beginPath(); ctx.arc(X(h.x), Y(h.y), h.r * sc, 0, 7); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.font = `700 ${11 * sc}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(h.owner === -2 ? 'CONTESTED' : 'HILL', X(h.x), Y(h.y));
  }
  s.tanks.forEach((tk, i) => {
    if (tk[9]) return; // hidden by the fog of war
    let [x, y, a, alive, shield, weapon, charge] = tk;
    const q = pv && pv.tanks[i];
    if (q && q[3] && alive && f < 1 && Math.hypot(q[0] - x, q[1] - y) < 20) {
      x = q[0] + (x - q[0]) * f; y = q[1] + (y - q[1]) * f;
      let d = a - q[2]; d = Math.atan2(Math.sin(d), Math.cos(d)); a = q[2] + d * f;
    }
    const c = COLORS[i];
    if (!alive) {
      ctx.strokeStyle = c; ctx.lineWidth = 2 * sc / 2; ctx.beginPath();
      ctx.moveTo(X(x - 9), Y(y - 9)); ctx.lineTo(X(x + 9), Y(y + 9)); ctx.moveTo(X(x + 9), Y(y - 9)); ctx.lineTo(X(x - 9), Y(y + 9)); ctx.stroke();
      return;
    }
    if (charge) { // death ray aim line while charging
      ctx.strokeStyle = 'rgba(229,48,74,.5)'; ctx.lineWidth = 1.5 * sc / 2; ctx.setLineDash([6 * sc / 2, 4 * sc / 2]);
      ctx.beginPath(); ctx.moveTo(X(x), Y(y)); ctx.lineTo(X(x + Math.cos(a) * 2000), Y(y + Math.sin(a) * 2000)); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.save(); ctx.translate(X(x), Y(y)); ctx.rotate(a);
    ctx.fillStyle = 'rgba(0,0,0,.16)'; ctx.beginPath(); ctx.roundRect(-R * sc + 1.5 * sc, -R * 0.82 * sc + 1.5 * sc, 2 * R * sc, 1.64 * R * sc, 3 * sc); ctx.fill();
    ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect(-R * sc, -R * 0.82 * sc, 2 * R * sc, 1.64 * R * sc, 3 * sc); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fillRect(-R * sc, -R * 0.82 * sc, 2 * R * sc, 2.5 * sc);
    ctx.fillStyle = '#23262c'; ctx.fillRect(0, -2.2 * sc, (R + 4) * sc, 4.4 * sc);
    ctx.beginPath(); ctx.arc(0, 0, R * 0.45 * sc, 0, 7); ctx.fill();
    ctx.restore();
    if (s.teams) { ctx.strokeStyle = TEAM[s.teams[i]]; ctx.lineWidth = 2 * sc / 2; ctx.setLineDash([3 * sc, 2 * sc]); ctx.beginPath(); ctx.arc(X(x), Y(y), (R + 3) * sc, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
    if (shield) { ctx.strokeStyle = '#6fe3ff'; ctx.lineWidth = 2.5 * sc / 2; ctx.beginPath(); ctx.arc(X(x), Y(y), (R + 5) * sc, 0, 7); ctx.stroke(); }
    if (s.humans !== 1) { ctx.fillStyle = c; ctx.font = `700 ${9 * sc}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(i < s.humans ? 'P' + (i + 1) : String(i + 1), X(x - R - 4), Y(y - R + 2)); }
    if (weapon && PU[weapon]) { ctx.fillStyle = '#9b59ff'; ctx.font = `700 ${10 * sc}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(PU[weapon][0], X(x), Y(y - R - 6)); }
    const g = s.dbg && s.dbg[i];
    if (g && g.aim) {
      ctx.strokeStyle = 'rgba(255,211,107,.95)'; ctx.lineWidth = 2 * sc / 2; ctx.setLineDash([3 * sc, 2 * sc]);
      ctx.beginPath(); ctx.moveTo(X(x), Y(y)); ctx.lineTo(X(x + Math.cos(g.aim[0]) * 70), Y(y + Math.sin(g.aim[0]) * 70)); ctx.stroke(); ctx.setLineDash([]);
    }
    if (g && g.m) { ctx.fillStyle = 'rgba(22,24,29,.75)'; ctx.font = `600 ${9 * sc}px Barlow, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(g.m, X(x), Y(y + R + 4)); }
  });
  // projectiles: 0 shell, 1 pellet, 2 homing, 3 gatling, 4 frag, 5 shard, 6 rc
  for (const [x, y, k] of s.p) {
    const r = [2.8, 1.8, 4.5, 2.3, 4.5, 1.6, 4.5][k] || 2.8;
    ctx.fillStyle = k === 2 ? '#c22d7a' : k === 6 ? '#1f8a8a' : k === 4 ? '#14161a' : '#2c2f36';
    ctx.beginPath(); ctx.arc(X(x), Y(y), Math.max(1.4, r * sc), 0, 7); ctx.fill();
    if (k === 4) { ctx.strokeStyle = '#e5304a'; ctx.lineWidth = 1.5 * sc / 2; ctx.beginPath(); ctx.arc(X(x), Y(y), 6.5 * sc, 0, 7); ctx.stroke(); }
  }
  // shrinking zone: everything outside the circle is dimmed red
  if (s.zone) {
    const zr = Math.max(1, s.zone.r * sc);
    ctx.save(); ctx.beginPath(); ctx.rect(X(0), Y(0), m.w * sc, m.h * sc);
    ctx.moveTo(X(s.zone.x) + zr, Y(s.zone.y)); ctx.arc(X(s.zone.x), Y(s.zone.y), zr, 0, 2 * Math.PI, true);
    ctx.fillStyle = 'rgba(160,30,50,.28)'; ctx.fill('evenodd');
    ctx.beginPath(); ctx.arc(X(s.zone.x), Y(s.zone.y), Math.max(1, s.zone.r * sc), 0, 7);
    ctx.strokeStyle = '#e5304a'; ctx.lineWidth = 2.5 * sc / 2; ctx.stroke(); ctx.restore();
  }
  // fog of war (playing): darkness beyond what your tank can see
  if (s.fog) {
    const g = ctx.createRadialGradient(X(s.fog.x), Y(s.fog.y), s.fog.r * sc * 0.6, X(s.fog.x), Y(s.fog.y), s.fog.shells * sc);
    g.addColorStop(0, 'rgba(16,18,22,0)'); g.addColorStop(1, 'rgba(16,18,22,.82)');
    ctx.fillStyle = g; ctx.fillRect(X(0), Y(0), m.w * sc, m.h * sc);
  }
  // kill flashes: an expanding ring and sparks in the killer's colour
  if (S.fx && S.fx.length && !low) {
    const now = performance.now();
    S.fx = S.fx.filter((f) => now - f.t0 < 700);
    for (const f of S.fx) {
      if (f.type === 'art') { // artillery muzzle flash on the wall
        const u = (now - f.t0) / 700;
        ctx.globalAlpha = 1 - u; ctx.fillStyle = '#ffd36b';
        ctx.beginPath(); ctx.arc(X(f.x), Y(f.y), (10 - 6 * u) * sc, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
        continue;
      }
      const u = (now - f.t0) / 700, col = f.killer >= 0 ? COLORS[f.killer] : '#e5304a';
      ctx.globalAlpha = 1 - u;
      ctx.strokeStyle = col; ctx.lineWidth = 3 * sc * (1 - u) + 1;
      ctx.beginPath(); ctx.arc(X(f.x), Y(f.y), (8 + 40 * u) * sc, 0, 7); ctx.stroke();
      ctx.fillStyle = col;
      for (let j = 0; j < 10; j++) {
        const a = j * 0.628 + f.victim, r = (6 + 34 * u) * sc;
        ctx.beginPath(); ctx.arc(X(f.x) + Math.cos(a) * r, Y(f.y) + Math.sin(a) * r, 2.2 * sc * (1 - u) + 0.5, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }
}
function dpr() { return $('lowend') && $('lowend').checked ? 1 : window.devicePixelRatio || 1; }
function fit() {
  const r = cv.getBoundingClientRect(), d = dpr();
  cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d);
}
const ro = new ResizeObserver(fit); ro.observe($('fig'));
fit(); requestAnimationFrame(draw);
