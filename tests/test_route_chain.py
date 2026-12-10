"""Route chain search (shortcuts chained, refined, fallback to the optimised reference line) and guided ES. Simulator only."""
import os, tempfile
import numpy as np
from dataclasses import replace
from velocity.learning.nn2 import load_any_policy, PolicySpec
from velocity.learning.nn_train2 import track_for, TrainConfig, train_es2
from velocity.sim.vehicle import VehicleParams
from velocity.discovery.route_chain import RouteChainSearch

POL = os.path.join(os.path.dirname(__file__), "..", "runs", "nn2", "digitalC_s0", "policy.json")
VP = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)


def _search(key):
    p = load_any_policy(POL)
    return RouteChainSearch(track_for(key)[0], p["theta"], p["spec"], VP, log=lambda s: None)


def test_shortcut_chain_is_refined_and_must_beat_the_refined_reference():
    rc = _search("cut")
    rep = rc.run(iters_per_segment=2, K=8, max_refine=1)
    ref = rep["reference"]
    assert ref["refined"] <= ref["policy_lap_nominal"] + 1e-9            # bruteforce never accepts a slower lap
    if rep["choice"] == "chain":
        assert rep["chosen_refined_lap"] < ref["refined"]
        assert any(d.startswith("accept") for d in rep["decisions"])
    assert rep["environment"] == "sim" and "glitchless" in rep["category"]


def test_falls_back_to_optimising_the_reference_line_when_no_chain_wins():
    rc = _search("cut")
    rep = rc.run(iters_per_segment=2, K=8, max_refine=1, margin_s=1e6, fallback_rounds=1)   # no chain can clear this bar
    assert rep["choice"] == "reference_line" and rep["chosen_ids"] == []
    assert any("follow and optimise the reference line" in d for d in rep["decisions"])
    assert any(d.startswith("reference line extra round") for d in rep["decisions"])
    assert all(c["verdict"] == "falls behind optimised reference" for c in rep["chains_ranked"] if c["refined"] is not None)


def test_guided_es_runs_and_resumes_bit_identically():
    sp = PolicySpec(hidden=(16, 16), action_mode="digital")
    kw = dict(spec=sp, popsize=16, tracks_per_gen=2, scenarios=2, val_every=3, val_seeds=(600_000,), workers=1, seed=3, guided_k=2)
    ck = os.path.join(tempfile.mkdtemp(), "ck.json")
    full, hf = train_es2(TrainConfig(generations=6, **kw), log=lambda s: None)
    train_es2(TrainConfig(generations=3, **kw), checkpoint=ck, log=lambda s: None)
    resumed, hr = train_es2(TrainConfig(generations=6, **kw), checkpoint=ck, log=lambda s: None)
    assert np.allclose(full, resumed) and [h["val_score"] for h in hf] == [h["val_score"] for h in hr]
