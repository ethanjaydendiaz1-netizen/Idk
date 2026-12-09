"""v2 learned policy: architecture, digital (TMNF key) actions, train/deploy identity, domain randomisation, training, persistence."""
import json, os, tempfile
import numpy as np, pytest
from dataclasses import replace
from velocity.sim import tracks
from velocity.sim.procedural import random_track_v2
from velocity.sim.vehicle import VehicleParams, BatchSim
from velocity.track.route import Route
from velocity.learning.evaluate import Scenarios
from velocity.learning.nn2 import (PolicySpec, OBS_DIM_V2, FEATURE_NAMES_V2, init_params2, forward2, quantise, to_controls2, to_keys,
                                   RouteFeaturesV2, NNControllerV2, save_policy2, load_any_policy, make_controller)
from velocity.learning.nn_train2 import TrainConfig, DRConfig, rollout_batch, train_es2, evaluate_policy, SEED_RANGES, track_for
from velocity.learning.nn_policy import rollout_on_game
from velocity.integration.sim_adapter import SimGame
from velocity.research.store import CorruptRecord

ROOT = os.path.dirname(os.path.dirname(__file__))
VP = VehicleParams()


def test_spec_sizes_and_feature_names_agree():
    sp = PolicySpec(hidden=(16, 8))
    assert sp.sizes == (OBS_DIM_V2, 16, 8, 2) and len(FEATURE_NAMES_V2) == OBS_DIM_V2
    assert sp.n_params == (OBS_DIM_V2 + 1) * 16 + 17 * 8 + 9 * 2
    th = init_params2(np.random.default_rng(0), sp, n=3)
    a = forward2(th, np.random.default_rng(1).standard_normal((3, 5, OBS_DIM_V2)), sp)
    assert a.shape == (3, 5, 2) and np.all(np.abs(a) <= 1)
    assert PolicySpec.from_dict(json.loads(json.dumps(sp.to_dict()))) == sp


def test_digital_mode_is_exactly_the_tmnf_key_space():
    a = np.random.default_rng(0).uniform(-1, 1, (1000, 2))
    q = quantise(a, "digital")
    assert set(np.unique(q)) <= {-1.0, 0.0, 1.0}
    s, g, b = to_controls2(q)
    assert np.all(g * b == 0) and set(np.unique(g)) <= {0.0, 1.0} and set(np.unique(b)) <= {0.0, 1.0}
    assert to_keys(np.array([1.0, 1.0])) == {"left": True, "right": False, "accelerate": True, "brake": False}
    assert to_keys(np.array([-1.0, -1.0])) == {"left": False, "right": True, "accelerate": False, "brake": True}
    assert to_keys(np.array([1.0, 0.0]), steer_sign=-1)["right"]
    assert np.array_equal(quantise(a, "analog"), a)


def test_per_car_parameter_arrays_and_unit_grip_scale_are_bit_identical_to_scalars():
    """Domain randomisation must not change the nominal simulator: arrays of nominal values == scalars."""
    w = random_track_v2(3); n = 4
    rng = np.random.default_rng(0)
    steer, gas = rng.uniform(-1, 1, (300, n)), rng.uniform(0, 1, (300, n))
    a = BatchSim(w, VP, n); b = BatchSim(w, replace(VP, a0=np.full(n, VP.a0), lat_g=np.full(n, VP.lat_g), wall_fric=np.full(n, VP.wall_fric)), n)
    b.mu_scale = np.ones(n)
    for k in range(300):
        a.step(steer[k], gas[k], np.zeros(n)); b.step(steer[k], gas[k], np.zeros(n))
    assert np.array_equal(a.x, b.x) and np.array_equal(a.u, b.u)
    c = BatchSim(w, VP, n); c.mu_scale = np.array([1.0, 0.5, 1.0, 1.0])
    for k in range(300):
        c.step(steer[k], gas[k], np.zeros(n))
    assert not np.allclose(c.x[1], a.x[1]) and np.allclose(c.x[0], a.x[0])


@pytest.mark.parametrize("mode", ["analog", "digital"])
def test_training_path_and_game_interface_deployment_are_identical(mode):
    """The policy sees the same features (incl. the acceleration EMA and its previous action) when deployed one car at a time
    through a GameInterface as in batched training. If these differed, training results would not transfer even in simulation."""
    sp = PolicySpec(hidden=(16, 16), action_mode=mode)
    th = init_params2(np.random.default_rng(5), sp, throttle_bias=0.8)[0]
    key = 700_003
    ref = rollout_batch(th[None], key, sp, Scenarios.make(1), record=True)
    w, r, feat = track_for(key)
    ctl = NNControllerV2(r, th, sp, mu=feat.mu)
    game2 = SimGame(w, VP, dt=0.02)
    from velocity.perception import StateEstimator
    est = StateEstimator(); tel = game2.reset(); est.reset()
    T = min(400, ref["trace"].shape[1])
    for k in range(T):
        assert np.allclose([tel.pos[0], tel.pos[1]], ref["trace"][0, k, :2], atol=1e-9), k
        tel = game2.step(ctl.act(est.update(tel)))
        assert np.allclose(ctl.last_cmd, ref["trace"][0, k, 3:5]), k


