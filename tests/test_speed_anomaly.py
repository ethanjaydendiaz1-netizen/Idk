"""Map-imperfection detector: an injected, spatially fixed speed boost must be found; clean laps must give no candidates."""
import numpy as np
from velocity.sim.vehicle import BatchSim, VehicleParams
from velocity.track.route import Route
from velocity.control.line_policy import LinePolicy, LineParamSpace
from velocity.learning.nn_train2 import track_for
from velocity.discovery.speed_anomaly import find_speed_anomalies, trial_plan


def _laps(boost_at=None, boost=0.6, n=4, seed=0):
    w, r, _ = track_for("tech")
    vp = VehicleParams()
    pol = LinePolicy(w, r, vp, LineParamSpace(r)).prepare(np.atleast_2d(LineParamSpace(r).default(g_scale=0.8)), repeat=n)
    sim = BatchSim(w, vp, n, 0.02, 60.0)
    x0, y0, h0 = w.start
    rng = np.random.default_rng(seed)
    sim.reset(x=x0 + rng.normal(0, 0.5, n), y=y0 + rng.normal(0, 0.5, n), psi=np.full(n, h0), u=np.zeros(n))
    rows = []
    while sim.active.any():
        s, g, b = pol.act(sim)
        rows.append(np.stack([sim.t + np.zeros(n), sim.x, sim.y, sim.psi, sim.u, sim.w, sim.r, sim.air.astype(float), s, g, b], 1))
        sim.step(s, g, b)
        if boost_at is not None:                      # the "map imperfection": a 3 m patch that kicks the car forward
            hit = (np.hypot(sim.x - boost_at[0], sim.y - boost_at[1]) < 3.0) & sim.active
            sim.u = np.where(hit, sim.u + boost, sim.u)
    a = np.stack(rows, 1)                             # (n, T, 11)
    names = ("t", "x", "y", "psi", "u", "w", "r", "air", "steer", "gas", "brake")
    laps = []
    for i in range(n):
        k = int(np.argmax(~np.isfinite(a[i, :, 1])) or a.shape[1])
        laps.append({nm: a[i, :, j] for j, nm in enumerate(names)})
    return laps, r


def test_injected_boost_is_found_and_located():
    w, r, _ = track_for("tech")
    spot = r.pts[int(np.argmin(np.abs(r.s - 150.0)))]
    laps, route = _laps(boost_at=spot)
    cands, diag = find_speed_anomalies(laps, route)
    assert cands, diag
    best = cands[0]
    assert np.hypot(best.x - spot[0], best.y - spot[1]) < 10.0
    assert best.laps_with_event >= 2 and best.mean_gain_ms > 0.3
    assert "Trial" in trial_plan(best) and best.status.startswith("hypothesis")


def test_clean_laps_give_no_strong_candidates():
    laps, route = _laps(boost_at=None)
    cands, diag = find_speed_anomalies(laps, route)
    assert all(c.mean_gain_ms < 0.3 for c in cands), [c.to_dict() for c in cands]
