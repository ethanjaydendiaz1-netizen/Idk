// Utility-based tactical layer with hysteresis. Each update scores the
// available goals and turns the winner into a distance field + weights for the
// motion planner. Goals:
//   attack   – close to a standoff distance and line up shots,
//   ambush   – vs. an opponent that is coming for us: hold an unexposed spot,
//              pre-aim where it will appear, fire as it emerges,
//   trap     – opponent inside a one-exit pocket: take the pocket's mouth and
//              cover it (the shot planner's joint coverage spreads the shots),
//   retreat  – no ammo, or opponent shielded / holding a deadly weapon,
//   powerup  – go for a box when worth it (value, distance, race, exposure).
// "Pressure" rises when nothing happens for a while, making the agent bolder
// so that a camping opponent cannot run the clock out.
import { MazeInfo } from './mazeinfo.js';
import { segmentClear } from '../../sim/geometry.js';

// How much each power-up is worth to us (see docs/ARCHITECTURE.md §E).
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
    // Endgame (two tanks left): patience runs out fast, so a duel never
    // stalls into two tanks dancing around their own shells.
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

      // attack
      let att = 1.0 + 0.6 * pressure + (P.attackBias || 0);
      if (me.weapon && me.weapon.type !== 'shield' && me.weapon.type !== 'mine') {
        att += Math.max(P.armedAttack || 0, 0.5);
        if (me.weapon.type === 'shotgun' || me.weapon.type === 'gatling') att += 0.6;
      }
      if (oppAmmo === 0) att += 0.5;
      if (ammo === 0) att -= 0.8;
      if (me.shieldT > 1) att += 0.8;
      if (oppShielded) att -= 1.5;
      let standoff = Math.max(P.minStandoff || 0, P.standoff * (1 - 0.45 * pressure));
      if (me.weapon && me.weapon.type === 'shotgun') standoff = 50;
      if (me.shieldT > 1) standoff = 30;
      opts.push({ key: 'attack', u: att, src: [{ x: opp.x, y: opp.y }], cost: (d) => (d > standoff ? d - standoff : (P.tooCloseCost ?? 0.6) * (standoff - d)), wExp: P.wExposureAttack * (1 - 0.5 * pressure) });

      // ambush: opponent is coming; we have ammo; we are not in a trap
      if ((chaser || P.alwaysAmbush) && ammo >= 3 && !info.pocketSize[myCell] && dCells >= 2 && !oppShielded) {
        const u = 1.15 + ((oppProfile && oppProfile.pursue) || 0) * 0.5 - 0.8 * pressure + (P.ambushBias || 0);
        opts.push({ key: 'ambush', u, src: [{ x: me.x, y: me.y }], cost: (d) => 0.5 * d, wExp: P.wExposureRetreat, ambush: true });
      }

      // trap: opponent inside a small pocket, we are outside it
      const ps = info.pocketSize[oppCell];
      if (ps && ps <= P.trapMaxPocket && ammo >= 2 && !oppShielded) {
        const mouth = info.pocketMouth[oppCell];
        const inSame = info.pocketSize[myCell] && info.pocketMouth[myCell] === mouth;
        if (!inSame) {
          const c = m.center(mouth);
          opts.push({ key: 'trap' + mouth, u: 1.25 + 0.3 / ps + (P.trapBias || 0), src: [c], cost: (d) => d, wExp: P.wExposureAttack, mode: 'trap' });
        }
      }

      // retreat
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

    // power-ups: value × safety / distance, losing races is not worth it
    if (!me.weapon) {
      const pr = world.cfg.tankRadius + world.cfg.powerupPickupRadius - 4;
      for (const b of world.powerups) {
        const bc = m.cellOf(b.x, b.y);
        const myD = D[myCell][bc];
        const opD = opp ? D[m.cellOf(opp.x, opp.y)][bc] : 99;
        let u = P.powerupGain * this.boxValue(b.type, opp, oppAmmo) / (1 + myD / 2.5);
        if (myD <= 1) u *= 1.6;                          // right next to us: grab it
        if (ammo <= Math.ceil(world.cfg.maxBullets * 0.3)) u *= 1.3; // low on shells: a weapon is worth more
        if (opD < myD * 0.8) u *= 0.35;                 // we would lose the race
        if (opp && oppAmmo > 0) u *= 1 - (P.boxCaution ?? 0.6) * this.routeExposure(world, myCell, bc, opp);
        if (info.pocketSize[bc] && opp && oppAmmo > 1) u *= P.boxPocketMul ?? 0.7; // box inside a dead end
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
    // Fields are rebuilt each update because the targets move.
    if (!(best.ambush && this.goal && this.goal.key === 'ambush')) this.goal = { key: best.key, field: best.field || nav.field(best.src), cost: best.cost, extra: best.extra, pickup: best.pickup };
    this.wExposure = best.wExp;
  }

  // Where to fall back to: junctions (3+ exits) outside every dead-end
  // pocket that we reach before the opponent can. Farther from the opponent
  // is better, but a junction always leaves a way out, so the agent backs
  // off without ever retreating into a corner.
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

  // Worth of a power-up for us right now. A style may bring its own table;
  // a shield is worth more while the opponent is armed and dangerous.
  boxValue(type, opp, oppAmmo) {
    const P = this.P, V = P.powerupValues || POWERUP_VALUE;
    let v = V[type] ?? 0.5;
    if (type === 'shield' && opp && (opp.weapon || oppAmmo >= 3)) v *= P.shieldUrgency ?? 1;
    return v;
  }

  // Fraction of the maze route to a cell that the opponent can see.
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
