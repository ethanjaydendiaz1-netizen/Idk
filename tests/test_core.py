import numpy as np, pytest
from velocity.sim import tracks
from velocity.sim.vehicle import VehicleParams, BatchSim, top_speed_over_distance
from velocity.track.route import Route
from velocity.control.line_policy import LineParamSpace
from velocity.learning.evaluate import RouteEvaluator, Scenarios, optimize_route
from velocity.learning.cmaes import minimize

VP = VehicleParams()


def run(world, steer=0.0, gas=1.0, brake=0.0, seconds=5.0, dt=0.02, **reset):
    sim = BatchSim(world, VP, 1, dt, 1e9)
    sim.reset(**reset)
    sim.max_w = 0.0
    for _ in range(int(seconds / dt)):
        sim.step(np.array([steer]), np.array([gas]), np.array([brake]))
        sim.max_w = max(sim.max_w, abs(sim.w[0]))
    return sim


def test_straight_accel_monotone_and_bounded():
    w = tracks.get("proving_ground")
    s1, s2 = run(w, seconds=3), run(w, seconds=8)
    assert 0 < s1.u[0] < s2.u[0] < VP.vmax
    assert abs(s2.y[0]) < 1e-6 and abs(s2.psi[0]) < 1e-9


def test_braking_stops_without_reversing():
    w = tracks.get("proving_ground")
    s = run(w, gas=0.0, brake=1.0, seconds=6, u=50.0)
    assert s.u[0] == pytest.approx(0.0, abs=1e-6)


def test_grip_limit_causes_slide_and_speed_loss():
    w = tracks.get("proving_ground")
    gentle = run(w, steer=0.1, gas=0.0, seconds=3, u=60.0)
    hard = run(w, steer=1.0, gas=0.0, seconds=3, u=60.0)
    assert hard.max_w > 3 * gentle.max_w and hard.max_w > 1.5
    assert hard.speed[0] < gentle.speed[0]          # sliding bleeds speed


def test_airborne_has_no_engine_force():
    j = tracks.get("jump")
    sim = BatchSim(j, VP, 1, 0.02, 100)
    sim.reset(x=150.0, y=0.0, u=55.0)
    sim.air[:] = True; sim.vz[:] = 8.0; sim.z[:] = 1.0
    u0 = sim.u[0]
    for _ in range(10):
        sim.step(np.zeros(1), np.ones(1), np.zeros(1))
    assert sim.u[0] <= u0                              # full throttle in the air cannot accelerate


def test_wall_contact_removes_speed_and_counts_hits():
    w = tracks.get("tech")
    sim = BatchSim(w, VP, 1, 0.02, 100)
    sim.reset(u=40.0, psi=np.pi / 2)                   # drive into the side wall
    for _ in range(100):
        sim.step(np.zeros(1), np.ones(1), np.zeros(1))
    assert sim.hits[0] > 0 and sim.speed[0] < 40.0 and sim.wall_loss[0] > 0


def test_falling_into_void_is_a_failed_run():
    j = tracks.get("jump")
    sim = BatchSim(j, VP, 1, 0.02, 100)
    sim.reset(x=150.0, y=0.0, u=15.0)                  # too slow for the chasm
    for _ in range(400):
        sim.step(np.zeros(1), np.ones(1), np.zeros(1))
    assert sim.fell[0] and not sim.finished[0]


def test_gates_must_be_crossed_in_order():
    w = tracks.get("cut")
    sim = BatchSim(w, VP, 1, 0.02, 100)
    sim.reset(x=-30.0, y=0.0)                          # skipping the first gate region keeps gates_passed at 0
    sim.gates_passed[:] = 0
    q = w.gates[2]                                    # finish gate
    sim.x[:] = q[0] - 1.0; sim.y[:] = (q[1] + q[3]) / 2; sim.u[:] = 30.0; sim.psi[:] = 0.0
    sim.step(np.zeros(1), np.ones(1), np.zeros(1))
    assert not sim.finished[0]                         # finish gate crossed out of order does not count


def test_baseline_finishes_all_tracks():
    for name in ("tech", "cut", "jump"):
        w = tracks.get(name); r = Route.intended(w); sp = LineParamSpace(r)
        res = RouteEvaluator(w, r, VP, sp, Scenarios.make(2)).detailed(sp.default())
        assert res.finished.all(), name


def test_cmaes_minimizes_quadratic():
    f = lambda X: ((X - 0.3) ** 2).sum(1)
    x, fb, _ = minimize(f, np.full(6, 0.8), 0.3, 12, 60, seed=1)
    assert fb < 1e-3


def test_search_improves_on_baseline():
    w = tracks.get("tech"); r = Route.intended(w)
    scen = Scenarios.make(2, seed=3)
    z, f, hist, sp, ev = optimize_route(w, r, VP, scen, generations=8, popsize=10)
    base = ev(sp.default())[0]
    assert f < base


def test_top_speed_over_distance_monotone():
    assert top_speed_over_distance(VP, 100) < top_speed_over_distance(VP, 200)
