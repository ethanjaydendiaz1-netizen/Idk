"""Multiple competing driving policies. Each preset restricts/biases the same parametric policy family, so they can be
compared under identical conditions and their strengths combined."""
from __future__ import annotations
from dataclasses import dataclass, field
import numpy as np
from .cmaes import minimize
from .evaluate import RouteEvaluator, Scenarios, DNF_BASE
from ..control.line_policy import LineParamSpace


@dataclass
class Preset:
    name: str
    tail: dict = field(default_factory=dict)          # default tail values
    bounds: dict = field(default_factory=dict)        # tail name -> (lo, hi)
    free_tail: tuple = LineParamSpace.TAIL            # which tail params the search may change
    free_offsets: bool = True
    sigma0: float = 0.22
    airtime_weight: float = 0.15
    robust_k: float = 0.4
    hit_pen: float = 0.03


PRESETS = {
    "conservative": Preset("conservative", {"g_scale": 0.65, "brake_scale": 0.6}, {"g_scale": (0.55, 0.8), "brake_scale": (0.5, 0.75)}, robust_k=1.0, hit_pen=0.2),
    "aggressive": Preset("aggressive", {"g_scale": 1.05, "brake_scale": 0.95}, {"g_scale": (0.95, 1.2), "brake_scale": (0.85, 1.0)}, robust_k=0.1, hit_pen=0.0),
    "momentum": Preset("momentum", {"g_scale": 0.9}, {}, hit_pen=0.5),
    "cornering": Preset("cornering", {}, {}, free_tail=("g_scale", "brake_scale")),
    "jump_specialist": Preset("jump_specialist", {}, {}, free_tail=("v_jump", "airbrake", "ld0"), free_offsets=True, airtime_weight=0.3),
    "experimental": Preset("experimental", {}, {"g_scale": (0.4, 1.3), "ld0": (2.0, 20.0)}, sigma0=0.35),
}


def make_space(route, preset: Preset) -> LineParamSpace:
    sp = LineParamSpace(route)
    for k, (lo, hi) in preset.bounds.items():
        i = sp.K + list(sp.TAIL).index(k)
        sp.lo[i], sp.hi[i] = lo, hi
    return sp


def optimize_preset(world, route, vp, scen, preset: Preset, generations=20, popsize=12, seed=0, dt=0.02, z_init=None, verbose=False):
    sp = make_space(route, preset)
    z0 = sp.default(**preset.tail) if z_init is None else np.array(z_init)
    free = np.zeros(sp.D, bool)
    free[: sp.K] = preset.free_offsets
    for k in preset.free_tail:
        free[sp.K + list(sp.TAIL).index(k)] = True
    ev = RouteEvaluator(world, route, vp, sp, scen, dt=dt, airtime_weight=preset.airtime_weight, robust_k=preset.robust_k)

    def fn(X):
        Z = np.tile(z0, (len(X), 1))
        Z[:, free] = X[:, free]
        res = ev.detailed(Z)
        return res.fitness(preset.airtime_weight, preset.robust_k, preset.hit_pen)
    x, f, hist = minimize(fn, z0, preset.sigma0, popsize, generations, seed)
    z = z0.copy(); z[free] = x[free]
    return {"preset": preset.name, "z": z, "fitness": f, "hist": hist, "space": sp}


def run_competition(world, route, vp, presets=None, train_scen=None, eval_scen=None, generations=20, popsize=12, seed=0,
                    compose=True, verbose=True):
    """Train each preset on `train_scen`, then evaluate ALL candidates (and hybrids) on held-out `eval_scen`.
    Selection is by held-out completion time, not by training fitness."""
    presets = presets or list(PRESETS)
    train_scen = train_scen or Scenarios.make(3, seed=11)
    eval_scen = eval_scen or Scenarios.make(10, seed=99)
    cands = {}
    for name in presets:
        r = optimize_preset(world, route, vp, train_scen, PRESETS[name], generations, popsize, seed)
        cands[name] = r
        if verbose:
            print(f"  trained {name:16s} train-fitness {r['fitness']:.3f}")
    if compose and len(cands) >= 2:
        names = list(cands)
        base_sp = LineParamSpace(route)
        scored = {n: _held_out(world, route, vp, cands[n], eval_scen) for n in names}
        order = sorted(names, key=lambda n: scored[n]["median"])
        a, b = order[0], order[1]
        K = base_sp.K
        for (o, t) in ((a, b), (b, a)):           # offsets of one policy + tail parameters of the other
            z = cands[o]["z"].copy(); z[K:] = cands[t]["z"][K:]
            cands[f"hybrid[{o}.line+{t}.tail]"] = {"preset": f"hybrid[{o}+{t}]", "z": z, "fitness": np.nan, "space": base_sp}
    table = {}
    for n, r in cands.items():
        table[n] = _held_out(world, route, vp, r, eval_scen)
    best = min(table, key=lambda n: (-table[n]["finish_rate"], table[n]["median"]))
    return {"candidates": cands, "table": table, "best": best}


def _held_out(world, route, vp, cand, scen):
    sp = cand["space"]
    ev = RouteEvaluator(world, route, vp, sp, scen)
    res = ev.detailed(cand["z"])
    t = res.time[0]
    fin = np.isfinite(t)
    return {"times": t.tolist(), "finish_rate": float(fin.mean()), "median": float(np.median(t)) if fin.any() else float("inf"),
            "p90": float(np.percentile(t, 90)) if fin.any() else float("inf"), "hits": float(res.hits.mean()), "air": float(res.air.mean())}
