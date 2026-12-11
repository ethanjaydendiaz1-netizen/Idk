const V = 2;
const MAX_SEATS = 4;
const SEND_MS = 33;
const WAIT_MS = 8000;

const clamp = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);
const r1 = (v) => Math.round(v * 10) / 10;

export function onlinePossible() {
  return typeof window !== 'undefined' && !!window.claude && typeof window.claude.use === 'function';
}

export class Online {
  constructor(h) {
    this.h = h;
    this.room = null; this.game = null;
    this.st = 'idle'; this.role = null;
    this.nick = 'Player'; this.want = 2;
    this.qSince = 0; this.fxSeq = 0; this.fxBuf = []; this.lastFx = 0; this.seq = 0;
    this.fires = 0; this.lastF = []; this.remote = [];
  }

  async connect() {
    if (this.room) return this.room;
    if (!onlinePossible()) return null;
    let room = null;
    try { room = await window.claude.use('room'); } catch { room = null; }
    if (!room) return null;
    this.room = room;
    room.onPeers(() => this.lobbyTick(), () => { this.dead = true; this.h.status('Online play is not available in this view.'); this.h.lobby([]); });
    room.onConnection((c) => this.h.connection(c));
    this.timer = setInterval(() => this.lobbyTick(), 1000);
    this.pub({ v: V, st: 'idle', nick: this.nick });
    return room;
  }

  pub(patch) { if (this.room && !this.dead) this.room.presence(patch).catch(() => {}); }

  me() { return this.room ? this.room.peers().find((p) => p.sameTab) : null; }

