"""Hand-written stuck recovery for learned policies (NOT learned, and NOT verified in-game).

Why it exists: on held-out procedural tracks the v2 digital policy's only failure mode was a car at 0 m/s with its nose
in a wall at a tight corner (runs/nn2/bench_A). Nothing in the action space gets it out unless the vehicle can reverse.
In TMNF holding the brake key at standstill reverses; the simulator models that only when VehicleParams.reverse_a > 0
(a hypothesis about the real car, to be checked with real logs).

Rule, per car, at the decision rate: if |speed| < stuck_speed for stuck_s seconds (after warmup_s), hold
brake (= reverse) for reverse_s seconds while steering so the reversing car's nose swings toward the route heading
(when reversing, steering left yaws the car right), then hand control back to the policy.
"""
from __future__ import annotations

import numpy as np


class Recovery:
    def __init__(self, n, dt, stuck_speed=1.0, stuck_s=0.6, reverse_s=1.0, warmup_s=1.0):
        self.dt, self.stuck_speed, self.stuck_s, self.reverse_s, self.warmup_s = dt, stuck_speed, stuck_s, reverse_s, warmup_s
        self.slow, self.rev, self.t = np.zeros(n), np.zeros(n), 0.0
        self.count = np.zeros(n, int)

    def apply(self, cmd, u, herr):
        """cmd (n, 2) applied (steer, pedal); u (n,) forward speed; herr (n,) route heading minus car heading (rad).
        Returns (cmd_out, active_mask). Call once per decision."""
        self.t += self.dt
        slow = (np.abs(u) < self.stuck_speed) & (self.rev <= 0) & (self.t > self.warmup_s)
        self.slow = np.where(slow, self.slow + self.dt, 0.0)
        start = self.slow >= self.stuck_s
        self.rev = np.where(start, self.reverse_s, self.rev)
        self.slow = np.where(start, 0.0, self.slow)
        self.count += start
        on = self.rev > 0
        self.rev = np.maximum(self.rev - self.dt, 0.0)
        if not on.any():
            return cmd, on
        out = np.array(cmd, float, copy=True)
        e = np.arctan2(np.sin(herr), np.cos(herr))
        out[on, 0] = np.where(e[on] >= 0, -1.0, 1.0)
        out[on, 1] = -1.0
        return out, on
