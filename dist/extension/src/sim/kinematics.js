// Tank speed model shared by the simulator and every planner, so that the
// AIs predict their own motion (and their opponents') exactly.
// Without tankAccel (the default, as in the original game) the tank starts
// and stops instantly. With it ("momentum" rules) the speed ramps toward the
// commanded value at tankAccel and drops (braking, or reversing) at tankBrake.
export function nextSpeed(cfg, sp, drive) {
  const target = drive > 0 ? cfg.tankSpeed : drive < 0 ? -cfg.tankReverseSpeed : 0;
  const acc = cfg.tankAccel;
  if (!acc) return target;
  const dv = target - sp;
  if (dv === 0) return sp;
  // speeding up in the current direction uses the engine; anything that
  // reduces speed or reverses it uses the brakes
  const speedingUp = sp === 0 ? true : Math.sign(dv) === Math.sign(sp);
  const rate = (speedingUp ? acc : cfg.tankBrake || acc) * cfg.dt;
  return Math.abs(dv) <= rate ? target : sp + Math.sign(dv) * rate;
}

// Distance needed to stop from speed sp.
export function stopDistance(cfg, sp) {
  if (!cfg.tankAccel) return 0;
  const b = cfg.tankBrake || cfg.tankAccel;
  return (sp * sp) / (2 * b);
}
