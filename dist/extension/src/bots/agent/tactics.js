import { MazeInfo } from './mazeinfo.js';
import { segmentClear } from '../../sim/geometry.js';

export const POWERUP_VALUE = { laser: 1.0, shotgun: 0.75, shield: 0.8, homing: 0.55, double: 0.65, gatling: 0.7, deathray: 0.9, frag: 0.6, rc: 0.6, mine: 0.4 };

export class Tactics {
  constructor(params) {
    this.P = params;
    this.mode = null; this.modeKey = null; this.util = 0;
    this.goal = null; this.wExposure = params.wExposureAttack;
    this.lastAction = 0; this.pressure = 0;
  }

  noteAction(t) { this.lastAction = t; }

  update(world, me, opp, nav, ammo, oppAmmo, oppProfile) {
    const P = this.P, m = world.maze, D = m.cellDist(), info = MazeInfo.of(m);
    const myCell = m.cellOf(me.x, me.y);
    const alive = world.tanks.reduce((n, t) => n + (t.alive ? 1 : 0), 0);
    const endgame = alive <= 2 && world.tanks.length > 2;
    const delay = endgame ? Math.min(P.pressureDelay, 3) : P.pressureDelay, ramp = endgame ? Math.min(P.pressureRamp, 8) : P.pressureRamp;
    this.pressure = Math.min(1, Math.max(0, (world.time - this.lastAction - delay) / ramp));
    const opts = [];
    if (opp) {
      const oppCell = m.cellOf(opp.x, opp.y);
      const dCells = D[myCell][oppCell];
      const oppShielded = opp.shieldT > 0.5;
      const deadly = opp.weapon && ['laser', 'shotgun', 'homing', 'gatling', 'deathray', 'frag', 'rc'].includes(opp.weapon.type);
      const chaser = oppProfile && (oppProfile.pursue > 0.35 || oppProfile.approach > 0.3);
      const pressure = this.pressure;

      let att = 1.0 + 0.6 * pressure + (P.attackBias || 0);
      if (me.weapon && me.weapon.type !== 'shield' && me.weapon.type !== 'mine') {
        att += Math.max(P.armedAttack || 0, 0.5);
        if (me.weapon.type === 'shotgun' || me.weapon.type === 'gatling') att += 0.6;
      }
      if (oppAmmo === 0) att += 0.5;
      if (P.adaptive && oppProfile) att += 0.6 * (0.4 - (oppProfile.pursue || 0));
      if (ammo === 0) att -= 0.8;
      if (me.shieldT > 1) att += 0.8;
      if (oppShielded) att -= 1.5;
      let standoff = Math.max(P.minStandoff || 0, P.standoff * (1 - 0.45 * pressure));
      if (me.weapon && me.weapon.type === 'shotgun') standoff = 50;
      if (me.shieldT > 1) standoff = 30;
      opts.push({ key: 'attack', u: att, src: [{ x: opp.x, y: opp.y }], cost: (d) => (d > standoff ? d - standoff : (P.tooCloseCost ?? 0.6) * (standoff - d)), wExp: P.wExposureAttack * (1 - 0.5 * pressure) });

      if ((chaser || P.alwaysAmbush) && ammo >= 3 && !info.pocketSize[myCell] && dCells >= 2 && !oppShielded) {
        const pursue = (oppProfile && oppProfile.pursue) || 0;
        const u = 1.15 + pursue * (P.adaptive ? 1.3 : 0.5) - 0.8 * pressure + (P.ambushBias || 0);
        const spot = P.smartAmbush ? this.ambushSpot(world, me, opp, m, D, info) : null;
        opts.push({ key: spot ? 'ambush' + spot.c : 'ambush', u: u + (spot && P.ambushSeen ? 0.2 : 0), src: [spot || { x: me.x, y: me.y }], cost: (d) => (spot ? d : 0.5 * d), wExp: P.wExposureRetreat, ambush: !spot, mode: 'ambush' });
      }

      // Sniper speciality: after a shot, or when caught in the open, slip back into cover at range.
      if (P.coverRetreat && oppAmmo > 0) {
        const seen = segmentClear(opp.x, opp.y, me.x, me.y, world.walls, 2.5);
        const shot = world.time - (this.lastShot ?? -99) < 1.2;
        const close = Math.hypot(opp.x - me.x, opp.y - me.y) < (P.minStandoff || 150);
        if (shot || close || P.coverSeen && seen && !(this.aimScore >= 0.5)) {
          const spot = this.perchSpot(world, me, opp, m, D, info, 2, 9, 5, true);
          if (spot) opts.push({ key: 'cover' + spot.c, u: 1.6 + P.coverRetreat + (close ? 0.6 : 0), src: [spot], cost: (d) => d, wExp: P.wExposureRetreat * 1.5, mode: 'cover' });
        }
      }

      if (P.perch && ammo >= 2 && !oppShielded && dCells >= 2) {
        const spot = this.perchSpot(world, me, opp, m, D, info);
        if (spot) opts.push({ key: 'perch' + spot.c, u: 1.2 + (P.perch || 0) - 0.5 * pressure + (deadly ? 0.4 : 0), src: [spot], cost: (d) => d, wExp: P.wExposureRetreat, mode: 'perch' });
      }

      const ps = info.pocketSize[oppCell];
      if (ps && ps <= P.trapMaxPocket && ammo >= 2 && !oppShielded) {
        const mouth = info.pocketMouth[oppCell];
        const inSame = info.pocketSize[myCell] && info.pocketMouth[myCell] === mouth;
        if (!inSame) {
          const c = m.center(mouth);
          opts.push({ key: 'trap' + mouth, u: 1.25 + 0.3 / ps + (P.trapBias || 0), src: [c], cost: (d) => d, wExp: P.wExposureAttack, mode: 'trap' });
        }
      }

      const ret = 0.3 + (ammo === 0 && oppAmmo > 0 ? 1.0 : 0) + (oppShielded ? 1.6 : 0) + (deadly ? 0.6 : 0) + (P.retreatBias || 0);
      const safe = this.escapeCells(m, info, D, myCell, oppCell);
      if (safe.length) opts.push({ key: 'retreat', u: ret, src: safe, cost: (d) => d, wExp: P.wExposureRetreat });
      else opts.push({ key: 'retreat', u: ret, src: [{ x: opp.x, y: opp.y }], cost: (d) => Math.max(0, P.retreatDist - d), wExp: P.wExposureRetreat });
    }

    if (!opp && this.search) opts.push({ key: 'search', u: 0.9, src: [this.search], cost: (d) => d, wExp: P.wExposureAttack, mode: 'search' });

    if (world.hill) {
      const h = world.hill, share = ((h.times && h.times[me.id]) || 0) / h.goal, cell = m.cell, core = h.r * 0.6;
      if (!this.hillField || this.hillField.id !== h.id || this.hillField.maze !== m) this.hillField = { id: h.id, maze: m, f: nav.field([{ x: h.x, y: h.y }]) };
      const hf = this.hillField.f, myH = Math.hypot(me.x - h.x, me.y - h.y);
      const oppH = opp ? Math.hypot(opp.x - h.x, opp.y - h.y) : Infinity;
      const base = 3 + 0.5 * Math.max(0, P.attackBias || 0) + 0.8 * share - (opp && opp.shieldT > 0.5 ? 0.8 : 0) - (ammo === 0 ? 0.6 : 0) + (P.hillBias || 0);
      if (opp && ammo > 0 && opp.shieldT <= 0.5 && oppH > h.r && oppH < h.r + 1.8 * cell && myH < h.r) {
        const leash = h.r + 0.6 * cell, st = Math.max(70, Math.min(P.standoff, 120));
        opts.push({ key: 'hilldef' + opp.id, u: base + 0.3, src: [{ x: opp.x, y: opp.y }], cost: (d) => (d > st ? d - st : 0.8 * (st - d)), extra: (x, y) => 3 * Math.max(0, nav.at(hf, x, y) - leash), wExp: P.wExposureAttack * 0.5, mode: 'hill' });
      } else {
        opts.push({ key: 'hill' + h.id, u: base, field: hf, cost: (d) => (d > core ? 3 * (d - core) + 120 : 0), wExp: P.wExposureAttack * 0.3, mode: 'hill' });
      }
    }

    if (!me.weapon) {
      const pr = world.cfg.tankRadius + world.cfg.powerupPickupRadius - 4;
      for (const b of world.powerups) {
        const bc = m.cellOf(b.x, b.y);
        const myD = D[myCell][bc];
        const opD = opp ? D[m.cellOf(opp.x, opp.y)][bc] : 99;
        let u = P.powerupGain * this.boxValue(b.type, opp, oppAmmo) / (1 + myD / 2.5);
        if (myD <= 1) u *= 1.6;
        if (ammo <= Math.ceil(world.cfg.maxBullets * 0.3)) u *= 1.3;
        if (opD < myD * 0.8) u *= 0.35;
        if (opp && oppAmmo > 0) u *= 1 - (P.boxCaution ?? 0.6) * this.routeExposure(world, myCell, bc, opp);
        if (info.pocketSize[bc] && opp && oppAmmo > 1) u *= P.boxPocketMul ?? 0.7;
        opts.push({ key: 'box' + b.id, u, src: [{ x: b.x, y: b.y }], cost: (d) => 2 * d, extra: (x, y) => (Math.hypot(x - b.x, y - b.y) > pr ? 80 : 0), pickup: { x: b.x, y: b.y, r: pr }, wExp: P.wExposurePowerup, mode: 'powerup' });
      }
    }
    if (!opts.length) { this.mode = null; this.goal = null; return; }

    let best = opts[0];
    for (const o of opts) if (o.u > best.u) best = o;
    const cur = opts.find((o) => o.key === this.modeKey);
    if (cur && best !== cur && best.u < cur.u * P.hysteresis + 0.05) best = cur;
    this.modeKey = best.key;
    this.mode = best.mode || best.key;
    this.util = best.u;
    this.ambush = !!best.ambush;
    if (!(best.ambush && this.goal && this.goal.key === 'ambush')) this.goal = { key: best.key, field: best.field || nav.field(best.src), cost: best.cost, extra: best.extra, pickup: best.pickup };
    this.wExposure = best.wExp;
  }

