"""Expert iteration pieces: exact replay of observations, exact backprop, and fitting moves the policy toward the labels."""
import os
import numpy as np
from dataclasses import replace
from velocity.learning.nn2 import load_any_policy
from velocity.learning import distill, nn_train2
from velocity.learning.evaluate import Scenarios
from velocity.sim.vehicle import VehicleParams

POL = os.path.join(os.path.dirname(__file__), "..", "runs", "nn2", "digitalC_s0", "policy.json")
VP = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)


def test_replay_reproduces_the_policy_lap_and_its_observations():
    p = load_any_policy(POL); th, spec = p["theta"], p["spec"]
    w, r, f = nn_train2.track_for(12345)
    ro = nn_train2.rollout_batch(th[None], 12345, spec, Scenarios.make(1), None, vp=VP, recover=True, record=True, contact_w=4.0)
    X, Y, t = distill.replay_observations(w, f, VP, ro["trace"][0][:, 3:5], spec, 0.02)
    assert t == ro["time"][0][0]
    assert distill.label_agreement(th, spec, X, Y) > 0.97      # same states -> the policy issues (almost) the same commands


def test_backprop_matches_finite_differences_and_fit_increases_agreement():
    p = load_any_policy(POL); th, spec = p["theta"], p["spec"]
    rng = np.random.default_rng(1)
    X = rng.standard_normal((40, spec.sizes[0])) * 0.5
    Y = rng.choice([-1.0, 0.0, 1.0], (40, 2))
    _, g = distill.bc_loss_grad(th, spec, X, Y, th + 0.01, 0.5)
    for i in rng.choice(len(th), 4):
        e = np.zeros_like(th); e[i] = 1e-6
        num = (distill.bc_loss_grad(th + e, spec, X, Y, th + 0.01, 0.5)[0] - distill.bc_loss_grad(th - e, spec, X, Y, th + 0.01, 0.5)[0]) / 2e-6
        assert abs(num - g[i]) < 1e-6 + 1e-4 * abs(num)
    a0 = distill.label_agreement(th, spec, X, Y)
    th2 = distill.fit_bc(th, spec, X, Y, epochs=200, lr=3e-3, batch=40, anchor=0.0)
    assert distill.label_agreement(th2, spec, X, Y) > a0
