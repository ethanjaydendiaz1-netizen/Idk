"""Optimisation engine: segment-by-segment input bruteforce on a DETERMINISTIC game (TMNF through TMInterface), in the spirit
of TMInterface's bruteforce mode: start from a driven lap's exact inputs, mutate inputs inside one checkpoint segment at a
time, replay the REST OF THE LAP from that segment's start state, and keep a change only if the whole lap gets faster.

Why whole-lap evaluation: a faster segment that leaves the car slower or badly placed can lose more later. Because the
game is deterministic, an accepted change is a real improvement of THAT input sequence (in the simulator here; in TMNF it
would have to be replayed through TMInterface to count). It is not a policy: it does not transfer to other maps, other start
states, or to TM2020 (not deterministic, no rewind).

Mutation operators on 2-channel commands (steer, throttle; digital values -1/0/1 or analog):
  * set steer to a random value for 1..max_len ticks
  * set throttle (gas 1 / coast 0 / brake -1) for 1..max_len ticks
  * shift an input change by a few ticks (moves a brake release / turn-in point)
Glitchless: inputs only; the simulator has no bugs to exploit, and nothing here looks for them.
"""
from __future__ import annotations
from dataclasses import dataclass, field
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..learning.nn2 import to_controls2


def playback(world, vp: VehicleParams, snap: dict, actions: np.ndarray, dt: float, t_max: float = 120.0):
    """actions: (K, T, 2) open-loop commands from the snapshot on. Returns (finish time (K,) inf if not finished, sim)."""
    K, T, _ = actions.shape
    sim = BatchSim.from_snapshot(world, vp, snap, repeat=K, dt=dt, t_max=t_max)
    for t in range(T):
        if not sim.active.any():
            break
        st, ga, br = to_controls2(actions[:, t])
        sim.step(st, ga, br)
    return np.where(sim.finished, sim.t_finish, np.inf), sim


def snapshot_at(world, vp, start_snap, actions: np.ndarray, tick: int, dt: float):
    """State after replaying actions[:tick] from the start snapshot (deterministic)."""
    sim = BatchSim.from_snapshot(world, vp, start_snap, repeat=1, dt=dt, t_max=1e9)
    for t in range(tick):
        st, ga, br = to_controls2(actions[None, t])
        sim.step(st, ga, br)
    return sim.snapshot(), sim.gate_t.copy()


@dataclass
class BruteforceResult:
    start_time: float
    best_time: float
    accepted: list = field(default_factory=list)     # (segment, iteration, old, new)
    per_segment_gain: dict = field(default_factory=dict)
    evaluations: int = 0
    actions: np.ndarray | None = None

    def to_dict(self):
        return {"start_time": self.start_time, "best_time": self.best_time, "gain_s": self.start_time - self.best_time,
                "accepted": self.accepted, "per_segment_gain": self.per_segment_gain, "evaluations": self.evaluations,
                "environment": "sim (deterministic); a TMNF result needs replay through TMInterface"}


def _mutate(rng, A, lo, hi, digital, max_len):
    A = A.copy()
    T = len(A)
    for _ in range(rng.integers(1, 4)):
        op = rng.integers(3)
        t0 = int(rng.integers(lo, max(lo + 1, hi)))
        L = int(rng.integers(1, max_len + 1))
        t1 = min(T, t0 + L)
        if op == 0:
            A[t0:t1, 0] = rng.choice([-1.0, 0.0, 1.0]) if digital else np.clip(A[t0:t1, 0] + rng.normal(0, 0.4), -1, 1)
        elif op == 1:
            A[t0:t1, 1] = rng.choice([-1.0, 0.0, 1.0]) if digital else np.clip(A[t0:t1, 1] + rng.normal(0, 0.5), -1, 1)
        else:
            ch = int(rng.integers(2)); k = int(rng.integers(-4, 5))
            if k:
                seg = A[t0:t1, ch].copy()
                a, b = max(lo, t0 + k), min(T, t1 + k)
                if b > a:
                    A[a:b, ch] = seg[:b - a]
    return A


def bruteforce(world, vp: VehicleParams, start_snap: dict, actions: np.ndarray, dt: float, iters_per_segment=30, K=32,
               digital=True, max_len=12, seed=0, log=None, t_max=120.0) -> BruteforceResult:
    """actions: (T, 2) inputs of a FINISHED lap from start_snap. Segments = between consecutive checkpoint crossings."""
    rng = np.random.default_rng(seed)
    A = np.array(actions, float)
    pad = int(round(5.0 / dt))                       # room for laps that get slower mid-search
    A = np.concatenate([A, np.repeat(A[-1:], pad, 0)])
    t_best, sim0 = playback(world, vp, start_snap, A[None], dt, t_max)
    t_best = float(t_best[0])
    if not np.isfinite(t_best):
        raise ValueError("the given inputs do not finish the lap")
    res = BruteforceResult(t_best, t_best, actions=None)
    gate_ticks = [0] + [int(round(t / dt)) for t in sim0.gate_t[0] if np.isfinite(t)]
    for seg in range(len(gate_ticks) - 1):
        lo, hi = gate_ticks[seg], gate_ticks[seg + 1]
        snap, _ = snapshot_at(world, vp, start_snap, A, lo, dt)
        before = t_best
        for it in range(iters_per_segment):
            C = np.stack([_mutate(rng, A, lo, hi, digital, max_len) for _ in range(K)])
            t, _ = playback(world, vp, snap, C[:, lo:], dt, t_max)
            # the snapshot carries the race clock: finish times are already absolute
            res.evaluations += K
            j = int(np.argmin(t))
            if t[j] < t_best - 1e-9:
                res.accepted.append((seg, it, t_best, float(t[j])))
                A, t_best = C[j], float(t[j])
        res.per_segment_gain[seg] = before - t_best
        if log:
            log(f"segment {seg}: {before:.3f}s -> {t_best:.3f}s")
        # gate ticks after this segment may have moved: recompute from the new inputs
        _, simn = playback(world, vp, start_snap, A[None], dt, t_max)
        gate_ticks = [0] + [int(round(t / dt)) for t in simn.gate_t[0] if np.isfinite(t)]
    res.best_time, res.actions = t_best, A
    return res
