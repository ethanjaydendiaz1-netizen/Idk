import { RULESETS } from '../src/sim/rulesets.js';
import { Online, onlinePossible } from './online.js';

// Older browsers (Safari before 16, e.g. on macOS Monterey) have no canvas roundRect: draw it by hand.
for (const C of [window.CanvasRenderingContext2D, window.Path2D]) {
  if (C && !C.prototype.roundRect) C.prototype.roundRect = function (x, y, w, h, r) {
    r = Math.max(0, Math.min(Array.isArray(r) ? r[0] || 0 : +r || 0, Math.abs(w) / 2, Math.abs(h) / 2));
    this.moveTo(x + r, y); this.arcTo(x + w, y, x + w, y + h, r); this.arcTo(x + w, y + h, x, y + h, r);
    this.arcTo(x, y + h, x, y, r); this.arcTo(x, y, x + w, y, r); this.closePath();
  };
}
const $ = (id) => document.getElementById(id);
// Write HTML only when it changed: rewriting the same markup 60 times a second forces layout and paint.
const htmlCache = new Map();
function setHTML(id, html) { if (htmlCache.get(id) === html) return; htmlCache.set(id, html); $(id).innerHTML = html; }
const cv = $('cv'), ctx = cv.getContext('2d');
const TEAM = ['#7fa2ff', '#ff9a6b'];
const COLORS = ['#3d6df2', '#ff6a2b', '#d43c8f', '#e0a526', '#1fa3a3', '#a0663a', '#7a55d6', '#5f9e2f'];
const PU = {
  laser: ['L', 'Laser', 'locks aim for 0.3 s (watch for the pink sight line), then a bouncing beam'],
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

$('rules').innerHTML = Object.entries(RULESETS).map(([k, r]) => `<option value="${k}">${esc(r.label)}</option>`).join('');
$('rules').value = load('rules', 'modern');
$('ais').value = load('ais', '1'); $('humans').value = load('humans', '1'); $('diff').value = load('diff', 'hard');
$('flex').checked = load('flex', '0') === '1'; $('thoughts').checked = load('thoughts', '0') === '1';
$('tanks').value = load('tanks', '4'); $('speed').value = load('speed', '1');
const TABS = ['solo', 'local', 'online', 'watch'];
function humansNow() { return S.tab === 'watch' ? 0 : S.tab === 'local' ? Math.max(2, +$('humans').value) : 1; }
function setTab(tab) {
  if (!TABS.includes(tab)) tab = 'solo';
  if (S.online && S.online.role && tab !== 'online') return;
  const prev = S.tab;
  S.tab = tab; S.watch = tab === 'watch'; save('tab', tab);
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  const watch = S.watch, online = tab === 'online';
  $('aisField').hidden = watch || online; $('humansField').hidden = tab !== 'local'; $('tanksField').hidden = !watch; $('speedField').hidden = !watch;
  $('onlineCard').hidden = !online; $('matchBtns').hidden = online; $('record').hidden = online;
  $('matchTitle').textContent = online ? 'Match settings (used when you host)' : watch ? 'AI vs AI' : tab === 'local' ? 'Local match' : 'Match';
  document.body.classList.toggle('watch', watch);
  document.body.classList.toggle('onlinetab', online);
  syncPlayers();
  renderStyles();
  if (typeof syncDiff === 'function' && $('diffNote')) try { syncDiff(); } catch {}
  if (online) initOnline();
  if (prev && prev !== tab && S.running && !(S.online && S.online.role)) { S.running = false; send({ type: 'pause', paused: true }); }
  if (!S.running) {
    $('cover').hidden = false;
    $('coverTitle').textContent = watch ? 'AI vs AI' : online ? 'Online' : 'Ready when you are';
    $('coverText').textContent = watch ? 'Pick the rules and how many tanks, then watch them fight. P pauses; 1–8 follow a tank, 0 shows everyone.' : online ? 'Find a match in the panel on the right. Arrow keys or WASD to drive, Space or M to fire.' : controlsText(humansNow());
    $('go').textContent = watch ? 'Start watching' : 'Start match';
    $('go').hidden = online;
  }
}
const MODES = {
  balanced: ['Balanced', 'adapts to you: ambushes chasers, pushes campers, and takes sharp shots'],
  attack: ['All-out attack', 'non-stop pressure from just outside ramming range; fires on thin chances'],
  defense: ['Full defence', 'impenetrable: plans deepest, never over-commits shells, waits out every storm'],
  sniper: ['Sniper', 'perfect aim and anticipation: re-aims every frame and leads where you are going'],
  trapper: ['Trapper', 'corners tanks in dead ends and covers the exit; lays mines'],
  ambusher: ['Ambusher', 'perfect positioning: picks a hidden spot that sees your route, pre-aimed'],
  collector: ['Collector', 'ranks power-ups by strength and safety, skips risky boxes, then attacks while armed'],
  trickster: ['Trickster', 'hunts multi-bounce trick shots and flashy close dodges'],
  hunter: ['Hunter', 'goes after the leader and remembers where you hid for 14 s'],
  vulture: ['Vulture', 'perfect timing: strikes when you are out of shells, turned away or busy'],
  ghost: ['Ghost', 'never stays in a line of fire; bank shots from cover'],
  flexer: ['Flexer', 'no limits: dives into every storm and weaves through it, only backs out when there is no way through'],
};
const DIFF_NOTES = {
  rookie: 'Plays every personality properly, but reacts slower and aims looser.',
  normal: 'Quicker reactions and steadier aim than Rookie.',
  hard: 'Near-instant reactions and accurate aim. A real fight.',
  insane: 'Instant reactions, perfect aim, full planning.',
  untouchable: 'Insane with the deepest look-ahead and sharpest aim; same personalities. Uses the most CPU.',
};
const DEVICE = {
  low: { pool: 0, dpr: 1, fx: false, note: 'Lighter AI planning, no extra helper threads, sharp-enough drawing. Best for 2-core machines.' },
  mid: { pool: 3, dpr: 1.5, fx: true, note: 'Full AI planning in every match size, helper threads.' },
  high: { pool: 6, dpr: 3, fx: true, note: 'Full AI planning in every match size, more helper threads.' },
};
const cores = navigator.hardwareConcurrency || 2;
function deviceNow() { const v = $('device').value; return v === 'auto' ? (cores <= 2 ? 'low' : cores <= 4 ? 'mid' : 'high') : v; }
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
  $('controlsNote').hidden = S.tab !== 'local';
  $('controlsNote').textContent = controlsText(h);
  if (!S.running && S.tab !== 'watch' && S.tab !== 'online') $('coverText').textContent = controlsText(humansNow());
}
let styles = [];
try { styles = JSON.parse(load('styles', '[]')) || []; } catch { styles = []; }
function renderStyles() {
  const watch = S.watch, h = humansNow(), n = watch ? +$('tanks').value : S.tab === 'online' ? 0 : +$('ais').value + h;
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
for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => setTab(b.dataset.tab));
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
$('ais').addEventListener('change', () => save('ais', $('ais').value));
function syncDiff() { $('diffNote').textContent = S.watch && $('diff').value !== 'untouchable' ? 'Watch mode always runs the AIs at full skill. Pick Untouchable for maximum dodging.' : DIFF_NOTES[$('diff').value] || ''; }
$('diff').addEventListener('change', () => { save('diff', $('diff').value); syncDiff(); });
if (load('untouchable', '0') === '1' && !load('diffSet', '')) { $('diff').value = 'untouchable'; save('untouchable', '0'); }
save('diffSet', '1');
syncDiff();
$('device').value = load('device', load('lowend', '0') === '1' ? 'low' : 'auto');
function syncDevice() { const d = deviceNow(); $('deviceNote').textContent = ($('device').value === 'auto' ? `Detected ${cores} CPU core${cores === 1 ? '' : 's'}: ${d}. ` : '') + DEVICE[d].note; }
$('device').addEventListener('change', () => { save('device', $('device').value); syncDevice(); fit(); });
syncDevice();
$('flex').addEventListener('change', () => save('flex', $('flex').checked ? '1' : '0'));
$('thoughts').addEventListener('change', () => { S.thoughts = $('thoughts').checked; save('thoughts', S.thoughts ? '1' : '0'); send({ type: 'thoughts', on: S.thoughts }); });
S.thoughts = $('thoughts').checked;
setTab(load('tab', load('mode', 'play') === 'watch' ? 'watch' : 'solo'));

