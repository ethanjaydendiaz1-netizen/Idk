"""Continuous improvement loop (spec 4.4):
evaluate champion -> find weaknesses -> prioritise targets -> generate candidates -> controlled experiments ->
keep only verified improvements -> update knowledge base -> repeat."""
from __future__ import annotations
import numpy as np
from ..sim.world import World
from ..sim.vehicle import VehicleParams
from ..track.route import Route
from ..control.line_policy import LineParamSpace
from ..learning.evaluate import RouteEvaluator, Scenarios, optimize_route, optimize_masked
from ..knowledge.kb import KnowledgeBase
from .champions import ChampionRegistry
from .experiment import ExperimentManager
from .mistakes import analyze
from .prioritize import Opportunity, prioritize, section_potential
from .runlog import record_run
from .stats import compare


class ImprovementLoop:
    def __init__(self, world: World, vp: VehicleParams, kb: KnowledgeBase, registry: ChampionRegistry, route: Route | None = None,
                 airtime_weight=0.15):
        self.w, self.vp, self.kb, self.reg = world, vp, kb, registry
        self.route = route or Route.intended(world)
        self.space = LineParamSpace(self.route)
        self.exps = ExperimentManager(kb)
        self.aw = airtime_weight
        self.cycle_no = 0

    def _times(self, z, seed, S=12):
        res = RouteEvaluator(self.w, self.route, self.vp, self.space, Scenarios.make(S, seed=seed), airtime_weight=self.aw).detailed(z)
        return res.time[0], res

    def bootstrap(self, generations=20, popsize=12, seed=0):
        z, f, _, _, _ = optimize_route(self.w, self.route, self.vp, Scenarios.make(3, seed=seed + 1), generations=generations,
                                       popsize=popsize, seed=seed, airtime_weight=self.aw, space=self.space)
        t, _ = self._times(z, seed=1000)
        return self.reg.try_promote(self.w.name, "bootstrap", z, t, self.route.name)

    def _ref_speed(self):
        r = self.route
        d = np.diff(np.unwrap(r.heading)) / r.ds
        kap = np.abs(np.concatenate([[d[0]], d]))
        v = np.minimum(0.92 * self.vp.vmax, np.sqrt(1.15 * self.vp.lat_g / np.maximum(kap, 1e-4)))
        return lambda a, b: float(np.mean(v[(r.s >= a) & (r.s < b)]))

    def cycle(self, generations=14, popsize=12, seed=None):
        self.cycle_no += 1
        seed = seed if seed is not None else 500 + self.cycle_no
        champ = self.reg.current(self.w.name)
        z = np.array(champ["z"])
        scen_log = Scenarios.make(1, seed=seed)
        old_log = record_run(self.w, self.route, self.space, z, self.vp, scen_log)
        # 1-2. weaknesses -> prioritised opportunities
        pot = [p for p in section_potential(old_log, self._ref_speed()) if p[0] >= 30]   # standing-start window is not a line problem
        opps = [Opportunity(f"sec{a:.0f}-{b:.0f}", "section", p * 0.5, 0.5, cost=1.0, uncertainty=0.3, payload=(a, b)) for a, b, p in pot]
        ranked = prioritize(opps, old_log["time"], top=3)
        if not ranked:
            return {"cycle": self.cycle_no, "note": "no opportunity above threshold", "promoted": False}
        # 3. candidate: re-optimise only the knots covering the target sections (+ speed-profile parameters)
        free = np.zeros(self.space.D, bool)
        kx = np.linspace(0, self.route.M - 1, self.space.K)
        for o in ranked:
            a, b = o.payload
            idx = (self.route.s[np.minimum(kx.astype(int), self.route.M - 1)] >= a - 30) & (self.route.s[np.minimum(kx.astype(int), self.route.M - 1)] <= b + 30)
            free[: self.space.K] |= idx
        free[self.space.K:] = True
        zc, f, hist, _ = optimize_masked(self.w, self.route, self.vp, Scenarios.make(3, seed=seed + 7), z, free, generations, popsize,
                                         seed=seed, airtime_weight=self.aw, space=self.space)
        # 4. controlled experiment: candidate vs champion, identical fresh scenarios
        t_c, _ = self._times(zc, seed=seed + 31)
        t_ch, _ = self._times(z, seed=seed + 31)
        exp = self.exps.new(f"cand-c{self.cycle_no}", self.w.name, [f"knots in {[o.id for o in ranked]}", "speed profile params"],
                            {"scenario_seed": seed + 31, "n": len(t_c)}, {"generations": generations, "popsize": popsize, "seed": seed})
        exp.completion_times = t_c.tolist()
        cmp_ = self.exps.conclude(exp, t_ch)
        promo = self.reg.try_promote(self.w.name, f"cycle{self.cycle_no}", zc, t_c, self.route.name, baseline_times=t_ch)
        # 5. knowledge: mistake analysis of old vs new + evidence
        new_log = record_run(self.w, self.route, self.space, zc, self.vp, scen_log)
        findings = analyze(old_log, new_log, top=3) if new_log["finished"] and old_log["finished"] else []
        for o in ranked:
            eid = self.kb.add("driving", f"Re-optimise line {o.id}", f"Re-optimising the line/speed parameters around {o.id} reduces lap time.", "sim", self.w.name,
                              {"section": o.payload, "potential_s": o.potential_gain_s})
            self.kb.add_evidence(eid, exp.id, cmp_.verdict == "A_faster", cmp_.reason, {"median_gain": cmp_.median_gain, "p": cmp_.p_value})
        if cmp_.verdict != "A_faster":
            self.kb.record_failure(f"No gain: cycle {self.cycle_no}", f"Targeted search on {[o.id for o in ranked]} gave no verified gain ({cmp_.reason}).", exp.id, self.w.name)
        return {"cycle": self.cycle_no, "targets": [(o.id, round(o.potential_gain_s, 2), round(o.score, 3)) for o in ranked],
                "champion_median": float(np.median(t_ch)), "candidate_median": float(np.median(t_c)), "comparison": cmp_.reason,
                "promoted": promo["promoted"], "findings": [(round(f.s0), round(f.s1), round(f.time_lost, 2), f.cause) for f in findings]}
