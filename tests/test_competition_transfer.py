import numpy as np, pytest, tempfile
from velocity.sim import tracks
from velocity.sim.vehicle import VehicleParams
from velocity.track.route import Route
from velocity.control.line_policy import LineParamSpace
from velocity.learning.evaluate import RouteEvaluator, SectionedEvaluator, Scenarios
from velocity.research.ranking import PolicyPool, PolicyEntry, Competition
from velocity.research.transfer import transplant, evaluate_transfer, integrate_strategy, dependency_matrix, transfer_matrix
from velocity.research.store import ResearchStore
from velocity.control.switcher import drive_hybrid

VP = VehicleParams()


def setup(S=6):
    w = tracks.get("tech"); r = Route.intended(w); sp = LineParamSpace(r); pool = PolicyPool()
    for n, g in (("slow", 0.65), ("mid", 0.85), ("fast", 1.05)):
        pool.add(PolicyEntry.single(n, sp.default(g_scale=g), r.length, origin="manual"))
    return w, r, sp, pool, Competition(w, r, VP, sp, pool, S=S)


def test_sectioned_policy_is_identical_to_line_policy_when_sections_agree():
    w = tracks.get("tech"); r = Route.intended(w); sp = LineParamSpace(r); sc = Scenarios.make(3, seed=2)
    z = sp.default(g_scale=0.9); z[:sp.K] += np.random.default_rng(0).normal(0, .05, sp.K)
    a = RouteEvaluator(w, r, VP, sp, sc).detailed(z).time
    ev = SectionedEvaluator(w, r, VP, sp, sc)
    assert np.allclose(a, ev.detailed_sections(np.array([[z]]), [0, r.length]).time)
    assert np.allclose(a, ev.detailed_sections(np.array([[z, z, z]]), [0, 400, 800, r.length]).time, atol=1e-6)


def test_checkpoint_splits_are_recorded_and_monotone():
    w, r, sp, pool, comp = setup(3)
    res = comp.run_entry(pool["mid"])
    s = res.splits[0, 0]
    assert len(s) == len(w.gates) and np.all(np.diff(s) > 0) and abs(s[-1] - res.time[0, 0]) < 1e-9


def test_pool_policies_are_immutable():
    *_, pool, _ = setup()
    with pytest.raises(ValueError):
        pool.add(PolicyEntry.single("mid", [0.0], 1.0))


def test_ranking_uses_measured_time_and_puts_invalid_last():
    w, r, sp, pool, comp = setup()
    bad = sp.default(g_scale=1.2, ld0=2.0, kv=0.0); bad[:sp.K] = 1.0                         # hugs the wall: hits/DNF
    pool.add(PolicyEntry.single("wall_hugger", bad, r.length))
    comp.evaluate(); table = comp.rank(persist=False)
    valid = [t for t in table if t["valid"]]
    assert [t["name"] for t in table][: len(valid)] == [t["name"] for t in valid]             # invalid after valid
    assert all(valid[i]["median"] + .5 * valid[i]["std"] <= valid[i + 1]["median"] + .5 * valid[i + 1]["std"] + 1e-9 for i in range(len(valid) - 1))
    rep = comp.reports["mid"]
    assert len(rep.gate_splits) == len(w.gates) and len(rep.section_times) == len(comp.edges) - 1 and abs(sum(rep.section_times) - rep.median) < 0.6


def test_ranking_persists_and_answers_the_seven_questions_from_data():
    w, r, sp, pool, comp = setup()
    st = ResearchStore(tempfile.mkdtemp()); comp.store = st
    comp.evaluate(); comp.rank(); ans = comp.answers(champion_times=comp.reports["mid"].times)
    assert len(st.rankings.read_all()[0]) == 1
    assert ans["1_best_policy"] in pool.names() and ans["2_most_consistent"] in pool.names() and ans["3_problem_sections"]
    assert ans["6_vs_champion"]["mid"] == "inconclusive" and "no benchmark" in ans["7_benchmark"]
    ans2 = comp.answers(benchmark_ms=30000, benchmark_source="https://example.org/x")
    assert ans2["7_benchmark"]["gap_pct"] > 0