$('gmode').value = load('gmode', 'classic');
$('gmode').addEventListener('change', () => save('gmode', $('gmode').value));
$('map').value = load('map', 'classic');
$('map').addEventListener('change', () => save('map', $('map').value));
S.view = -1;
function setView(v) {
  S.view = v; $('view').value = String(v);
  send({ type: 'view', i: v });
}
$('view').addEventListener('change', () => setView(+$('view').value));
$('roulette').checked = load('roulette', '0') === '1';
$('roulette').addEventListener('change', () => save('roulette', $('roulette').checked ? '1' : '0'));
$('slowmo').checked = load('slowmo', '0') === '1';
$('slowmo').addEventListener('change', () => { save('slowmo', $('slowmo').checked ? '1' : '0'); send({ type: 'slowmo', on: $('slowmo').checked }); });
const CUSTOM = [
  ['bulletSpeed', 'Shell speed', 80, 340, 5, 175, (v) => v],
  ['maxBullets', 'Shells per tank', 1, 40, 1, 14, (v) => v],
  ['fireCooldown', 'Cooldown between shots', 0.01, 0.5, 0.01, 0.01, (v) => v.toFixed(2) + ' s'],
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
async function setRecord(on) {
  document.body.classList.toggle('rec', on);
  S.rec = on;
  if (on) {
    S.studio = $('autorec').checked && typeof MediaRecorder !== 'undefined' && !!cv.captureStream;
    document.body.classList.toggle('studio', S.studio);
    S.stRound = null;
    if (!S.running) start();
  } else stopStudio();
  setFull(on);
}
// Full-screen view without recording: the canvas fills the screen (works on phones too).
function setFull(on) {
  document.body.classList.toggle('immersive', on);
  if (!on && S.rec) { document.body.classList.remove('rec'); S.rec = false; stopStudio(); }
  const el = document.documentElement;
  if (on && el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  if (!on && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  $('recExit').textContent = S.rec ? 'Exit record mode (Esc)' : 'Exit full screen (Esc)';
  requestAnimationFrame(fit);
}
function stopStudio() {
  S.studio = false; S.count = null; document.body.classList.remove('studio');
  if (S.roundRec) { finishRecorder(S.roundRec, `round-${S.stRound}.webm`); S.roundRec = null; }
  if (S.studioHold) { S.studioHold = false; if (S.running && !S.paused) send({ type: 'pause', paused: false }); }
}
const MIME = () => (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm');
function newRecorder() {
  try {
    const chunks = [], rec = new MediaRecorder(cv.captureStream(60), { mimeType: MIME(), videoBitsPerSecond: 8e6 });
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.start(250);
    return { rec, chunks };
  } catch { return null; }
}
function finishRecorder(r, name) {
  return new Promise((res) => {
    if (!r || r.rec.state === 'inactive') { res(); return; }
    r.rec.onstop = () => { addRecording(name, new Blob(r.chunks, { type: 'video/webm' })); res(); };
    r.rec.stop();
  });
}
S.recs = [];
function addRecording(name, blob) {
  const url = URL.createObjectURL(blob);
  S.recs.unshift({ name, url });
  if (S.recs.length > 30) URL.revokeObjectURL(S.recs.pop().url);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  $('recList').innerHTML = S.recs.map((r) => `<li><span>${esc(r.name)}</span><a href="${r.url}" download="${esc(r.name)}">Download</a></li>`).join('');
  $('recCard').hidden = false;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function studioTick(s) {
  if (!S.studio || S.replay) return;
  if (!s.banner && s.round !== S.stRound && !S.count) {
    S.stRound = s.round; S.studioHold = true;
    send({ type: 'pause', paused: true });
    S.count = { t0: performance.now() };
    setTimeout(() => {
      if (!S.studio) return;
      S.count = null; S.studioHold = false;
      S.roundRec = newRecorder();
      if (!S.paused) send({ type: 'pause', paused: false });
    }, 3000);
  } else if (s.banner && S.roundRec && !S.ending) roundOver(S.stRound);
}
async function roundOver(round) {
  S.ending = true;
  await wait(1800);
  const r = S.roundRec; S.roundRec = null;
  S.studioHold = true; send({ type: 'pause', paused: true });
  await finishRecorder(r, `round-${round}.webm`);
  await wait(1700);
  // Every highlight of the round, in the order it happened, each recorded to its own short file.
  const clips = S.clips.filter((c) => c.round === round).sort((a, b) => a.at - b.at).slice(0, 8);
  if (!clips.length) callout('NO HIGHLIGHTS', `round ${round} saved`, '#ffd36b');
  for (const [k, c] of clips.entries()) {
    if (!S.studio) break;
    callout(`HIGHLIGHT ${k + 1} OF ${clips.length}`, `${c.name}: ${c.label}`, COLORS[c.who] || '#ffd36b');
    await wait(1200);
    if (!S.studio) break;
    await playClip(c, true, `round-${round}-highlight-${k + 1}-${c.label.replace(/[^a-z0-9]+/gi, '-')}.webm`);
    await wait(400);
  }
  S.ending = false;
  if (S.studio) { S.studioHold = false; if (!S.paused) send({ type: 'pause', paused: false }); }
}
$('record').addEventListener('click', () => setRecord(true));
$('recExit').addEventListener('click', () => (S.rec ? setRecord(false) : setFull(false)));
$('fsBtn').addEventListener('click', () => setFull(!document.body.classList.contains('immersive')));
let wasFs = false;
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) wasFs = true;
  else if (wasFs) { wasFs = false; if (S.rec) setRecord(false); else setFull(false); }
});
$('fig').addEventListener('pointermove', () => {
  document.body.classList.remove('hidecursor'); clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => S.rec && document.body.classList.add('hidecursor'), 1500);
});

function load(k, d) { try { return localStorage.getItem('ricochet.' + k) ?? d; } catch { return d; } }
function save(k, v) { try { localStorage.setItem('ricochet.' + k, v); } catch {  } }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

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
function send(m) {
  const o = S.online;
  if (o && o.role === 'client') {
    if (m.type === 'input') o.sendInput(m.inputs[0] || {}, false);
    else if (m.type === 'fire') { S.lastIn = S.lastIn || {}; o.sendInput(S.lastIn, true); }
    return;
  }
  if (o && o.role === 'host' && m.type === 'input') m = { ...m, inputs: [m.inputs[0] || {}, ...(S.remoteIn || []).slice(1).map((r) => r || {})] };
  if (S.host) S.host.send(m);
}
function seatInputs(match, inputs, fires) {
  const out = [];
  for (let i = 0; i < match.humans; i++) {
    const inp = inputs[i] || {}, t = match.world.tanks[i], g = t.weapon && t.weapon.type === 'gatling';
    out.push({ drive: inp.drive, turn: inp.turn, fire: fires.has(i) || (inp.hold && g) });
  }
  return out;
}

function matchOpts(extra = {}) {
  const dev = deviceNow();
  return { rules: $('rules').value, ais: +$('ais').value, difficulty: $('diff').value, flex: $('flex').checked, seed: (Math.random() * 1e9) | 0, watch: S.watch, tanks: +$('tanks').value, styles: styles.slice(), mods: [...document.querySelectorAll('[data-mod]:checked')].map((c) => c.dataset.mod), roulette: $('roulette').checked, custom, mode: $('gmode').value, map: $('map').value, humans: humansNow(), device: dev, pool: DEVICE[dev].pool, noPool: /[?&]nopool\b/.test(location.search), ...extra };
}
function start(extra) {
  if (S.online && S.online.role === 'client') return;
  if (!S.host) S.host = makeHost();
  S.maze = null; S.snap = null;
  const opts = matchOpts(extra && extra.humans ? extra : {});
  send({ type: 'thoughts', on: S.thoughts });
  send({ type: 'slowmo', on: $('slowmo').checked });
  S.fx = [];
  send({ type: 'speed', speed: S.watch ? +$('speed').value : 1 });
  send({ type: 'start', opts });
  const n = S.watch ? opts.tanks : opts.humans + opts.ais;
  $('view').innerHTML = '<option value="-1">Everyone (no fog)</option>' + Array.from({ length: n }, (_, i) => `<option value="${i}">${S.watch ? 'Tank ' + (i + 1) : i < opts.humans ? (opts.humans === 1 ? 'You' : 'P' + (i + 1)) : 'AI ' + (i - opts.humans + 1)}</option>`).join('');
  $('viewField').hidden = !(S.watch || opts.humans > 1);
  setView(-1);
  S.humans = S.watch ? 0 : S.online && S.online.role ? 1 : opts.humans;
  S.seatKeys = Array.from({ length: Math.max(1, S.humans) }, () => new Set());
  S.running = true; setPause(false);
  $('cover').hidden = true;
  if (cv.focus) cv.focus({ preventScroll: true });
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
document.addEventListener('visibilitychange', () => { if (document.hidden && S.running && !S.paused && !(S.online && S.online.role)) setPause(true); });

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
  S.lastIn = inputs[0];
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
  if (e.code === 'Escape' && document.body.classList.contains('immersive')) { setFull(false); return; }
  if (e.code === 'KeyF' && !anyKeys()) { setFull(!document.body.classList.contains('immersive')); return; }
  if (e.code === 'KeyR' && !anyKeys() && (S.watch || !S.running)) { setRecord(!S.rec); return; }
  if (e.code === 'KeyH' && (S.watch || !S.running || S.paused)) { if (S.replay) endReplay(); else playClip(S.clips[0]); return; }
  if (e.code === 'KeyP' || e.code === 'Escape') { if (S.running && !(S.online && S.online.role)) setPause(!S.paused); return; }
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

function onSnap(s) {
  if (S.online && S.online.role === 'host') S.online.hostSnap(s);
  window.__sim = { time: s.time, round: s.round, q: s.q, par: s.par, tanks: s.tanks.map((t) => [t[0], t[1], t[2], t[3]]), banner: s.banner, err: s.err };
  if (s.maze) { S.maze = s.maze; S.prev = null; }
  studioTick(s);
  const now = performance.now();
  if (S.snap && !s.maze) { S.prev = S.snap; S.gap = S.gap ? 0.8 * S.gap + 0.2 * Math.min(now - S.tSnap, 100) : now - S.tSnap; }
  S.snap = s; S.tSnap = now;
  S.buf = S.buf || [];
  S.buf.push({ s, t: now, maze: S.maze });
  while (S.buf.length && now - S.buf[0].t > 7000) S.buf.shift();
  renderSide(s);
  if (s.view !== undefined && s.view !== S.view && !S.replay) { S.view = s.view; $('view').value = String(s.view); }
  for (const f of s.fx || []) onFx(f, s);
  renderOverlay(s);
}

function callout(text, sub, color) {
  S.callFx = { text, sub, color: color || '#fff', t0: performance.now() };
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
    const at = performance.now();
    setTimeout(() => saveClip(f, at), 1500);
  }
}

S.clips = [];
function saveClip(f, at) {
  const frames = (S.buf || []).filter((b) => b.t >= at - (f.span || 4.5) * 1000 && b.maze === (S.buf[S.buf.length - 1] || {}).maze);
  if (frames.length < 20) return;
  S.clips.unshift({ id: Date.now() + Math.random(), at, label: f.label, name: f.name, who: f.who, frames, maze: frames[0].maze, round: f.round, score: f.score || 1 });
  if (S.clips.length > 24) S.clips.pop();
  renderClips();
}
function renderClips() {
  $('hlEmpty').hidden = S.clips.length > 0;
  const rec = typeof MediaRecorder !== 'undefined' && cv.captureStream;
  $('hlList').innerHTML = S.clips.map((c) => `<li><i style="background:${COLORS[c.who] || '#fff'}"></i><span>${esc(c.name)}: ${esc(c.label)}</span><button type="button" data-play="${c.id}">Replay</button>${rec ? `<button type="button" data-save="${c.id}">Save video</button>` : ''}</li>`).join('');
  for (const b of $('hlList').querySelectorAll('[data-play]')) b.addEventListener('click', () => playClip(S.clips.find((c) => c.id === +b.dataset.play)));
  for (const b of $('hlList').querySelectorAll('[data-save]')) b.addEventListener('click', () => playClip(S.clips.find((c) => c.id === +b.dataset.save), true));
}
function playClip(clip, record = false, name = null) {
  if (!clip || S.replay) return Promise.resolve();
  const wasPaused = S.paused;
  if (S.running && !S.paused) send({ type: 'pause', paused: true });
  return new Promise((done) => {
    S.replay = { clip, frames: clip.frames, t0: performance.now(), speed: 0.6, i: 1, wasPaused, fx: 0, done };
    $('replayTag').textContent = `Replay · ${clip.name}: ${clip.label}`; $('replayTag').hidden = false;
    if (record) { S.replay.recr = newRecorder(); S.replay.recName = name || `highlight-${clip.label.replace(/[^a-z0-9]+/gi, '-')}.webm`; }
  });
}
async function endReplay() {
  const r = S.replay; S.replay = null;
  $('replayTag').hidden = true;
  if (r.recr) await finishRecorder(r.recr, r.recName);
  if (S.running && !r.wasPaused && !S.paused && !S.studioHold) send({ type: 'pause', paused: false });
  r.done();
}
let lastOverlay = '';
function renderOverlay(s) {
  const key = s.scores.join() + (s.lives ? s.lives.join() : '') + (s.map || '') + (s.hill ? s.hill.times.map(Math.floor).join() : '') + s.tanks.map((t) => t[3]).join() + (s.chaos || []).join() + (s.banner || '') + s.feed.length + (s.feed.length ? s.feed[s.feed.length - 1].t : 0);
  if (key === lastOverlay) return;
  lastOverlay = key;
  $('recScore').innerHTML = s.scores.map((v, i) => `<li class="${s.tanks[i][3] ? '' : 'dead'}"><i style="background:${COLORS[i]}${s.teams ? ';outline:2px solid ' + TEAM[s.teams[i]] : ''}"></i>${esc(s.names[i])}${s.hill ? `<small>${Math.floor(s.hill.times[i])}/${s.hill.goal}s</small>` : ''}${s.lives ? `<small>${'♥'.repeat(Math.max(0, s.lives[i]))}</small>` : ''}<b>${v}</b></li>`).join('');
  const now = Date.now();
  $('recFeed').innerHTML = s.feed.filter((f) => now - f.t < 4000 && !/by a hair/.test(f.text)).slice(-5).reverse().map((f) => `<p style="color:${f.who >= 0 ? COLORS[f.who] : '#eef0f3'}">${esc(f.text)}</p>`).join('');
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
  setHTML('score', s.scores.map((v, i) => `<li><i style="background:${COLORS[i]}${s.teams ? ';outline:2px solid ' + TEAM[s.teams[i]] : ''}"></i>${esc(s.names[i])}${s.lives ? ` <small>${'♥'.repeat(Math.max(0, s.lives[i]))}</small>` : ''}<b>${v}</b></li>`).join(''));
  const now = Date.now();
  setHTML('feed', s.feed.filter((f) => now - f.t < 9000).slice(-4).map((f) => `<p class="${f.who === 0 && s.humans === 1 ? 'you' : 'ai'}"${s.humans !== 1 && f.who >= 0 ? ` style="color:${COLORS[f.who]}"` : ''}>${esc(f.text)}</p>`).join(''));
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
  setHTML('hud', chips.join(''));
}

let drawErr = 0;
function draw() {
  requestAnimationFrame(draw);
  // A drawing error must not leave the canvas half-transformed or stop later frames.
  try { drawFrame(); drawOverlay(); }
  catch (e) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; if (drawErr++ < 3) console.error('draw error', e); }
}
function drawFrame() {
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
  const d = dpr(), pad = 10 * d, low = !DEVICE[deviceNow()].fx;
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
  for (const b of s.beams) { if (b.kind === 'aim') line(b.pts, (Date.now() / 80 | 0) % 2 ? 'rgba(255,61,127,.95)' : 'rgba(255,61,127,.45)', 1.6 * sc / 2, [5 * sc / 2, 4 * sc / 2]); else line(b.pts, b.kind === 'deathray' ? 'rgba(229,48,74,.85)' : '#ff3d7f', (b.kind === 'deathray' ? 7 : 3) * sc / 2); }
  const R = m.R;
  const pv = S.replay ? rpv : S.prev, f = S.replay ? rf : pv && S.gap ? Math.min(1, (performance.now() - S.tSnap) / S.gap) : 1;
  if (s.hill) {
    const h = s.hill, col = h.owner >= 0 ? COLORS[h.owner] : h.owner === -2 ? '#e5304a' : '#ffd36b';
    ctx.fillStyle = col + '33'; ctx.strokeStyle = col; ctx.lineWidth = 2.5 * sc / 2; ctx.setLineDash([6 * sc / 2, 4 * sc / 2]);
    ctx.beginPath(); ctx.arc(X(h.x), Y(h.y), h.r * sc, 0, 7); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.font = `700 ${11 * sc}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(h.owner === -2 ? 'CONTESTED' : 'HILL', X(h.x), Y(h.y));
  }
  s.tanks.forEach((tk, i) => {
    if (tk[9]) return;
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
    if (charge) {
      ctx.strokeStyle = 'rgba(229,48,74,.5)'; ctx.lineWidth = 1.5 * sc / 2; ctx.setLineDash([6 * sc / 2, 4 * sc / 2]);
      ctx.beginPath(); ctx.moveTo(X(x), Y(y)); ctx.lineTo(X(x + Math.cos(a) * 2000), Y(y + Math.sin(a) * 2000)); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.save(); ctx.translate(X(x), Y(y)); ctx.rotate(a);
    const bw = 0.92 * R * sc, bh = 0.78 * R * sc, br = 0.45 * R * sc;
    ctx.fillStyle = 'rgba(0,0,0,.16)'; ctx.beginPath(); ctx.roundRect(-bw + 1.5 * sc, -bh + 1.5 * sc, 2 * bw, 2 * bh, br); ctx.fill();
    ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect(-bw, -bh, 2 * bw, 2 * bh, br); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.beginPath(); ctx.roundRect(-bw + br * 0.6, -bh, 2 * bw - br * 1.2, 2.5 * sc, 1.2 * sc); ctx.fill();
    ctx.fillStyle = '#23262c'; ctx.fillRect(0, -2.2 * sc, (R + 4) * sc, 4.4 * sc);
    ctx.beginPath(); ctx.arc(0, 0, R * 0.45 * sc, 0, 7); ctx.fill();
    ctx.restore();
    if (s.teams) { ctx.strokeStyle = TEAM[s.teams[i]]; ctx.lineWidth = 2 * sc / 2; ctx.setLineDash([3 * sc, 2 * sc]); ctx.beginPath(); ctx.arc(X(x), Y(y), (R + 3) * sc, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
    if (shield) { ctx.strokeStyle = '#6fe3ff'; ctx.lineWidth = 2.5 * sc / 2; ctx.beginPath(); ctx.arc(X(x), Y(y), (R + 5) * sc, 0, 7); ctx.stroke(); }
    if (s.humans !== 1) { ctx.fillStyle = c; ctx.font = `700 ${9 * sc}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(S.online && S.online.role ? (i === S.mySeat ? 'YOU' : String(i + 1)) : i < s.humans ? 'P' + (i + 1) : String(i + 1), X(x - R - 4), Y(y - R + 2)); }
    if (weapon && PU[weapon]) { ctx.fillStyle = '#9b59ff'; ctx.font = `700 ${10 * sc}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(PU[weapon][0], X(x), Y(y - R - 6)); }
    const g = s.dbg && s.dbg[i];
    if (g && g.aim) {
      ctx.strokeStyle = 'rgba(255,211,107,.95)'; ctx.lineWidth = 2 * sc / 2; ctx.setLineDash([3 * sc, 2 * sc]);
      ctx.beginPath(); ctx.moveTo(X(x), Y(y)); ctx.lineTo(X(x + Math.cos(g.aim[0]) * 70), Y(y + Math.sin(g.aim[0]) * 70)); ctx.stroke(); ctx.setLineDash([]);
    }
    if (g && g.m) { ctx.fillStyle = 'rgba(22,24,29,.75)'; ctx.font = `600 ${9 * sc}px Barlow, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(g.m, X(x), Y(y + R + 4)); }
  });
  for (const [x, y, k] of s.p) {
    const r = [2.8, 1.8, 4, 2.3, 4.5, 1.6, 4.5][k] || 2.8;
    ctx.fillStyle = k === 2 ? '#c22d7a' : k === 6 ? '#1f8a8a' : k === 4 ? '#14161a' : '#2c2f36';
    ctx.beginPath(); ctx.arc(X(x), Y(y), Math.max(1.4, r * sc), 0, 7); ctx.fill();
    if (k === 4) { ctx.strokeStyle = '#e5304a'; ctx.lineWidth = 1.5 * sc / 2; ctx.beginPath(); ctx.arc(X(x), Y(y), 6.5 * sc, 0, 7); ctx.stroke(); }
  }
  if (s.zone) {
    const zr = Math.max(1, s.zone.r * sc);
    ctx.save(); ctx.beginPath(); ctx.rect(X(0), Y(0), m.w * sc, m.h * sc);
    ctx.moveTo(X(s.zone.x) + zr, Y(s.zone.y)); ctx.arc(X(s.zone.x), Y(s.zone.y), zr, 0, 2 * Math.PI, true);
    ctx.fillStyle = 'rgba(160,30,50,.28)'; ctx.fill('evenodd');
    ctx.beginPath(); ctx.arc(X(s.zone.x), Y(s.zone.y), Math.max(1, s.zone.r * sc), 0, 7);
    ctx.strokeStyle = '#e5304a'; ctx.lineWidth = 2.5 * sc / 2; ctx.stroke(); ctx.restore();
  }
  if (s.fog) {
    const g = ctx.createRadialGradient(X(s.fog.x), Y(s.fog.y), s.fog.r * sc * 0.6, X(s.fog.x), Y(s.fog.y), s.fog.shells * sc);
    g.addColorStop(0, 'rgba(16,18,22,0)'); g.addColorStop(1, 'rgba(16,18,22,.82)');
    ctx.fillStyle = g; ctx.fillRect(X(0), Y(0), m.w * sc, m.h * sc);
  }
  if (S.fx && S.fx.length && !low) {
    const now = performance.now();
    S.fx = S.fx.filter((f) => now - f.t0 < 700);
    for (const f of S.fx) {
      if (f.type === 'art') {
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
function drawOverlay() {
  const W = cv.width, H = cv.height;
  if (S.count) {
    const el = (performance.now() - S.count.t0) / 1000, n = 3 - Math.floor(el), u = el % 1;
    ctx.fillStyle = 'rgba(16,18,22,.45)'; ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1 - u * 0.6; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(H * (0.28 - u * 0.06))}px "Barlow Condensed", sans-serif`;
    ctx.fillText(n > 0 ? String(n) : 'GO', W / 2, H / 2);
    ctx.font = `600 ${Math.round(H * 0.04)}px Barlow, sans-serif`; ctx.fillText(`Round ${S.stRound}`, W / 2, H / 2 + H * 0.2);
    ctx.globalAlpha = 1;
  }
  if (S.studio && S.rec) burnIn(W, H);
  if (S.roundRec && S.rec) { ctx.fillStyle = (Date.now() / 500 | 0) % 2 ? '#e5304a' : 'rgba(229,48,74,.4)'; ctx.beginPath(); ctx.arc(cv.width * 0.985, cv.height * 0.03, cv.height * 0.009, 0, 7); ctx.fill(); }
}
function burnIn(W, H) {
  const s = S.replay ? S.replay.frames[Math.min(S.replay.i, S.replay.frames.length - 1)].s : S.snap;
  if (!s) return;
  const u = H / 800, fs = Math.round(20 * u), pad = Math.round(12 * u), row = Math.round(25 * u);
  ctx.save(); ctx.textBaseline = 'middle';
  const w = Math.round(190 * u), h = pad * 2 + row * s.n;
  ctx.fillStyle = 'rgba(16,18,22,.82)'; ctx.beginPath(); ctx.roundRect(pad, pad, w, h, 10 * u); ctx.fill();
  s.scores.forEach((v, i) => {
    const y = pad * 2 + row * i + row / 2 - 2 * u, alive = s.tanks[i] && s.tanks[i][3];
    ctx.globalAlpha = alive ? 1 : 0.4;
    ctx.fillStyle = COLORS[i]; ctx.fillRect(pad * 2, y - 6 * u, 12 * u, 12 * u);
    ctx.fillStyle = '#eef0f3'; ctx.font = `700 ${fs}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'left';
    ctx.fillText(String(s.names[i]).slice(0, 18), pad * 2 + 20 * u, y);
    ctx.textAlign = 'right'; ctx.fillText(String(v), pad + w - pad, y);
  });
  ctx.globalAlpha = 1;
  if (S.replay) {
    const c = S.replay.clip, t = `REPLAY · ${c.name}: ${c.label}`;
    ctx.font = `700 ${Math.round(30 * u)}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center';
    const tw = ctx.measureText(t).width + 40 * u;
    ctx.fillStyle = 'rgba(229,48,74,.92)'; ctx.beginPath(); ctx.roundRect(W / 2 - tw / 2, H - 70 * u, tw, 46 * u, 8 * u); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(t, W / 2, H - 47 * u);
  }
  const cf = S.callFx;
  if (cf && !S.replay) {
    const e = (performance.now() - cf.t0) / 1600;
    if (e < 1) {
      ctx.globalAlpha = e < 0.8 ? 1 : (1 - e) * 5; ctx.textAlign = 'center';
      ctx.font = `700 ${Math.round(64 * u * (1 + 0.15 * Math.max(0, 0.2 - e) * 5))}px "Barlow Condensed", sans-serif`;
      ctx.lineWidth = 6 * u; ctx.strokeStyle = 'rgba(16,18,22,.85)'; ctx.strokeText(cf.text, W / 2, H * 0.2); ctx.fillStyle = cf.color; ctx.fillText(cf.text, W / 2, H * 0.2);
      if (cf.sub) { ctx.font = `600 ${Math.round(24 * u)}px Barlow, sans-serif`; ctx.strokeText(cf.sub, W / 2, H * 0.2 + 46 * u); ctx.fillStyle = '#eef0f3'; ctx.fillText(cf.sub, W / 2, H * 0.2 + 46 * u); }
      ctx.globalAlpha = 1;
    }
  }
  if (s.banner && !S.replay) {
    ctx.font = `700 ${Math.round(48 * u)}px "Barlow Condensed", sans-serif`; ctx.textAlign = 'center';
    const tw = ctx.measureText(s.banner).width + 60 * u;
    ctx.fillStyle = 'rgba(16,18,22,.85)'; ctx.beginPath(); ctx.roundRect(W / 2 - tw / 2, H / 2 - 40 * u, tw, 80 * u, 12 * u); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(s.banner, W / 2, H / 2);
  }
  ctx.restore();
}
function dpr() { return Math.min(window.devicePixelRatio || 1, DEVICE[deviceNow()].dpr); }
function fit() {
  const r = cv.getBoundingClientRect(), d = dpr();
  cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d);
}
const ro = new ResizeObserver(fit); ro.observe($('fig'));
fit(); requestAnimationFrame(draw);

$('nick').value = load('nick', '');
$('want').value = load('want', '2');
$('want').addEventListener('change', () => save('want', $('want').value));
$('nick').addEventListener('change', () => { save('nick', $('nick').value); if (S.online) S.online.setNick($('nick').value); });
function onlineUi() {
  const o = S.online, q = o && o.st === 'q', inGame = o && o.role;
  $('queueBtn').textContent = q ? 'Cancel search' : 'Find a match';
  $('queueBtn').hidden = !!inGame; $('leaveBtn').hidden = !inGame;
  $('queueBtn').disabled = !o || !o.room || o.dead;
  $('want').disabled = !!(q || inGame); $('nick').disabled = !!inGame;
}
function onlineStatus(t) { $('onlineStatus').textContent = t; }
async function initOnline() {
  if (S.onlineInit) return;
  S.onlineInit = true;
  if (!onlinePossible()) {
    onlineStatus('');
    $('lobby').innerHTML = '<li class="note">Online play needs the shared Claude page: open this game from its claude.ai link, signed in. The downloaded copy and the extension can only play offline.</li>';
    $('queueBtn').disabled = true;
    return;
  }
  onlineStatus('Connecting…');
  S.online = new Online({
    status: onlineStatus,
    connection: (c) => { if (!c && S.online.role) onlineStatus('Connection hiccup… reconnecting.'); },
    lobby: (list) => {
      $('lobby').innerHTML = list.length ? list.map((p) => `<li${p.you ? ' class="you"' : ''}><span>${esc(p.nick)}${p.you ? ' (you)' : ''}${p.guest ? ' <small>guest</small>' : ''}</span><em>${p.st === 'q' ? 'in queue' : p.st === 'host' || p.st === 'play' ? 'playing' : 'idle'}</em></li>`).join('') : '<li class="note">Nobody else is here yet. Share the page with a friend and both press Find a match.</li>';
      onlineUi();
    },
    startHost: ({ seats, names }) => {
      S.remoteIn = new Array(seats).fill(null); S.mySeat = 0;
      onlineStatus(`Match on: you host ${seats} players.`);
      setTab('online');
      const mode = $('gmode').value === 'fog' ? 'classic' : $('gmode').value;
      start({ humans: seats, ais: 0, names, mode, watch: false, styles: [] });
      onlineUi();
    },
    startClient: ({ seat }) => {
      S.mySeat = seat;
      S.maze = null; S.snap = null; S.prev = null;
      S.humans = 1; S.seatKeys = [new Set()]; S.running = true; S.paused = false;
      if (S.host) send({ type: 'pause', paused: true });
      $('cover').hidden = true;
      onlineStatus(`Match on: you are player ${seat + 1}. The host's settings apply.`);
      onlineUi();
    },
    remoteSnap: (s) => onSnap(s),
    remoteInputs: (arr) => { S.remoteIn = arr; pushInput(); },
    remoteFire: (seat) => { if (S.host) S.host.send({ type: 'fire', seat }); },
    ended: (why) => endOnline(why),
  });
  S.online.setNick($('nick').value || 'Player ' + Math.floor(100 + Math.random() * 900));
  if (!$('nick').value) { $('nick').value = S.online.nick; save('nick', S.online.nick); }
  const room = await S.online.connect();
  if (!room) {
    onlineStatus('');
    $('lobby').innerHTML = '<li class="note">Online play is not available in this view. Everyone who wants to play must be signed in to Claude and have the page shared with them.</li>';
  } else onlineStatus('Connected. Press Find a match.');
  onlineUi();
}
async function endOnline(why) {
  const o = S.online;
  if (!o || !o.role) return;
  const wasHost = o.role === 'host';
  await o.leave();
  S.remoteIn = null;
  if (wasHost) send({ type: 'pause', paused: true });
  S.running = false; S.snap = null; S.maze = null;
  $('cover').hidden = false; $('coverTitle').textContent = 'Match over'; $('coverText').textContent = why || 'You left the match.'; $('go').hidden = true;
  onlineStatus(why || 'You left the match.');
  onlineUi();
}
$('queueBtn').addEventListener('click', () => {
  const o = S.online;
  if (!o) return;
  if (o.st === 'q') { o.cancel(); onlineStatus('Search cancelled.'); } else { o.setNick($('nick').value); o.queue(+$('want').value); }
  onlineUi();
});
$('leaveBtn').addEventListener('click', () => endOnline('You left the match.'));
window.addEventListener('pagehide', () => { if (S.online) S.online.leave(); });
for (const id of ['autorec']) { $(id).checked = load(id, id === 'autorec' ? '1' : '0') === '1'; $(id).addEventListener('change', () => save(id, $(id).checked ? '1' : '0')); }
