import numpy as np, pytest, tempfile
from velocity.knowledge.kb import KnowledgeBase
from velocity.research.stats import compare
from velocity.research.champions import ChampionRegistry
from velocity.benchmark.wr import Benchmark, gap_report
from velocity.benchmark.rules import RunProvenance, submission_verdict


def test_hypothesis_needs_three_distinct_experiments_to_become_fact():
    kb = KnowledgeBase(); e = kb.add("driving", "t", "c")
    assert kb.add_evidence(e, "x1", True, "a") == "hypothesis"
    assert kb.add_evidence(e, "x1", True, "dup same experiment") == "hypothesis"   # duplicates do not count
    kb.add_evidence(e, "x2", True, "b")
    assert kb.add_evidence(e, "x3", True, "c") == "fact"


def test_contradiction_refutes_and_driving_rules_only_facts():
    kb = KnowledgeBase(); e = kb.add("driving", "t", "c")
    kb.add_evidence(e, "a", False, "no"); assert kb.add_evidence(e, "b", False, "no") == "refuted"
    assert kb.driving_rules() == []


def test_sim_evidence_cannot_make_rule_compliant_or_real_fact():
    kb = KnowledgeBase(); e = kb.add("exploit", "t", "c", environment="sim")
    with pytest.raises(ValueError):
        kb.set_flag(e, "rule_compliant", True, "some rules")
    r = kb.add("exploit", "t2", "c", environment="real_game")
    with pytest.raises(ValueError):
        kb.set_flag(r, "rule_compliant", True)          # no rules reference
    kb.set_flag(r, "rule_compliant", True, "Nadeo rules 2026-12-06")


def test_history_is_append_only():
    kb = KnowledgeBase(); e = kb.add("track", "t", "c")
    kb.add_evidence(e, "a", True, "x")
    assert len(kb.history(e)) >= 2


def test_one_lucky_run_is_not_enough():
    a = np.array([29.0, 31.0, 31.0]); b = np.array([30.0, 30.5, 31.2])
    assert compare(a, b).verdict == "inconclusive"
    rng = np.random.default_rng(0)
    assert compare(30 + rng.normal(0, .05, 12), 30.5 + rng.normal(0, .05, 12)).verdict == "A_faster"


def test_dnf_never_beats_a_finish():
    a = np.full(10, np.inf); b = np.full(10, 30.0)
    assert compare(a, b).verdict != "A_faster"


def test_champion_cannot_be_replaced_without_verified_improvement():
    reg = ChampionRegistry(tempfile.mkdtemp()); rng = np.random.default_rng(1)
    assert reg.try_promote("t", "v1", [0.1], 30 + rng.normal(0, .05, 12), "r")["promoted"]
    assert not reg.try_promote("t", "worse", [0.2], 31 + rng.normal(0, .05, 12), "r")["promoted"]
    assert not reg.try_promote("t", "lucky", [0.3], 30 + rng.normal(0, .05, 12), "r")["promoted"]   # same distribution
    assert reg.try_promote("t", "better", [0.4], 29.5 + rng.normal(0, .05, 12), "r")["promoted"]
    assert [h[1] for h in reg.history("t")] == ["v1", "better"]


def test_benchmark_requires_source_and_engine_runs_are_not_submittable():
    with pytest.raises(ValueError):
        Benchmark("A01", "TMX", 20000, "", "2026-12-06")
    b = Benchmark("A01", "TMX", 20000, "https://example.org/x", "2026-12-06", splits_ms=(10000, 20000))
    g = gap_report(21000, (10600, 21000), b)
    assert g.diff_ms == 1000 and g.worst_sections == [0, 1] or g.worst_sections[0] == 0
    ok, why = submission_verdict(RunProvenance("tm2020_openplanet"))
    assert not ok and "human leaderboards" in why
    assert not submission_verdict(RunProvenance("sim"))[0]
