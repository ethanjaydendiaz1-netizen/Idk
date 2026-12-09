"""Dynamic strategy switching prototype (spec 5.8): drive with the planned line follower; when the car is measurably off plan
(large deviation from the planned line or a wall hit) hand control to the receding-horizon MPC until it is back on plan.
PROTOTYPE: its value is measured, not assumed. First measurement: without the max_hold safeguard the MPC stalled and never
returned control on a severe disturbance (DNF); with it, see docs/EXPERIMENTS.md."""
from __future__ import annotations
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from .line_policy import LinePolicy, LineParamSpace
from .mpc import MPCPlanner


def drive_hybrid(world, route, vp, z, space: LineParamSpace, init: dict | None = None, use_mpc=True, switch_dev=3.5, recover_dev=1.5,
                 min_hold=15, max_hold=150, cooldown=100, dt=0.02, t_max=90.0, mpc_kwargs=None):
    """init: optional perturbation {'dy': lateral offset m, 'dpsi': heading offset rad, 'u': initial speed}."""
    init = init or {}
    pol = LinePolicy(world, route, vp, space).prepare(np.atleast_2d(z), 1)
    mpc = MPCPlanner(world, route, vp, dt=dt, **(mpc_kwargs or {}))
    sim = BatchSim(world, vp, 1, dt, t_max)
    x0, y0, h0 = world.start
    sim.reset(x=x0 - np.sin(h0) * init.get("dy", 0.0), y=y0 + np.cos(h0) * init.get("dy", 0.0), psi=h0 + init.get("dpsi", 0.0), u=init.get("u", 0.0))
    mode, held, switches, mpc_ticks, last_hits, a, cool = "line", 0, 0, 0, 0, (0.0, 0.0, 0.0), 0
    i = 0
    while sim.active.any():
        st, ga, br = pol.act(sim)                              # also advances the plan index
        dev = float(np.hypot(*(pol.line[0, pol.idx[0]] - np.array([sim.x[0], sim.y[0]]))))
        hit_now = int(sim.hits[0]) > last_hits
        last_hits = int(sim.hits[0])
        if use_mpc:
            cool = max(cool - 1, 0)
            if mode == "line" and cool == 0 and (dev > switch_dev or hit_now) and not sim.air[0]:
                mode, held, switches = "mpc", 0, switches + 1
            elif mode == "mpc" and ((held >= min_hold and dev < recover_dev) or held >= max_hold):
                mode, cool = "line", cooldown          # MPC gets a bounded time to recover; a stalled MPC must never own the run
        if mode == "mpc" and not sim.air[0]:
            if i % mpc.hold == 0:
                a = mpc.plan(sim.snapshot())
            st, ga, br = np.array([a[0]]), np.array([a[1]]), np.array([a[2]])
            held += 1; mpc_ticks += 1
        sim.step(st, ga, br)
        i += 1
    return {"time": float(sim.t_finish[0]) if sim.finished[0] else float("inf"), "finished": bool(sim.finished[0]), "fell": bool(sim.fell[0]),
            "switches": switches, "mpc_ticks": mpc_ticks, "hits": int(sim.hits[0])}
