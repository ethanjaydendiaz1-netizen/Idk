"""Common policy interface (NN + line follower -> evaluation, ranking, vault) and the real-game CLI workflow as a MOCK dry run."""
import json, os, subprocess, sys, tempfile
import numpy as np
from velocity.sim.procedural import random_track_v2
from velocity.sim.vehicle import VehicleParams
from velocity.track.route import Route
from velocity.integration.sim_adapter import SimGame
from velocity.learning.evaluate import RouteEvaluator, Scenarios
from velocity.learning.nn_train2 import rollout_batch, track_for
from velocity.policy_api import DrivingPolicy, NNPolicy, LineFollowerPolicy, evaluate, rank, promote
from velocity.research.vault import ChampionVault

ROOT = os.path.dirname(os.path.dirname(__file__))
POLICY = os.path.join(ROOT, "runs", "nn2", "digital_s0", "policy.json")


def test_both_policy_kinds_satisfy_one_interface_and_match_their_batched_evaluation():
    w, r, feat = track_for(700_004)
    nn = NNPolicy(POLICY, r, mu=feat.mu)
    lf = LineFollowerPolicy(w, r)
    assert isinstance(nn, DrivingPolicy) and isinstance(lf, DrivingPolicy) and nn.kind == "nn_v2" and lf.kind == "line_follower"
    mk = lambda i: SimGame(w, VehicleParams(), dt=0.02)
    t_nn, t_lf = evaluate(nn, mk, runs=2), evaluate(lf, mk, runs=2)
    ref_nn = rollout_batch(nn.theta[None], 700_004, nn.policy["spec"], Scenarios.make(1))["time"][0, 0]
    sp = lf.space
    ref_lf = RouteEvaluator(w, r, VehicleParams(), sp, Scenarios.make(1)).detailed(lf.z).time[0, 0]
    assert np.allclose(t_nn, ref_nn, atol=1e-6) and np.allclose(t_lf, ref_lf, atol=1e-6)      # same code path as training/evaluation
    order = rank({"nn": t_nn, "line": t_lf, "dnf": [np.inf, np.inf]})
    assert order[-1]["name"] == "dnf" and order[0]["median"] <= order[1]["median"]
    assert nn.describe()["policy_sha256"] and nn.describe()["environment_trained"] == "sim"


def test_nn_policies_go_through_the_same_vault_protection_as_line_champions():
    w, r, feat = track_for(700_004)
    v = ChampionVault(tempfile.mkdtemp(), min_runs=8)
    nn = NNPolicy(POLICY, r, mu=feat.mu)
    few = promote(v, "rnd2_700004", nn, [25.0] * 4)
    assert not few["promoted"] and few["decision"] == "experimental"                 # insufficient runs: kept, not promoted
    times = 25.0 + np.random.default_rng(0).normal(0, 0.02, 12)
    ok = promote(v, "rnd2_700004", nn, times)
    assert ok["promoted"]
    cur = v.current("rnd2_700004")
    assert cur["config"]["policy"]["kind"] == "nn_v2" and np.allclose(cur["z"], nn.theta) and cur["environment"]["environment"] == "sim"
    lf = LineFollowerPolicy(w, r)
    slower = promote(v, "rnd2_700004", lf, times + 3.0)
    assert not slower["promoted"]


def test_real_game_cli_workflow_dry_run_against_mock_is_labelled_mock():
    d = tempfile.mkdtemp()
    run = lambda *a: subprocess.run([sys.executable, "-m", "velocity", *a], cwd=ROOT, capture_output=True, text=True, timeout=300)
    o = run("real-probe", "--mock", "proving_ground", "--out", os.path.join(d, "frame.json")); assert o.returncode == 0, o.stderr
    o = run("real-record", "--mock", "700001", "--frame", os.path.join(d, "frame.json"), "--halfw", "8", "--out", os.path.join(d, "route.json"))
    assert o.returncode == 0, o.stderr
    o = run("real-run", POLICY, "--mock", "700001", "--frame", os.path.join(d, "frame.json"), "--route", os.path.join(d, "route.json"), "--laps", "2", "--root", d)
    assert o.returncode == 0 and "2/2 laps finished" in o.stdout, o.stdout + o.stderr
    rd = [os.path.join(d, x) for x in os.listdir(d) if x.endswith("_policy")][0]
    h = json.load(open(os.path.join(rd, "header.json")))
    assert h["environment"] == "mock" and h["run_category"] == "offline_simulation" and h["policy_sha256"]
    o = run("real-compare", rd, "--generations", "3"); assert o.returncode == 0, o.stderr
    c = json.load(open(os.path.join(rd, "sim_compare.json")))
    assert c["environment"] == "mock" and c["default_params_median_abs_err_at_horizon"]["u_mps"] < 0.2     # mock IS the simulator
    o = run("real-run", POLICY, "--frame", os.path.join(d, "nope.json"), "--route", os.path.join(d, "route.json"))
    assert o.returncode == 2                                                          # no probed frame: refuses to drive
