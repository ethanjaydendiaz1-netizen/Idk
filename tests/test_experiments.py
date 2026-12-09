import os, tempfile
import numpy as np, pytest
from velocity.sim import tracks
from velocity.sim.vehicle import VehicleParams
from velocity.track.route import Route
from velocity.control.line_policy import LineParamSpace
from velocity.research.store import ResearchStore
from velocity.research.generator import ExperimentGenerator, ExperimentSpec
from velocity.research.scheduler import ExperimentScheduler
from velocity.research.runner import ExperimentRunner, make_ctx, GameInstancePool, InstanceBusy, derive_seeds
from velocity.research.engine import ResearchEngine
from velocity.research.mistakes import Finding
from velocity.research.runlog import record_run
from velocity.learning.evaluate import Scenarios
from velocity.perf import benchmark_throughput

VP = VehicleParams()
SOURCES = {"mistake", "weak_section", "model_uncertainty", "failed_shortcut", "alternative_trajectory", "policy_disagreement", "unexplored_geometry", "unusual_behavior"}


def ctx(**kw):
    w = tracks.get("tech"); r = Route.intended(w); sp = LineParamSpace(r)
    return make_ctx("tech", VP, sp.default(g_scale=0.8), generations=3, popsize=8, S=8, **kw)


def spec(a=300.0, b=400.0):
    return ExperimentSpec("section_reopt", "reopt", "weak_section", {"section": [a, b]}, 0.5, 0.4, 0.1)


# ---------------------------------------------------------------- generation
def test_every_generated_spec_has_a_stated_objective_and_known_source():
    gen = ExperimentGenerator(33.0)
    w = tracks.get("tech"); r = Route.intended(w); sp = LineParamSpace(r)
    log = record_run(w, r, sp, sp.default(g_scale=0.8), VP, Scenarios.make(1))
    log["w"] = np.where((log["s"] > 500) & (log["s"] < 540), 8.0, log["w"])                  # inject a sideslip anomaly
    specs = gen.from_mistakes([Finding(100, 130, 0.4, "over_braking", {}, "x", "brake later")]) + gen.from_weak_sections(log, lambda a, b: 60.0) \
        + gen.from_unusual_behavior(log) + gen.from_model_uncertainty(["kdrag"], trust=0.4)
    assert specs and all(s.objective.strip() and s.source in SOURCES for s in specs)
    assert {s.source for s in specs} >= {"mistake", "weak_section", "unusual_behavior", "model_uncertainty"}
    assert spec(300, 400).family == spec(300.02, 400.04).family != spec(500, 600).family     # the QUESTION is seed- and noise-independent


# ---------------------------------------------------------------- scheduling
def test_scheduler_skips_trivial_duplicate_over_budget_and_disproven():
    cheap = ExperimentSpec("section_reopt", "a", "weak_section", {"section": [100.0, 130.0]}, 1.0, 0.5, 0.1)
    dup = ExperimentSpec("section_reopt", "dup", "weak_section", {"section": [100.0, 130.0]}, 1.0, 0.5, 0.1)
    trivial = ExperimentSpec("section_reopt", "t", "weak_section", {"section": [200.0, 230.0]}, 0.001, 0.9, 0.1)
    big = ExperimentSpec("section_reopt", "big", "weak_section", {"section": [300.0, 330.0]}, 3.0, 0.5, 50.0)
    dis = ExperimentSpec("section_reopt", "dis", "mistake", {"section": [400.0, 430.0]}, 3.0, 0.5, 0.1)
    recs = [{"spec": {"family": dis.family}, "status": "completed", "result": {"verdict": "inconclusive"}}] * 2
    todo, skipped, spent = ExperimentScheduler(recs).plan([cheap, dup, trivial, big, dis], budget_k_rollouts=1.0, lap_time=33.0)
    why = {s.objective: w for s, w in skipped}
    assert [s.objective for s in todo] == ["a"] and spent <= 1.0
    assert "duplicate" in why["dup"] and "trivial" in why["t"] and "budget" in why["big"] and "disproven" in why["dis"]


def test_scheduler_does_not_retest_questions_already_answered_positively():
    s = spec()
    recs = [{"spec": {"family": s.family}, "status": "completed", "result": {"verdict": "A_faster"}}]
    todo, skipped, _ = ExperimentScheduler(recs).plan([s], 5.0, 33.0)
    assert not todo and "already answered" in skipped[0][1]


