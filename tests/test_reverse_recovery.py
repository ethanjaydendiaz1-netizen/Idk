"""Reverse gear (optional sim feature) and the hand-written stuck recovery."""
import numpy as np
from velocity.sim.vehicle import BatchSim, VehicleParams
from velocity.sim import tracks
from velocity.learning.recovery import Recovery


def _sim(reverse_a):
    w = tracks.get("tech")
    sim = BatchSim(w, VehicleParams(reverse_a=reverse_a), 1, 0.02, 30.0)
    x0, y0, h0 = w.start
    sim.reset(x=x0, y=y0, psi=h0, u=0.0)
    return sim


def test_reverse_off_by_default_keeps_old_behaviour():
    sim = _sim(0.0)
    for _ in range(50):
        sim.step(np.zeros(1), np.zeros(1), np.ones(1))
    assert sim.u[0] == 0.0


def test_brake_at_standstill_reverses_when_enabled_and_is_capped():
    sim = _sim(8.0)
    for _ in range(50):
        sim.step(np.zeros(1), np.zeros(1), np.ones(1))
    assert -9.0 < sim.u[0] < -5.0              # ~8 m/s^2 for 1 s, minus taper
    for _ in range(500):
        sim.step(np.zeros(1), np.zeros(1), np.ones(1))
        if not sim.active[0]:
            break
    assert sim.u[0] >= -12.0 - 1e-6
    # coasting out of reverse stops at zero rather than flipping to forward
    sim2 = _sim(8.0)
    for _ in range(25):
        sim2.step(np.zeros(1), np.zeros(1), np.ones(1))
    for _ in range(200):
        sim2.step(np.zeros(1), np.zeros(1), np.zeros(1))
    assert sim2.u[0] <= 0.0 and sim2.u[0] > -0.5


def test_recovery_triggers_only_when_stuck_and_steers_toward_route():
    rec = Recovery(2, 0.02, stuck_s=0.2, reverse_s=0.1, warmup_s=0.0)
    cmd = np.array([[0.0, 1.0], [0.0, 1.0]])
    u = np.array([0.0, 20.0])
    herr = np.array([0.5, 0.5])
    seen = []
    for _ in range(20):
        out, on = rec.apply(cmd, u, herr)
        seen.append(on.copy())
        if on[0]:
            assert out[0, 1] == -1.0 and out[0, 0] == -1.0     # reverse, nose swings left (route is to the left)
    seen = np.array(seen)
    assert seen[:, 0].any() and not seen[:, 1].any()
    assert rec.count[0] >= 1 and rec.count[1] == 0


def test_rollout_with_recover_reports_counts():
    from velocity.learning.nn2 import PolicySpec, init_params2
    from velocity.learning.nn_train2 import rollout_batch
    from velocity.learning.evaluate import Scenarios
    spec = PolicySpec(hidden=(8,), action_mode="digital")
    th = np.atleast_2d(init_params2(np.random.default_rng(0), spec))
    out = rollout_batch(th, 700000, spec, Scenarios.make(2, seed=1), vp=VehicleParams(reverse_a=8.0), recover=True, t_max=8.0)
    assert out["recoveries"].shape == (1, 2)


def test_exact_rotation_removes_the_euler_speed_gain():
    """Pure yaw with no engine/drag/tyre forces must not change speed (the old explicit update inflates it)."""
    from velocity.physics.calibration import open_world
    w = open_world()
    out = {}
    for ex in (False, True):
        vp = VehicleParams(exact_rotation=ex, kdrag=0.0, tire_c=0.0)
        sim = BatchSim(w, vp, 1, 0.02, 1e9)
        sim.reset(x=np.zeros(1), y=np.zeros(1), psi=np.zeros(1), u=np.array([40.0]), w=np.array([3.0]), r=np.array([0.8]))
        for _ in range(50):
            sim.r = np.array([0.8])
            sim.step(np.zeros(1), np.zeros(1), np.zeros(1))
        out[ex] = float(np.hypot(sim.u, sim.w)[0])
    v0 = float(np.hypot(40.0, 3.0))
    assert out[False] > v0 + 1e-3          # documents the historical artefact
    assert abs(out[True] - v0) < 0.05      # exact rotation: only rolling/understeer effects remain
