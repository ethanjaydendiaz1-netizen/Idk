import numpy as np, tempfile
from velocity.sim import tracks
from velocity.sim.vehicle import VehicleParams
from velocity.knowledge.kb import KnowledgeBase
from velocity.discovery.audit import TrackAuditor
from velocity.discovery.airtime import AirtimePolicy, min_clear_speed, min_airtime, jump_airtime
from velocity.discovery.exploit_engine import ExploitEngine
from velocity.track.route import Route
from velocity.learning.evaluate import Scenarios, optimize_route, RouteEvaluator

VP = VehicleParams()


def test_audit_finds_mapper_mistake_cut_but_not_in_clean_track():
    rep = TrackAuditor(tracks.get("cut")).run()
    assert rep.offcorridor_segments and rep.offcorridor_segments[0]["skipped_route_m"] > 200
    assert rep.unguarded
    clean = TrackAuditor(tracks.get("tech")).run()
    assert not clean.offcorridor_segments and not clean.jumps


def test_audit_finds_feasible_jump_and_estimates_minimum_airtime():
    rep = TrackAuditor(tracks.get("jump")).run()
    j = rep.jumps[0]
    assert j.feasible and 45 < j.u_min < 49 and j.gap == 50
    assert abs(j.min_airtime - jump_airtime(min_clear_speed(50, 0.25), 0.25)) < 0.02
    assert rep.jump_saving_m > 100


def test_infeasible_jump_is_rejected():
    rep = TrackAuditor(tracks.get("jump")).run()   # gap 50 feasible; widen it so run-up cannot clear it
    w = tracks.jump(gap=140.0)
    j = TrackAuditor(w).jump_candidates()
    assert j and not j[0].feasible


def test_airtime_policy_demands_large_gain_for_extra_airtime():
    p = AirtimePolicy()
    assert not p.accept(29.9, 1.3, 30.0, 0.0)[0]       # 0.1 s gain for 1.3 s extra airtime: rejected
    assert p.accept(24.0, 1.3, 30.0, 0.0)[0]           # 6 s gain: accepted
    assert p.accept(29.9, 0.0, 30.0, 0.0)[0]           # no extra airtime: any real gain accepted


def test_exploit_engine_end_to_end_on_cut_is_validated_and_flagged_correctly():
    w = tracks.get("cut"); kb = KnowledgeBase(); eng = ExploitEngine(w, VP, kb)
    hyps = eng.hypotheses(eng.audit())
    assert hyps and kb.get(hyps[0].kb_id)["status"] == "hypothesis"     # born unverified
    base = Route.intended(w)
    z, f, _, sp, _ = optimize_route(w, base, VP, Scenarios.make(2, seed=5), generations=6, popsize=10)
    res = RouteEvaluator(w, base, VP, sp, Scenarios.make(10, seed=1)).detailed(z)
    r = eng.test(hyps[0], {"times": res.time[0], "air": 0.0}, generations=8, popsize=10, confirm_seeds=(11, 22, 33), S_confirm=6)
    assert r["flags"]["valid_complete_run"] and r["flags"]["performance_improving"]
    assert r["flags"]["rule_compliant"] is False                         # never from the simulator
    e = kb.get(hyps[0].kb_id)
    assert e["environment"] == "sim" and e["flags"]["rule_compliant"] is False


def test_failed_hypothesis_is_preserved_in_failure_knowledge():
    w = tracks.get("cut"); kb = KnowledgeBase(); eng = ExploitEngine(w, VP, kb)
    h = eng.hypotheses(eng.audit())[0]
    h.route = Route.from_points("bad", np.array([[0, 0], [10, 0], [20, 0]], float), 5.0)   # cannot finish
    r = eng.test(h, {"times": np.full(10, 25.0), "air": 0.0}, generations=2, popsize=6, confirm_seeds=(1, 2, 3), S_confirm=4)
    assert not r["flags"]["observed"] and kb.find(kind="failure")