def test_transplant_builds_new_entry_and_leaves_originals_untouched():
    w, r, sp, pool, comp = setup()
    before = {n: (list(map(list, e.zs)), list(e.bounds)) for n, e in pool.entries.items()}
    c = transplant(pool["slow"], pool["fast"], 300, 600, "slow<-fast")
    assert c.parents == ["slow", "fast"] and c.nsec >= 3 and c.bounds[0] == 0 and c.bounds[-1] == r.length
    assert before == {n: (list(map(list, e.zs)), list(e.bounds)) for n, e in pool.entries.items()}


def test_every_combination_is_tested_independently_and_recorded():
    w, r, sp, pool, comp = setup(8)
    st = ResearchStore(tempfile.mkdtemp())
    out = evaluate_transfer(comp, pool["slow"], pool["fast"], 0, 400, S=8, store=st)
    assert out["verdict"] in ("helps", "no_effect", "hurts") and "times_candidate" in out
    assert st.kb.find(kind="policy")
    garbage = sp.default(g_scale=0.55, brake_scale=0.5, ld0=3.0, kv=0.0)
    garbage[:sp.K] = np.where(np.arange(sp.K) % 2 == 0, 0.02, 0.98)                          # zig-zags wall to wall
    pool.add(PolicyEntry.single("garbage", garbage, r.length))
    assert evaluate_transfer(comp, pool["mid"], pool["garbage"], 0, 400, S=8)["verdict"] != "helps"


def test_integration_measures_dependency_cost_and_only_reports_verified_gains():
    w, r, sp, pool, comp = setup(8)
    out = integrate_strategy(comp, generations=2, popsize=6, S_held=8)
    assert np.isclose(out["dependency_cost_s"], out["actual_stitched_median"] - out["predicted_sum_of_best_sections"])
    held = {row["name"]: row for row in out["rows"]}
    for n in out["verified_better"]:
        assert held[n]["vs_best_single"] == "A_faster" and held[n]["gain_vs_best_single_s"] > 0
    assert set(out["entries"]) == {"stitched", "stitched+boundary_repair", "stitched+repair+polish"} and out["best_single"] in pool.names()


def test_perturbing_one_section_changes_downstream_sections():
    w, r, sp, pool, comp = setup(4)
    dm = dependency_matrix(comp, pool["mid"], n_perturb=8)
    M = np.array(dm["coupling_std_s"])
    assert np.all(np.diag(M) > 0) and M[np.triu_indices(len(M), 1)].max() > 0                # coupling is measured, not assumed
    # planning looks ahead (pure-pursuit lookahead + backward braking pass), so some influence legitimately flows upstream,
    # but it is much weaker than the downstream effect of the same perturbation
    assert M[np.tril_indices(len(M), -1)].max() < M[np.triu_indices(len(M), 1)].max()


def test_switcher_hands_back_control_and_finishes_under_severe_disturbance():
    w = tracks.get("tech"); r = Route.intended(w); sp = LineParamSpace(r)
    out = drive_hybrid(w, r, VP, sp.default(g_scale=0.85), sp, {"dy": -7.0, "dpsi": -0.7, "u": 35.0}, use_mpc=True)
    assert out["finished"] and out["mpc_ticks"] < 2000                                       # regression: MPC once stalled forever here


def test_transfer_matrix_tests_every_ordered_pair_on_every_section():
    w, r, sp, pool, comp = setup(8)
    rows = transfer_matrix(comp, names=["slow", "fast"], S=8)
    assert len(rows) == (len(comp.edges) - 1) * 2 and all(x["verdict"] in ("helps", "no_effect", "hurts") for x in rows)
    assert {(x["recipient"], x["donor"]) for x in rows} == {("slow", "fast"), ("fast", "slow")}
