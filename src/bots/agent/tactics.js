// Utility-based tactical layer with hysteresis. Picks a goal (attack at a
// standoff distance, retreat, collect a power-up) and turns it into a
// distance field plus weights for the motion planner.

const POWERUP_VALUE = { laser: 1.0, shotgun: 0.8, shield: 0.7, homing: 0.55, double: 0.6 };

export class Tactics {
  constructor(params) {
    this.P = params;
    this.mode = null; this.modeKey = null; this.util = 0;
    this.goal = null; this.nextUpdate = 0; this.lastFieldKey = null;
  }

  update(world, me, opp, nav, ammo, oppAmmo) {
    const P = this.P, cfg = world.cfg, m = world.maze, D = m.cellDist();
    const myCell = m.cellOf(me.x, me.y);
    const opts = [];
    if (opp) {
      const oppShielded = opp.shieldT > 0.5;
      const dangerousWeapon = opp.weapon && ['laser', 'shotgun', 'homing'].includes(opp.weapon.type);
      let att = 1.0;
      if (oppAmmo === 0) att += 0.5;
      if (ammo === 0) att -= 0.8;
      if (me.shieldT > 1) att += 0.8;
      if (oppShielded) att -= 1.5;
      let standoff = P.standoff;
      if (me.weapon && me.weapon.type === 'shotgun') standoff = 50;
      if (me.shieldT > 1) standoff = 40;
      opts.push({ key: 'attack', u: att, src: { x: opp.x, y: opp.y }, cost: (d) => (d > standoff ? d - standoff : 0.6 * (standoff - d)), wExp: P.wExposureAttack });
      let ret = 0.3 + (ammo === 0 && oppAmmo > 0 ? 1.0 : 0) + (oppShielded ? 1.6 : 0) + (dangerousWeapon ? 0.5 : 0);
      opts.push({ key: 'retreat', u: ret, src: { x: opp.x, y: opp.y }, cost: (d) => Math.max(0, P.retreatDist - d), wExp: P.wExposureRetreat });
    }
    if (!me.weapon) {
      for (const b of world.powerups) {
        const myD = D[myCell][m.cellOf(b.x, b.y)];
        const opD = opp ? D[m.cellOf(opp.x, opp.y)][m.cellOf(b.x, b.y)] : 99;
        let u = P.powerupGain * (POWERUP_VALUE[b.type] ?? 0.5) / (1 + myD / 2.5);
        if (opD < myD * 0.8) u *= 0.35;
        opts.push({ key: 'box' + b.id, u, src: { x: b.x, y: b.y }, cost: (d) => d, wExp: P.wExposurePowerup });
      }
    }
    if (!opts.length) { this.mode = null; return; }
    let best = opts[0];
    for (const o of opts) if (o.u > best.u) best = o;
    const cur = opts.find((o) => o.key === this.modeKey);
    if (cur && best !== cur && best.u < cur.u * P.hysteresis + 0.05) best = cur;
    this.modeKey = best.key; this.mode = best.key.startsWith('box') ? 'powerup' : best.key; this.util = best.u;
    // Distance field from the goal's source; rebuilt on every update since the
    // opponent moves.
    this.goal = { field: nav.field([best.src]), cost: best.cost };
    this.wExposure = best.wExp;
  }
}
