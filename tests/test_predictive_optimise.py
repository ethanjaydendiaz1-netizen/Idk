import numpy as np
from dataclasses import replace

from velocity.learning.nn2 import load_any_policy
from velocity.learning.nn_train2 import rollout_batch, track_for, evaluate_policy
from velocity.learning.evaluate import Scenarios
from velocity.learning.predictive import ReplayBuffer, ResidualModel, nominal_step, GapSim
from velocity.sim.vehicle import BatchSim, VehicleParams
from velocity.optimise.segment_bruteforce import bruteforce, playback

POL = "runs/nn2/digitalC_s0/policy.json"


def _pol():
    P = load_any_policy(POL)
    return P["theta"], P["spec"], replace(VehicleParams(), reverse_a=8.0)


def _collect(th, spec, vp, keys, sim_mod, S=4):
    rb = ReplayBuffer(0.02)
    for k in keys:
        r = rollout_batch(np.atleast_2d(th), k, spec, Scenarios.make(S, seed=5), None, vp=vp, recover=True, sim_mod=sim_mod, record="transitions")
        rb.add_trace(r["trace"], track_for(k)[0])
    return rb


def test_replay_buffer_reconstructs_nominal_sim_exactly():
    th, spec, vp = _pol()
    rb = _collect(th, spec, vp, [100], None, S=2)
    pre, post = rb.arrays()
    pred = nominal_step(track_for(100)[0], vp, pre, 0.02)
    ok = (pre[:, 6] < .5) & (post[:, 6] < .5) & (post[:, 10] == pre[:, 10])
    assert ok.mean() > 0.8
    assert np.abs(post[ok, 3:6] - pred[ok]).max() < 1e-9


def test_residual_model_learns_hidden_gap_and_predicts_lap_times():
    th, spec, vp = _pol()
    rb = _collect(th, spec, vp, [100, 101], {"kind": "gap"})
    m = ResidualModel().fit(vp, rb)
    assert min(m.r2) > 0.6, m.r2
    keys = [700000, 700002]
    true = [x["median"] for x in evaluate_policy(th, spec, keys, S=4, vp=vp, recover=True, sim_mod={"kind": "gap"})]
    nom = [x["median"] for x in evaluate_policy(th, spec, keys, S=4, vp=vp, recover=True)]
    cor = [x["median"] for x in evaluate_policy(th, spec, keys, S=4, vp=vp, recover=True, sim_mod={"kind": "residual", "model": m.to_dict()})]
    err_nom = np.mean(np.abs(np.subtract(nom, true)))
    err_cor = np.mean(np.abs(np.subtract(cor, true)))
    assert err_cor < 0.5 * err_nom, (err_cor, err_nom)


def test_bruteforce_replays_exactly_and_never_gets_slower():
    th, spec, vp = _pol()
    key = 700001
    w = track_for(key)[0]
    r = rollout_batch(np.atleast_2d(th), key, spec, Scenarios.make(1), None, vp=vp, recover=True, record=True)
    A = r["trace"][0][:, 3:5]
    sim = BatchSim(w, vp, 1, 0.02, 1e9); sim.reset(); snap = sim.snapshot()
    t, _ = playback(w, vp, snap, A[None], 0.02)
    assert abs(t[0] - r["time"][0][0]) < 1e-9
    res = bruteforce(w, vp, snap, A, 0.02, iters_per_segment=3, K=16, seed=1)
    assert res.best_time <= res.start_time
    t2, _ = playback(w, vp, snap, res.actions[None], 0.02)
    assert abs(t2[0] - res.best_time) < 1e-9          # the reported time is what the returned inputs actually do
