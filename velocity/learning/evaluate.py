"""Scenario-based evaluation. Completion time is the primary metric; fitness adds only a small,
explicit airtime tax and a robustness term, and never rewards anything for unfinished runs."""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..sim.world import World
from ..control.line_policy import LinePolicy, LineParamSpace
from ..track.route import Route

DNF_BASE = 300.0


@dataclass
class Scenarios:
    dpos: np.ndarray
    dpsi: np.ndarray
    du: np.ndarray
    seeds: tuple

    @classmethod
    def make(cls, S=4, seed=0, pos_jit=0.8, head_jit=0.03, speed_jit=2.0):
        rng = np.random.default_rng(seed)
        dpos, dpsi, du = rng.uniform(-pos_jit, pos_jit, S), rng.uniform(-head_jit, head_jit, S), rng.uniform(0, speed_jit, S)
        dpos[0] = dpsi[0] = du[0] = 0.0       # scenario 0 is always the nominal standing start
        return cls(dpos, dpsi, du, (seed, S))

    def __len__(self):
        return len(self.dpos)


@dataclass
class EvalResult:
    time: np.ndarray        # (N, S) inf if DNF
    finished: np.ndarray
    fell: np.ndarray
    air: np.ndarray
    hits: np.ndarray
    wall_loss: np.ndarray
    remaining: np.ndarray
    gates: np.ndarray
    splits: np.ndarray | None = None      # (N, S, G) gate-crossing times
    vsplits: np.ndarray | None = None     # (N, S, B) time at which route progress passed each boundary

    def fitness(self, airtime_weight=0.15, robust_k=0.4, hit_pen=0.03):
        t = np.where(self.finished, self.time + airtime_weight * self.air + hit_pen * self.hits, DNF_BASE + self.remaining)
        return t.mean(1) + robust_k * t.std(1)


class RouteEvaluator:
    def __init__(self, world: World, route: Route, vp: VehicleParams, space: LineParamSpace, scen: Scenarios,
                 dt=0.02, t_max=90.0, airtime_weight=0.15, robust_k=0.4):
        self.world, self.route, self.vp, self.space, self.scen = world, route, vp, space, scen
        self.dt, self.t_max, self.airtime_weight, self.robust_k = dt, t_max, airtime_weight, robust_k
        self.policy = LinePolicy(world, route, vp, space)
        self.evals = 0

    def detailed(self, Z) -> EvalResult:
        Z = np.atleast_2d(Z)
        N, S = len(Z), len(self.scen)
        B = N * S
        self.policy.prepare(Z, repeat=S)
        sim = BatchSim(self.world, self.vp, B, self.dt, self.t_max)
        x0, y0, h0 = self.world.start
        dp, dpsi, du = np.tile(self.scen.dpos, N), np.tile(self.scen.dpsi, N), np.tile(self.scen.du, N)
        sim.reset(x=x0 - np.sin(h0) * dp, y=y0 + np.cos(h0) * dp, psi=h0 + dpsi, u=du)
        while sim.active.any():
            sim.step(*self.policy.act(sim))
        self.evals += B
        rs = lambda a: a.reshape(N, S)
        return EvalResult(rs(np.where(sim.finished, sim.t_finish, np.inf)), rs(sim.finished), rs(sim.fell),
                          rs(sim.airtime), rs(sim.hits), rs(sim.wall_loss), rs(sim.next_gate_distance()),
                          rs(sim.gates_passed), splits=sim.gate_t.reshape(N, S, -1))

    def __call__(self, Z):
        return self.detailed(Z).fitness(self.airtime_weight, self.robust_k)


def optimize_route(world, route, vp, scen, z0=None, generations=40, popsize=14, sigma0=0.22, seed=0,
                   dt=0.02, airtime_weight=0.15, space=None, verbose=False):
    from .cmaes import minimize
    space = space or LineParamSpace(route)
    ev = RouteEvaluator(world, route, vp, space, scen, dt=dt, airtime_weight=airtime_weight)
    z0 = space.default() if z0 is None else z0
    cb = (lambda g, es, f: print(f"  gen {g:3d} best {es.best_f:7.3f}  sigma {es.sigma:.3f}")) if verbose else None
    z, f, hist = minimize(ev, z0, sigma0, popsize, generations, seed, callback=cb)
    return z, f, hist, space, ev


def optimize_masked(world, route, vp, scen, z0, free, generations=15, popsize=12, sigma0=0.15, seed=0, dt=0.02,
                    airtime_weight=0.15, space=None):
    """CMA-ES warm-started at z0 that may only change the parameters flagged in `free` (a targeted research experiment)."""
    from .cmaes import minimize
    space = space or LineParamSpace(route)
    ev = RouteEvaluator(world, route, vp, space, scen, dt=dt, airtime_weight=airtime_weight)
    z0 = np.asarray(z0, float)
    free = np.asarray(free, bool)

    def fn(X):
        Z = np.tile(z0, (len(X), 1)); Z[:, free] = X[:, free]
        return ev(Z)
    x, f, hist = minimize(fn, z0, sigma0, popsize, generations, seed)
    z = z0.copy(); z[free] = x[free]
    return z, f, hist, space


class SectionedEvaluator(RouteEvaluator):
    """Evaluates policies that use a different parameter vector per route section (hybrids, transplants, specialists)."""

    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        from ..control.sectioned import SectionedLinePolicy
        self.policy = SectionedLinePolicy(self.world, self.route, self.vp, self.space)

    def detailed_sections(self, Zs, bounds, split_s=None, blend=30.0) -> EvalResult:
        Zs = np.asarray(Zs, float)
        if Zs.ndim == 2:
            Zs = Zs[:, None, :]
        N, S = len(Zs), len(self.scen)
        B = N * S
        self.policy.prepare_sections(Zs, bounds, repeat=S, blend=blend)
        sim = BatchSim(self.world, self.vp, B, self.dt, self.t_max)
        x0, y0, h0 = self.world.start
        dp, dpsi, du = np.tile(self.scen.dpos, N), np.tile(self.scen.dpsi, N), np.tile(self.scen.du, N)
        sim.reset(x=x0 - np.sin(h0) * dp, y=y0 + np.cos(h0) * dp, psi=h0 + dpsi, u=du)
        sp = np.asarray(split_s if split_s is not None else [], float)
        vt = np.full((B, len(sp)), np.inf)
        while sim.active.any():
            sim.step(*self.policy.act(sim))
            if len(sp):
                hit = (self.policy.progress_s()[:, None] >= sp[None]) & np.isinf(vt)
                vt[hit] = np.broadcast_to(sim.t[:, None], vt.shape)[hit]
        self.evals += B
        rs = lambda a: a.reshape(N, S)
        return EvalResult(rs(np.where(sim.finished, sim.t_finish, np.inf)), rs(sim.finished), rs(sim.fell), rs(sim.airtime), rs(sim.hits),
                          rs(sim.wall_loss), rs(sim.next_gate_distance()), rs(sim.gates_passed), splits=sim.gate_t.reshape(N, S, -1),
                          vsplits=vt.reshape(N, S, -1))
