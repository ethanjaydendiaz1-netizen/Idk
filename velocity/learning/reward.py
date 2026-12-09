"""Reward engineering with explicit anti-hacking structure.

Design rules (each has a test in tests/test_reward.py):
  1. Progress is paid only for NEW maximum route progress, so oscillating or circling cannot farm reward.
  2. Progress is capped at the arc-length of the next unpassed gate, so cuts/teleport-like jumps in the
     nearest-point projection cannot be paid for until the gate rule is actually satisfied.
  3. Per-step progress is capped at 1.5x the physically possible advance.
  4. A time cost every tick means standing still always scores negative.
  5. Terminal bonus scales with actual completion time; reward is a TRAINING SIGNAL, never a result.
"""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np


@dataclass
class RewardConfig:
    w_progress: float = 1.0 / 10.0     # per metre of new progress
    w_time: float = 0.2                # per second
    w_hit: float = 1.0                 # per wall hit tick
    w_wall: float = 0.1                # per m/s lost to walls
    w_air: float = 0.3                 # per second airborne (airtime tax; user policy: avoid unless worth it)
    w_fall: float = 50.0
    finish_bonus: float = 100.0
    vmax: float = 100.0


class RewardShaper:
    def __init__(self, route, gate_s, cfg: RewardConfig | None = None, ref_time: float = 60.0):
        self.route, self.gate_s, self.cfg, self.ref_time = route, np.asarray(gate_s, float), cfg or RewardConfig(), ref_time
        self.reset()

    def reset(self):
        self.s_max, self.last_hits, self.last_wall = 0.0, 0, 0.0

    def step(self, s_now, gates_passed, hits, wall_loss, air, fell, finished, t, dt):
        c = self.cfg
        cap = self.gate_s[min(gates_passed, len(self.gate_s) - 1)] if gates_passed < len(self.gate_s) else self.route.length
        s_eff = min(s_now, cap)
        gain = min(max(0.0, s_eff - self.s_max), 1.5 * c.vmax * dt)
        self.s_max += gain
        r = c.w_progress * gain - c.w_time * dt
        r -= c.w_hit * (hits - self.last_hits) + c.w_wall * (wall_loss - self.last_wall)
        r -= c.w_air * dt * float(air)
        self.last_hits, self.last_wall = hits, wall_loss
        if fell:
            r -= c.w_fall
        if finished:
            r += c.finish_bonus * min(2.0, self.ref_time / max(t, 1e-3))
        return float(r)
