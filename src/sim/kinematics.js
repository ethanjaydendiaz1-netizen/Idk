export function nextSpeed(cfg, sp, drive) {
  const target = drive > 0 ? cfg.tankSpeed : drive < 0 ? -cfg.tankReverseSpeed : 0;
  const acc = cfg.tankAccel;
  if (!acc) return target;
  const dv = target - sp;
  if (dv === 0) return sp;
  const speedingUp = sp === 0 ? true : Math.sign(dv) === Math.sign(sp);
  const rate = (speedingUp ? acc : cfg.tankBrake || acc) * cfg.dt;
  return Math.abs(dv) <= rate ? target : sp + Math.sign(dv) * rate;
}