  ambushSpot(world, me, opp, m, D, info) {
    const P = this.P;
    const myCell = m.cellOf(me.x, me.y), oppCell = m.cellOf(opp.x, opp.y);
    const route = m.path(oppCell, myCell);
    if (route.length < 3) return null;
    let best = null, bs = -Infinity;
    for (let c = 0; c < m.nCells; c++) {
      const dm = D[myCell][c];
      if (dm > 3 || info.pocketSize[c] || D[oppCell][c] < 2) continue;
      const p = m.center(c);
      if (segmentClear(opp.x, opp.y, p.x, p.y, world.walls, 2.5)) continue;
      let sees = 0;
      for (let i = 1; i < route.length - 1; i++) {
        const q = m.center(route[i]), dd = D[c][route[i]];
        if (dd >= 1 && dd <= 4 && segmentClear(p.x, p.y, q.x, q.y, world.walls, 2.5)) { sees = 1 + (route.length - i) / route.length; break; }
      }
      if (!sees) continue;
      const sc = 10 * sees - dm + (info.degree[c] >= 3 ? (P.ambushSeen ? 1.5 : 1) : 0) - (P.ambushSeen ? 4 * this.seenBy(world, me, opp, p) : 0);
      if (sc > bs) { bs = sc; best = { x: p.x, y: p.y, c }; }
    }
    return best;
  }