def test_value_ranking_prefers_high_value_per_cost():
    hi = ExperimentSpec("section_reopt", "hi", "weak_section", {"section": [1.0, 2.0]}, 2.0, 0.5, 0.2)
    lo = ExperimentSpec("section_reopt", "lo", "weak_section", {"section": [3.0, 4.0]}, 0.3, 0.2, 1.0)
    info = ExperimentSpec("calibration", "info", "model_uncertainty", {"names": ["a0"]}, 0.0, 0.8, 0.6, info_gain=0.9)
    assert hi.score > lo.score and info.score > lo.score                                     # information has value even with zero direct gain


# ---------------------------------------------------------------- reproducibility & safety
def test_experiment_record_is_complete_reproducible_and_independently_verifiable():
    st = ResearchStore(tempfile.mkdtemp()); run = ExperimentRunner(st, ctx())
    rec = run.run(spec())
    for k in ("seeds", "policy_version", "track", "config", "env_version", "duration_s", "result", "base_z", "category", "assistance", "spec"):
        assert k in rec and rec[k] is not None, k
    assert rec["env_version"]["sim_model"] and rec["category"] == "offline_simulation" and rec["duration_s"] > 0
    stored = st.all_experiments()[0][0]
    assert stored["id"] == rec["id"] and stored["seeds"] == rec["seeds"]
    v = run.verify(rec["id"])
    assert v["identical"] and v["max_abs_diff"] == 0.0


def test_failed_experiment_is_recorded_and_leaves_knowledge_and_champion_untouched():
    root = tempfile.mkdtemp(); eng = ResearchEngine(root, "tech", generations=3, popsize=8, S=8); eng.bootstrap(generations=4)
    n_kb, champ = len(eng.store.kb.find()), eng.champion()["version"]
    run = ExperimentRunner(eng.store, eng._ctx())
    rec = run.run(ExperimentSpec("section_reopt", "boom", "mistake", {"section": "not-a-range"}))
    assert rec["status"] == "errored" and "error" in rec["result"]
    assert len(eng.store.kb.find()) == n_kb and eng.champion()["version"] == champ
    assert eng.store.all_experiments()[0][-1]["status"] == "errored"                        # the failure itself is kept


def test_parallel_workers_give_the_same_answers_as_serial():
    specs = [spec(300, 400), spec(500, 600)]
    st1, st2 = ResearchStore(tempfile.mkdtemp()), ResearchStore(tempfile.mkdtemp())
    a = [ExperimentRunner(st1, ctx()).run(s) for s in specs]
    b = ExperimentRunner(st2, ctx()).run_parallel(specs, workers=2)
    for x, y in zip(a, b):
        assert x["result"]["times_candidate"] == y["result"]["times_candidate"] and x["seeds"] == y["seeds"]
    assert st2.compute_totals()["experiments"] == 2


def test_one_game_instance_can_never_be_shared_between_experiments():
    pool = GameInstancePool(["game-A"])
    with pool.acquire() as g:
        assert g == "game-A"
        with pytest.raises(InstanceBusy):
            with pool.acquire():
                pass
    with pool.acquire():
        pass


def test_batching_is_measurably_more_efficient():
    r = benchmark_throughput(tracks.get("tech"), batch_sizes=(1, 64), steps=60)
    assert r["rows"][1]["car_steps_per_s"] > 3 * r["rows"][0]["car_steps_per_s"] and "not used" in r["gpu"]


# ---------------------------------------------------------------- the autonomous cycle
def test_autonomous_cycles_persist_across_restart_and_do_not_repeat_answered_questions():
    root = tempfile.mkdtemp()
    e1 = ResearchEngine(root, "tech", generations=3, popsize=8, S=10)
    assert e1.bootstrap(generations=6)["promoted"]
    c1 = e1.cycle(budget_k_rollouts=0.8)
    assert c1["completed"] and all(s == "completed" for _, s, _ in c1["completed"]) and os.path.isdir(c1["backup"])
    ver = e1.champion()["version"]
    e2 = ResearchEngine(root, "tech", generations=3, popsize=8, S=10)                       # "restart"
    assert e2.champion()["version"] == ver and len(e2.store.all_experiments()[0]) == len(c1["completed"])
    assert e2.bootstrap()["bootstrapped"] is False
    c2 = e2.cycle(budget_k_rollouts=0.8, seed=501)
    recs = e2.store.all_experiments()[0]
    n1 = len(c1["completed"])
    answered = {r["spec"]["family"] for r in recs[:n1] if r.get("result", {}).get("verdict") == "A_faster"}     # answered in cycle 1
    ran2 = {r["spec"]["family"] for r in recs[n1:]}
    assert not (answered & ran2)                                                             # nothing already answered positively is re-run
    assert e2.champion()["version"] >= ver
    for p in c2["promotions"]:
        assert p["decision"] in ("promote", "reject", "experimental")                        # every candidate went through the vault
