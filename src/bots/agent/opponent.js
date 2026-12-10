// Opponent motion model: the opponent's future is a set of hypotheses (one per
// constant control: drive × turn), rolled out with the true tank kinematics and
// wall collision. The control inferred from its last observed motion gets half
// of the probability mass; the other eight share the rest. A shot is "good"
// when it covers much of that mass, i.e. it is hard to dodge.
import { resolveCircleWalls, angleWrap } from '../../sim/geometry.js';

export const CONTROLS = [];
for (const d of [1, 0, -1]) for (const t of [0, 1, -1]) CONTROLS.push([d, t]);

export class OpponentModel {
  constructor() { this.prev = new Map(); }

  // Infer {drive, turn} from two consecutive observations.
  infer(world, t) {
    const cfg = world.cfg;
    const p = this.prev.get(t.id);
    let drive = 0, turn = 0;
    if (p && p.tick === world.tick - 1) {
      const da = angleWrap(t.a - p.a);
      if (Math.abs(da) > cfg.tankTurnRate * cfg.dt * 0.5) turn = Math.sign(da);
      const along = Math.cos(t.a) * (t.x - p.x) + Math.sin(t.a) * (t.y - p.y);
      if (Math.abs(along) > cfg.tankReverseSpeed * cfg.dt * 0.4) drive = Math.sign(along);
    }
    this.prev.set(t.id, { x: t.x, y: t.y, a: t.a, tick: world.tick });
    return { drive, turn };
  }

  // Roll out every control hypothesis for `ticks` ticks.
  hypotheses(world, t, ticks, inferred, localWalls) {
    const cfg = world.cfg, dt = cfg.dt, R = cfg.tankRadius;
    const out = [];
    const frozen = Math.ceil(t.frozenT / dt);
    let wSum = 0;
    for (const [d, tr] of CONTROLS) {
      const xs = new Float32Array(ticks + 1), ys = new Float32Array(ticks + 1);
      const s = { x: t.x, y: t.y };
      let a = t.a;
      xs[0] = s.x; ys[0] = s.y;
      const sp = d > 0 ? cfg.tankSpeed : d < 0 ? -cfg.tankReverseSpeed : 0;
      for (let k = 1; k <= ticks; k++) {
        if (k > frozen) {
          a += tr * cfg.tankTurnRate * dt;
          s.x += Math.cos(a) * sp * dt; s.y += Math.sin(a) * sp * dt;
          resolveCircleWalls(s, R, localWalls);
        }
        xs[k] = s.x; ys[k] = s.y;
      }
      const w = (d === inferred.drive && tr === inferred.turn) ? 0.5 : 0.5 / 8;
      wSum += w;
      out.push({ xs, ys, w, control: [d, tr] });
    }
    for (const h of out) h.w /= wSum;
    return out;
  }
}