def test_domain_randomisation_disabled_equals_nominal_and_enabled_changes_outcomes():
    sp = PolicySpec(hidden=(8,), action_mode="digital")
    th = init_params2(np.random.default_rng(1), sp, n=2, throttle_bias=0.9)
    sc = Scenarios.make(3, seed=4)
    nominal = rollout_batch(th, 700_001, sp, sc)
    off = rollout_batch(th, 700_001, sp, sc, DRConfig(enabled=False).sample(3, np.random.default_rng(0), 8.0))
    assert np.array_equal(nominal["progress"], off["progress"])
    d = DRConfig().sample(3, np.random.default_rng(0), 8.0)
    assert d["vp"]["a0"].shape == (3,) and d["fdr"]["hw_scale"].shape == (3,) and d["delay"].dtype == bool
    on = rollout_batch(th, 700_001, sp, sc, d, noise_seed=3)
    assert not np.array_equal(nominal["progress"], on["progress"])


def test_seed_ranges_are_disjoint_and_v2_tracks_are_deterministic_and_drivable():
    rs = sorted(SEED_RANGES.values())
    assert all(a[1] <= b[0] for a, b in zip(rs[:-1], rs[1:]))
    a, b = random_track_v2(700_000), random_track_v2(700_000)
    assert np.array_equal(a.route_pts, b.route_pts) and len(a.gates) == 4 and 650 < a.meta["length"] < 1700
    assert a.route_halfw.min() >= 5.5 - 1e-9 and a.route_halfw.max() <= 12.0 + 1e-9


def test_es2_resumes_bit_identically_after_interruption():
    sp = PolicySpec(hidden=(16, 16), action_mode="digital")
    kw = dict(spec=sp, popsize=16, tracks_per_gen=2, scenarios=2, val_every=3, val_seeds=(600_000,), workers=1, seed=3)
    ck = os.path.join(tempfile.mkdtemp(), "ck.json")
    full, hf = train_es2(TrainConfig(generations=6, **kw), log=lambda s: None)
    train_es2(TrainConfig(generations=3, **kw), checkpoint=ck, log=lambda s: None)          # "crash" after 3 generations
    resumed, hr = train_es2(TrainConfig(generations=6, **kw), checkpoint=ck, log=lambda s: None)
    assert np.allclose(full, resumed) and [h["val_score"] for h in hf] == [h["val_score"] for h in hr]


def test_es2_learns_to_finish_a_lap_from_random_weights():
    """Random weights drive into the first corner (~50 m); 30 ES generations finish the lap."""
    sp = PolicySpec(hidden=(32, 32), action_mode="analog")
    cfg = TrainConfig(spec=sp, generations=30, popsize=48, tracks_per_gen=1, scenarios=2, val_every=6, val_seeds=(5,), train_keys=(5,), seed=3,
                      sigma=0.08, lr=0.03, dr=DRConfig(enabled=False))
    p0 = evaluate_policy(init_params2(np.random.default_rng(3), sp)[0], sp, [5], S=2)[0]
    th, hist = train_es2(cfg, log=lambda s: None)
    v = evaluate_policy(th, sp, [5], S=4, seed=77)[0]
    assert p0["finish_rate"] == 0 and p0["progress"] < 100
    assert v["finish_rate"] == 1.0 and v["median"] < 60


def test_decision_period_must_match_the_acceleration_feature():
    with pytest.raises(ValueError):
        train_es2(TrainConfig(spec=PolicySpec(decision_dt=0.01), dt=0.02, hold=1, generations=1), log=lambda s: None)


def test_v2_policy_file_is_checksummed_and_v1_files_still_load():
    sp = PolicySpec(hidden=(8,), action_mode="digital")
    th = init_params2(np.random.default_rng(0), sp)[0]
    p = os.path.join(tempfile.mkdtemp(), "p.json")
    save_policy2(p, th, sp, {"environment": "sim"})
    d = load_any_policy(p)
    assert d["kind"] == "v2" and d["spec"] == sp and np.array_equal(d["theta"], th)
    txt = open(p).read(); open(p, "w").write(txt.replace('"digital"', '"analog"'))
    with pytest.raises(CorruptRecord):
        load_any_policy(p)
    v1 = load_any_policy(os.path.join(ROOT, "runs", "nn", "multi_policy.json"))
    assert v1["kind"] == "v1"
    w = random_track_v2(700_002); r = Route.intended(w)
    assert hasattr(make_controller(v1, r), "act") and isinstance(make_controller(d, r), NNControllerV2)
    with pytest.raises(ValueError):
        save_policy2(p, th[:-1], sp)


def test_training_can_be_centred_on_a_calibrated_vehicle():
    sp = PolicySpec(hidden=(8,), action_mode="digital")
    th = init_params2(np.random.default_rng(2), sp, throttle_bias=0.9)[0]
    slow = VehicleParams(a0=7.0)
    a = evaluate_policy(th, sp, [700_007], S=2)[0]["progress"]
    b = evaluate_policy(th, sp, [700_007], S=2, vp=slow)[0]["progress"]
    assert a != b
    cfg = TrainConfig(spec=sp, vehicle=slow, generations=1, popsize=4, tracks_per_gen=1, val_every=1, val_seeds=(700_007,))
    assert cfg.to_dict()["vehicle"]["a0"] == 7.0
    th2, hist = train_es2(cfg, theta0=th, log=lambda s: None)
    assert len(hist) == 1 and np.all(np.isfinite(th2))                  # runs end to end with the fitted vehicle as nominal
