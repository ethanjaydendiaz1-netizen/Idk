"""Shortcut-capable training pieces: geodesic field, v3 tracks, v3 features/rollout, mirror symmetry."""
import numpy as np
from velocity.learning.geofield import GeoField
from velocity.learning.nn_train2 import track_for, track_for3, rollout_batch, keys_for
from velocity.learning.nn2 import PolicySpec, init_params2, forward2, mirror_index, FEATURE_NAMES_V2, FEATURE_NAMES_V3, OBS_DIM_V3
from velocity.learning.evaluate import Scenarios
from velocity.sim.procedural import random_track_v3


def test_geofield_finds_the_cut_and_is_consistent():
    w, r, _ = track_for("cut")
    g, ref = GeoField(w), GeoField(w, corridor_only=True)
    assert g.total < 0.75 * ref.total                    # the mapper-mistake opening is a real shortcut
    sx, sy, _ = w.start
    assert abs(g.progress(0, np.array([sx]), np.array([sy]))[0]) < 1e-6
    # all gates crossed = finished = full progress
    assert g.progress(np.array([len(w.gates)]), np.array([sx]), np.array([sy]))[0] == g.total


def test_rays_see_open_space_and_walls():
    w, r, _ = track_for("tech")
    g = GeoField(w)
    sx, sy, h = w.start
    d = g.rays(np.array([sx]), np.array([sy]), np.array([h]), np.radians([-90, 0, 90]))[0]
    assert d[1] > 3 * max(d[0], d[2])                    # long straight ahead, walls close on both sides
    assert 5 < d[0] < 15 and 5 < d[2] < 15


def test_v3_tracks_deterministic_and_some_have_shortcuts():
    a, b = random_track_v3(5), random_track_v3(5)
    assert np.array_equal(a.free, b.free) and a.meta == b.meta
    savings = [1 - GeoField(random_track_v3(s)).total / GeoField(random_track_v3(s), corridor_only=True).total for s in range(8)]
    assert max(savings) > 0.05


def test_v3_rollout_runs_and_rewards_geodesic_progress():
    spec = PolicySpec(hidden=(8,), action_mode="digital", features="v3")
    th = init_params2(np.random.default_rng(0), spec, n=2)
    out = rollout_batch(th, keys_for([3], "v3")[0], spec, Scenarios.make(2, seed=1), t_max=6.0)
    assert out["progress"].shape == (2, 2) and np.all(out["progress"] >= 0)
    w, r, feat = track_for3("v3:3")
    assert feat.features(np.array([w.start[0]]), np.array([w.start[1]]), np.array([w.start[2]]), np.zeros(1), np.zeros(1), np.zeros(1),
                         np.zeros(1), type(feat).new_state(1), spec).shape == (1, OBS_DIM_V3)


def test_mirror_symmetric_policy_is_exactly_equivariant():
    for f, names in (("v2", FEATURE_NAMES_V2), ("v3", FEATURE_NAMES_V3)):
        sp = PolicySpec(features=f, symmetric=True)
        th = init_params2(np.random.default_rng(0), sp, n=2) + np.random.default_rng(1).normal(0, 0.3, (2, sp.n_params))
        o = np.random.default_rng(2).normal(size=(2, 4, sp.sizes[0]))
        perm, sign = mirror_index(names)
        a, b = forward2(th, o, sp), forward2(th, o[..., perm] * sign, sp)
        assert np.allclose(a[..., 0], -b[..., 0]) and np.allclose(a[..., 1], b[..., 1])


def test_v3_policy_refuses_real_game_deployment():
    import pytest
    from velocity.learning.nn2 import make_controller
    sp = PolicySpec(features="v3")
    w, r, _ = track_for("tech")
    with pytest.raises(NotImplementedError):
        make_controller({"kind": "v2", "theta": init_params2(np.random.default_rng(0), sp)[0], "spec": sp, "meta": {}}, r)
