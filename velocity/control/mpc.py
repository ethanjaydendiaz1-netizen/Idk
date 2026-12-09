"""Model-predictive controller: cross-entropy method over control sequences, evaluated with the vectorised physics model.

At each decision it simulates K candidate futures (position, speed, collisions, airtime, landing) and applies the first
action of the best plan. With a real game, `vp` is the CALIBRATED model and the planner should be gated by
physics.calibration.ModelMonitor.trust(): when the model is not trusted, fall back to the line follower.
"""
from __future__ import annotations
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..sim.world import World
from ..track.route import Route


class MPCPlanner:
    def __init__(self, world: World, route: Route, vp: VehicleParams, horizon_knots=12, hold=5, K=48, iters=3, elite=8,
                 dt=0.02, air_weight=40.0, seed=0):
        self.w, self.route, self.vp = world, route, vp
        self.n, self.hold, self.K, self.iters, self.elite, self.dt, self.air_w = horizon_knots, hold, K, iters, elite, dt, air_weight
        self.rng = np.random.default_rng(seed)
        self.mean = np.zeros((self.n, 2)); self.mean[:, 1] = 0.8

    def _cost(self, snap, U):
        sim = BatchSim.from_snapshot(self.w, self.vp, snap, repeat=len(U), dt=self.dt)
        h0, a0 = sim.hits.copy(), sim.airtime.copy()
        for k in range(self.n):
            st, th = U[:, k, 0], U[:, k, 1]
            for _ in range(self.hold):
                sim.step(st, np.maximum(th, 0), np.maximum(-th, 0))
        s_end = self.route.progress(sim.x, sim.y)
        return (-s_end - 0.5 * sim.u + 8.0 * (sim.hits - h0) + 200.0 * sim.fell + self.air_w * (sim.airtime - a0)
                + 0.3 * sim.wall_loss)

    def plan(self, snap):
        mean, std = self.mean.copy(), np.tile([0.5, 0.6], (self.n, 1))
        for _ in range(self.iters):
            U = np.clip(mean + std * self.rng.standard_normal((self.K, self.n, 2)), -1, 1)
            U[0] = np.clip(mean, -1, 1)
            c = self._cost(snap, U)
            el = U[np.argsort(c)[: self.elite]]
            mean, std = el.mean(0), el.std(0) + 0.05
        self.mean = np.vstack([mean[1:], mean[-1:]])
        a = mean[0]
        return float(a[0]), float(max(a[1], 0)), float(max(-a[1], 0))


def drive(world, route, vp, seconds=10.0, dt=0.02, **kw):
    """Closed-loop MPC drive on a single car; returns (final route progress, finished, time, fell)."""
    plan = MPCPlanner(world, route, vp, dt=dt, **kw)
    sim = BatchSim(world, vp, 1, dt, seconds + 1)
    steps = int(seconds / dt)
    for i in range(steps):
        if not sim.active.any():
            break
        if i % plan.hold == 0:
            a = plan.plan(sim.snapshot())
        sim.step(np.array([a[0]]), np.array([a[1]]), np.array([a[2]]))
    return float(route.progress(sim.x, sim.y)[0]), bool(sim.finished[0]), float(sim.t[0]), bool(sim.fell[0])
