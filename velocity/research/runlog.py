"""Single-run recorder: full time series for mistake analysis and airtime study."""
from __future__ import annotations
import numpy as np
from ..sim.vehicle import BatchSim
from ..control.line_policy import LinePolicy


def record_run(world, route, space, z, vp, scen, index=0, dt=0.02, t_max=90.0, airtime_weight=0.15) -> dict:
    pol = LinePolicy(world, route, vp, space).prepare(np.atleast_2d(z), 1)
    sim = BatchSim(world, vp, 1, dt, t_max)
    x0, y0, h0 = world.start
    dp = scen.dpos[index]
    sim.reset(x=x0 - np.sin(h0) * dp, y=y0 + np.cos(h0) * dp, psi=h0 + scen.dpsi[index], u=scen.du[index])
    keys = ("t", "x", "y", "s", "u", "w", "speed", "steer", "gas", "brake", "air", "hits", "lat_off")
    rec = {k: [] for k in keys}
    while sim.active.any():
        st, ga, br = pol.act(sim)
        sim.step(st, ga, br)
        i = pol.idx[0]
        rec["t"].append(sim.t[0]); rec["x"].append(sim.x[0]); rec["y"].append(sim.y[0]); rec["s"].append(route.s[i])
        rec["u"].append(sim.u[0]); rec["w"].append(sim.w[0]); rec["speed"].append(sim.speed[0])
        rec["steer"].append(st[0]); rec["gas"].append(ga[0]); rec["brake"].append(br[0]); rec["air"].append(bool(sim.air[0]))
        rec["hits"].append(int(sim.hits[0]))
        rec["lat_off"].append((sim.x[0] - route.pts[i, 0]) * route.nrm[i, 0] + (sim.y[0] - route.pts[i, 1]) * route.nrm[i, 1])
    out = {k: np.array(v) for k, v in rec.items()}
    out["finished"] = bool(sim.finished[0])
    out["time"] = float(sim.t_finish[0]) if sim.finished[0] else float("inf")
    out["route_length"] = route.length
    out["airtime"] = float(sim.airtime[0])
    return out