  // Number of other live enemies with a straight line onto point p.
  seenBy(world, me, opp, p) {
    let n = 0;
    for (const t of world.tanks) {
      if (!t.alive || t.id === me.id || t.id === opp.id || (world.teams && world.teams[t.id] === world.teams[me.id])) continue;
      if (Math.hypot(t.x - p.x, t.y - p.y) < 400 && segmentClear(t.x, t.y, p.x, p.y, world.walls, 2.5)) n++;
    }
    return n;
  }

  // A covered cell 2-4 cells from the target: hidden from every enemy, with two or more exits,
  // and a neighbour cell that looks onto the target so the tank can step out and shoot.
  perchSpot(world, me, opp, m, D, info, lo = 2, hi = 4, reach = 6, far = false) {
    const key = (m.cellOf(opp.x, opp.y) * 4096 + m.cellOf(me.x, me.y)) * 16 + hi;
    if (this.perchC && this.perchC.key === key && world.time - this.perchC.t < 0.6) return this.perchC.spot;
    const myCell = m.cellOf(me.x, me.y), oppCell = m.cellOf(opp.x, opp.y);
    let best = null, bs = -Infinity;
    for (let c = 0; c < m.nCells; c++) {
      const dm = D[myCell][c], doo = D[oppCell][c];
      if (dm > reach || doo < lo || doo > hi || info.pocketSize[c] || info.degree[c] < 2) continue;
      const p = m.center(c);
      if (segmentClear(opp.x, opp.y, p.x, p.y, world.walls, 2.5)) continue;
      let peek = 0;
      const cc = c % m.cols, cr = (c / m.cols) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nc = cc + dx, nr = cr + dy;
        if (peek || nc < 0 || nr < 0 || nc >= m.cols || nr >= m.rows || D[c][m.idx(nc, nr)] !== 1) continue;
        const q = m.center(m.idx(nc, nr));
        if (segmentClear(q.x, q.y, opp.x, opp.y, world.walls, 2.5)) peek = 1;
      }
      const sc = 3 * peek - 0.6 * dm - (far ? -0.8 * doo : Math.abs(doo - 3)) + (info.degree[c] >= 3 ? 1.5 : 0) - 3 * this.seenBy(world, me, opp, p);
      if (sc > bs) { bs = sc; best = { x: p.x, y: p.y, c }; }
    }
    this.perchC = { key, t: world.time, spot: best };
    return best;
  }

  escapeCells(m, info, D, myCell, oppCell) {
    const P = this.P, want = P.retreatDist / m.cell, out = [];
    for (let c = 0; c < m.cols * m.rows; c++) {
      if (info.pocketSize[c] || info.degree[c] < 3) continue;
      const dm = D[myCell][c], dop = D[oppCell][c];
      if (dop < 2 || dm >= dop) continue;
      const p = m.center(c);
      out.push({ x: p.x, y: p.y, c: m.cell * (1.5 * Math.max(0, want - dop) + 0.4 * dm) });
    }
    return out;
  }

  boxValue(type, opp, oppAmmo) {
    const P = this.P, V = P.powerupValues || POWERUP_VALUE;
    let v = V[type] ?? 0.5;
    if (type === 'shield' && opp && (opp.weapon || oppAmmo >= 3)) v *= P.shieldUrgency ?? 1;
    return v;
  }

  routeExposure(world, from, to, opp) {
    const m = world.maze, path = m.path(from, to);
    let seen = 0;
    for (const c of path) {
      const p = m.center(c);
      if (segmentClear(opp.x, opp.y, p.x, p.y, world.walls, 2.5)) seen++;
    }
    return seen / path.length;
  }
}
