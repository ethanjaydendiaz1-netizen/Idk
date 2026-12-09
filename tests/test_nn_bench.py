"""Benchmark harness: structure, identical conditions for every method, CI arithmetic. (Numbers are surrogate-simulator only.)"""
import os
import numpy as np
from velocity.learning.nn2 import load_any_policy
from velocity.learning.nn_bench import run_bench, render_markdown, paired_ci, make_condition, line_rollout
from velocity.learning.evaluate import Scenarios
from velocity.control.line_policy import LineParamSpace
from velocity.learning.nn_train2 import track_for

ROOT = os.path.dirname(os.path.dirname(__file__))


def test_paired_ci_counts_and_bounds():
    r = paired_ci([10, 11, np.inf, 12], [11, 12, 13, np.inf])
    assert r["n"] == 2 and r["mean_diff_s"] == -1.0 and r["ci95"] == [-1.0, -1.0] and r["a_dnf_only"] == 1 and r["b_dnf_only"] == 1
    assert paired_ci([np.inf], [1.0])["n"] == 0


def test_conditions_change_the_line_follower_the_way_they_claim():
    key = 700_005; scen = Scenarios.make(2, seed=1); z = LineParamSpace(track_for(key)[1]).default(g_scale=0.8)
    t_nom, _ = line_rollout(key, z, scen, make_condition("nominal", 2))
    t_lat, _ = line_rollout(key, z, scen, make_condition("latency", 2))
    t_keys, _ = line_rollout(key, z, scen, make_condition("nominal", 2), digital=True)
    assert np.all(np.isfinite(t_nom)) and not np.array_equal(t_nom, t_lat) and not np.array_equal(t_nom, t_keys)
    assert make_condition("harsh_wall", 3)["wall_e"].shape == (3,)


def test_bench_runs_every_method_on_identical_conditions_and_renders():
    pol = load_any_policy(os.path.join(ROOT, "runs", "nn2", "digital_s0", "policy.json"))
    res = run_bench({"nn": pol}, [700_006], S=2, tune_generations=2, conditions=("nominal", "strict_wall"), log=lambda s: None)
    assert set(res["rows"]) == {"nn", "line_untuned", "line_tuned_on_test_track", "line_tuned_on_test_track_keys"}
    assert all(set(v) == {"nominal", "strict_wall"} for v in res["rows"].values())
    md = render_markdown(res)
    assert "SURROGATE SIMULATOR ONLY" in md and "nn vs line_untuned [nominal]" in md and res["environment"] == "sim"
