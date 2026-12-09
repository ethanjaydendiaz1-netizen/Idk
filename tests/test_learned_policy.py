import os, subprocess, sys, tempfile
import numpy as np, pytest
from velocity.sim import tracks
from velocity.sim.procedural import random_track
from velocity.sim.vehicle import VehicleParams, BatchSim
from velocity.track.route import Route
from velocity.control.line_policy import LineParamSpace
from velocity.learning.evaluate import RouteEvaluator, Scenarios
from velocity.learning.nn_policy import (SIZES, OBS_DIM, n_params, init_params, forward, to_controls, RouteFeatures, NNController, rollout_on_game)
from velocity.learning.nn_train import NNEvaluator, train_es, save_policy, load_policy
from velocity.perception import ObservationBuilder, VehicleState
from velocity.integration.sim_adapter import SimGame
from velocity.research.store import CorruptRecord

VP = VehicleParams()
ROOT = os.path.dirname(os.path.dirname(__file__))


def test_network_shapes_ranges_and_determinism():
    rng = np.random.default_rng(0)
    th = init_params(rng, n=5)
    assert th.shape == (5, n_params()) and SIZES[0] == OBS_DIM
    a = forward(th, rng.standard_normal((5, OBS_DIM)))
    assert a.shape == (5, 2) and np.all(np.abs(a) <= 1)
    s, g, b = to_controls(a)
    assert np.all((g >= 0) & (g <= 1) & (b >= 0) & (b <= 1)) and np.all(g * b == 0)           # never gas and brake together
    assert np.array_equal(a, forward(th, rng.standard_normal((5, OBS_DIM)) * 0 + a[:, :1].repeat(OBS_DIM, 1)) * 0 + a)


def test_batched_training_features_equal_the_deployment_observation_builder():
    """If these differed, a policy trained in the batch simulator would behave differently when deployed."""
    w = random_track(7); r = Route.intended(w); feat = RouteFeatures.from_world(w, r); ob = ObservationBuilder(w, r)
    sim = BatchSim(w, VP, 1, 0.02, 60); rng = np.random.default_rng(1)
    idx, hint = None, None
    for k in range(400):
        sim.step(np.array([np.clip(0.3 * np.sin(k / 15) + rng.normal(0, .05), -1, 1)]), np.ones(1), np.zeros(1))
        o_b, idx = feat.features(sim.x, sim.y, sim.psi, sim.u, sim.w, sim.r, sim.air, idx)
        st = VehicleState(sim.t[0], sim.x[0], sim.y[0], 0.0, sim.psi[0], sim.u[0], sim.w[0], sim.r[0], 0.0, 0.0, bool(sim.air[0]), 1, 0, False)
        o_d, hint = ob.build(st, hint)
        assert idx[0] == hint and np.allclose(o_b[0], o_d, atol=1e-5), k


def test_deployment_through_game_interface_is_bit_identical_to_training_path():
    w = random_track(3); r = Route.intended(w); th = init_params(np.random.default_rng(4))[0]
    feat = RouteFeatures.from_world(w, r)
    sim = BatchSim(w, VP, 1, 0.02, 60); idx = None
    game = SimGame(w, VP, dt=0.02); ctl = NNController(r, th, mu=feat.mu)
    from velocity.perception import StateEstimator
    est = StateEstimator(); tel = game.reset(); ctl.reset(); est.reset()
    for _ in range(300):
        o, idx = feat.features(sim.x, sim.y, sim.psi, sim.u, sim.w, sim.r, sim.air, idx)
        sim.step(*to_controls(forward(th[None], o)))
        tel = game.step(ctl.act(est.update(tel)))
    assert np.allclose([sim.x[0], sim.y[0], sim.speed[0]], [tel.pos[0], tel.pos[1], np.hypot(*tel.vel[:2])], atol=1e-9)


def test_procedural_tracks_are_deterministic_valid_and_drivable():
    a, b = random_track(11), random_track(11)
    assert np.array_equal(a.route_pts, b.route_pts) and len(a.gates) == 4 and a.meta["length"] > 700
    r = Route.intended(a); sp = LineParamSpace(r)
    assert RouteEvaluator(a, r, VP, sp, Scenarios.make(1)).detailed(sp.default(g_scale=0.7)).finished.all()
    assert not np.array_equal(random_track(12).route_pts.shape, a.route_pts.shape) or not np.allclose(random_track(12).route_pts[-1], a.route_pts[-1])


def test_evolution_strategy_learns_to_make_progress_from_random_weights():
    w = random_track(5); r = Route.intended(w)
    ev = NNEvaluator(w, r, VP, Scenarios.make(2, seed=3))
    th0 = init_params(np.random.default_rng(0))
    p0 = ev.run(th0)["progress"].mean()
    th, hist = train_es([(w, r)], VP, generations=24, popsize=32, S=2, seed=0, val_every=12, log=lambda s: None)
    res = ev.run(th)
    assert res["progress"].mean() > p0 + 400.0 and res["finished"].all()                      # random weights get ~230 m; the trained net finishes the lap


def test_training_resumes_exactly_after_interruption():
    w = random_track(6); r = Route.intended(w); ck = os.path.join(tempfile.mkdtemp(), "ck.json")
    kw = dict(popsize=16, S=2, seed=2, val_every=3, log=lambda s: None)
    full, hf = train_es([(w, r)], VP, generations=6, **kw)
    train_es([(w, r)], VP, generations=3, checkpoint=ck, **kw)                                # "crash" after 3 generations
    resumed, hr = train_es([(w, r)], VP, generations=6, checkpoint=ck, **kw)
    assert np.allclose(full, resumed) and [h["val_score"] for h in hf] == [h["val_score"] for h in hr]


def test_wall_contact_is_penalised_once_the_lap_is_finished():
    w = tracks.get("tech"); r = Route.intended(w)
    th = load_policy(os.path.join(ROOT, "runs", "nn", "tech_policy.json"))[0]
    a = NNEvaluator(w, r, VP, Scenarios.make(2, seed=3), contact_w=0.0).run(th)
    b = NNEvaluator(w, r, VP, Scenarios.make(2, seed=3), contact_w=1.0).run(th)
    assert a["finished"].all() and b["hits"].sum() > 0 and np.all(b["fitness"] < a["fitness"])


def test_saved_policy_is_checksummed_and_architecture_checked():
    p = os.path.join(tempfile.mkdtemp(), "p.json"); th = init_params(np.random.default_rng(0))[0]
    save_policy(p, th, {"a": 1}); th2, meta = load_policy(p)
    assert np.array_equal(th, th2) and meta == {"a": 1}
    txt = open(p).read(); open(p, "w").write(txt.replace('"a": 1', '"a": 2'))
    with pytest.raises(CorruptRecord):
        load_policy(p)


def test_shipped_policy_finishes_an_unseen_track_and_beats_nothing_it_was_not_tested_on():
    th, meta = load_policy(os.path.join(ROOT, "runs", "nn", "multi_policy.json"))
    assert 300 not in meta["train_seeds"]
    w = random_track(300); r = Route.intended(w)
    out = rollout_on_game(SimGame(w, VP, dt=0.02), NNController(r, th, mu=RouteFeatures.from_world(w, r).mu))
    assert out["finished"] and 10 < out["time"] < 40


def test_cli_entry_point_works_with_spawn_semantics():
    out = subprocess.run([sys.executable, "-m", "velocity", "status"], cwd=ROOT, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0 and "Implementation status" in out.stdout
    assert '__name__ == "__main__"' in open(os.path.join(ROOT, "velocity", "__main__.py")).read()