  setNick(n) { this.nick = String(n || '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim().slice(0, 16) || 'Player'; this.pub({ nick: this.nick }); }

  queue(want) {
    if (!this.room || this.dead) return;
    this.want = Math.max(2, Math.min(MAX_SEATS, want | 0));
    this.st = 'q'; this.qSince = Date.now();
    this.pub({ v: V, st: 'q', want: this.want, nick: this.nick, room: null, seats: null });
    this.lobbyTick();
  }

  cancel() {
    if (this.st !== 'q') return;
    this.st = 'idle';
    this.pub({ st: 'idle', room: null, seats: null });
    this.lobbyTick();
  }

  lobbyTick() {
    if (!this.room || this.dead) return;
    const peers = this.room.peers().filter((p) => p.kind === 'viewer' && p.presence && p.presence.v === V);
    const me = this.me();
    const list = peers.map((p) => ({ peer: p.peer, nick: typeof p.presence.nick === 'string' ? p.presence.nick.slice(0, 16) : 'Player', st: p.presence.st, you: p.sameTab, guest: p.guest }));
    this.h.lobby(list);
    if (!me || this.st !== 'q') return;
    const hosts = peers.filter((p) => p.presence.st === 'host' && typeof p.presence.room === 'string' && Array.isArray(p.presence.seats));
    const mine = hosts.find((p) => p.presence.seats.includes(me.peer) && !p.sameTab);
    if (mine) { this.joinAsClient(mine); return; }
    const claimed = new Set(hosts.flatMap((p) => p.presence.seats));
    const queued = peers.filter((p) => p.presence.st === 'q' && !claimed.has(p.peer)).sort((a, b) => (a.peer < b.peer ? -1 : 1));
    const waited = Date.now() - this.qSince;
    this.h.status(queued.length < 2 ? 'In the queue. Waiting for another player…' : `In the queue with ${queued.length - 1} other player${queued.length > 2 ? 's' : ''}…`);
    if (queued.length < 2 || queued[0].peer !== me.peer) return;
    if (queued.length < this.want && waited < WAIT_MS) return;
    this.becomeHost(queued.slice(0, Math.min(this.want, MAX_SEATS)));
  }

  async becomeHost(group) {
    this.st = 'starting';
    const name = 'g-' + Math.random().toString(36).slice(2, 10);
    const seats = group.map((p) => p.peer);
    const names = group.map((p) => (typeof p.presence.nick === 'string' ? p.presence.nick.slice(0, 16) : 'Player') || 'Player');
    this.pub({ st: 'host', room: name, seats });
    try { this.game = await this.room.join(name); } catch { this.st = 'idle'; this.pub({ st: 'idle', room: null, seats: null }); this.h.status('Could not open a game room. Try again.'); return; }
    this.role = 'host'; this.st = 'play'; this.seats = seats; this.lastF = seats.map(() => 0); this.remote = seats.map(() => null);
    this.fxBuf = []; this.mz = null; this.seq = 0;
    this.game.presence({ role: 'host', seats }).catch(() => {});
    this.game.onPeers(() => this.hostInputs(), () => this.h.ended('The game room closed.'));
    this.sendTimer = setInterval(() => this.flush(), SEND_MS);
    this.h.startHost({ seats: seats.length, names });
  }

  hostInputs() {
    if (this.role !== 'host' || !this.game) return;
    const here = new Set();
    for (const p of this.game.peers()) {
      const i = this.seats.indexOf(p.peer);
      if (i <= 0) continue;
      here.add(i);
      const pr = p.presence || {};
      const inp = Array.isArray(pr.in) ? pr.in : [0, 0, 0];
      this.remote[i] = { drive: clamp(+inp[0] || 0), turn: clamp(+inp[1] || 0), hold: !!inp[2] };
      const f = Number.isFinite(pr.f) ? pr.f : 0;
      if (f > this.lastF[i]) { this.lastF[i] = f; this.h.remoteFire(i); }
      else if (f < this.lastF[i]) this.lastF[i] = f;
    }
    for (let i = 1; i < this.seats.length; i++) if (!here.has(i)) this.remote[i] = null;
    this.h.remoteInputs(this.remote);
  }

  hostSnap(s) {
    if (this.role !== 'host') return;
    if (s.maze) this.mz = { k: (this.mz ? this.mz.k : 0) + 1, w: s.maze.w, h: s.maze.h, R: s.maze.R, walls: s.maze.walls.flat().map((v) => Math.round(v)) };
    for (const f of s.fx || []) if (f.type === 'kill' || f.type === 'call' || f.type === 'chaos') this.fxBuf.push({ ...f, id: ++this.fxSeq });
    if (this.fxBuf.length > 8) this.fxBuf.splice(0, this.fxBuf.length - 8);
    this.latest = s;
  }

  flush() {
    const s = this.latest;
    if (!s || !this.game) return;
    this.latest = null;
    const g = {
      k: ++this.seq, round: s.round, time: s.time, scores: s.scores, n: s.n, banner: s.banner, names: s.names, humans: s.humans,
      map: s.map, teams: s.teams, lives: s.lives, zone: s.zone, mode: s.mode, hill: s.hill, chaos: s.chaos,
      tanks: s.tanks.map((t) => [Math.round(t[0]), Math.round(t[1]), Math.round(t[2] * 100) / 100, t[3], t[4], t[5], t[6], t[7], t[8], t[9] || 0]),
      p: s.p.map((q) => [Math.round(q[0]), Math.round(q[1]), q[2], q[3]]),
      u: s.u.map((b) => [Math.round(b[0]), Math.round(b[1]), b[2]]),
      beams: s.beams.map((b) => ({ pts: b.pts.map((q) => [Math.round(q[0]), Math.round(q[1])]), kind: b.kind })),
      mines: s.mines, stats: s.stats || null,
      feed: s.feed.slice(-3).map((f) => ({ t: f.t, text: String(f.text).slice(0, 70), who: f.who })),
      fx: this.fxBuf.slice(-6),
    };
    let body = { g, mz: this.mz };
    if (JSON.stringify(body).length > 3900) { g.feed = []; g.beams = []; }
    while (JSON.stringify(body).length > 3900 && g.p.length) g.p.length = Math.floor(g.p.length * 0.7);
    this.game.presence(body).catch(() => {});
  }

  async joinAsClient(host) {
    this.st = 'starting';
    const name = host.presence.room, seat = host.presence.seats.indexOf(this.me().peer);
    try { this.game = await this.room.join(name); } catch { this.st = 'q'; return; }
    this.role = 'client'; this.st = 'play'; this.hostPeer = host.peer; this.seat = seat; this.fires = 0; this.lastK = 0; this.lastFx = 0; this.mzK = 0;
    this.pub({ st: 'play' });
    this.game.presence({ role: 'player', seat, in: [0, 0, 0], f: 0 }).catch(() => {});
    this.seenHost = Date.now();
    this.game.onPeers(() => this.clientRead(), () => this.h.ended('The game room closed.'));
    this.watchTimer = setInterval(() => { if (Date.now() - this.seenHost > 6000) this.h.ended('The host left the match.'); }, 1000);
    this.h.startClient({ seat, names: (host.presence.seats || []).length });
  }

  clientRead() {
    if (this.role !== 'client' || !this.game) return;
    const host = this.game.peers().find((p) => p.peer === this.hostPeer);
    if (!host) return;
    this.seenHost = Date.now();
    const pr = host.presence || {}, g = pr.g;
    if (!g || typeof g !== 'object' || !Array.isArray(g.tanks) || g.k === this.lastK) return;
    this.lastK = g.k;
    const s = { ...g, fx: [] };
    for (const f of Array.isArray(g.fx) ? g.fx : []) if (f.id > this.lastFx) { this.lastFx = f.id; s.fx.push(f); }
    const mz = pr.mz;
    if (mz && mz.k !== this.mzK && Array.isArray(mz.walls)) {
      this.mzK = mz.k;
      const walls = [];
      for (let i = 0; i + 3 < mz.walls.length; i += 4) walls.push([mz.walls[i], mz.walls[i + 1], mz.walls[i + 2], mz.walls[i + 3]]);
      s.maze = { w: +mz.w, h: +mz.h, R: +mz.R, walls };
    }
    s.view = -1;
    this.h.remoteSnap(s);
  }

  sendInput(inp, fire) {
    if (this.role !== 'client' || !this.game) return;
    if (fire) this.fires++;
    this.game.presence({ in: [clamp(inp.drive || 0), clamp(inp.turn || 0), inp.hold ? 1 : 0], f: this.fires }).catch(() => {});
  }

  async leave() {
    clearInterval(this.sendTimer); clearInterval(this.watchTimer);
    const g = this.game; this.game = null; this.role = null; this.st = 'idle';
    if (g) await g.leave().catch(() => {});
    this.pub({ st: 'idle', room: null, seats: null });
  }
}

export { r1 };
