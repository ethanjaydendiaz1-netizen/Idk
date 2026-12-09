"""Automated experiment generation (spec 6.1). Every spec has an objective, a source, and expected value inputs.
There is deliberately no 'random variation' generator: an experiment that cannot state what it is meant to learn is not created."""
from __future__ import annotations
import hashlib, json
from dataclasses import dataclass, field, asdict
import numpy as np
from .prioritize import section_potential

INFO_WEIGHT = 0.5      # seconds-equivalent value of one unit of information gain


@dataclass
class ExperimentSpec:
    kind: str                  # section_reopt | transplant | hypothesis | calibration | anomaly_probe
    objective: str
    source: str                # mistake | weak_section | model_uncertainty | failed_shortcut | alternative_trajectory | policy_disagreement | unexplored_geometry | unusual_behavior
    params: dict = field(default_factory=dict)
    expected_gain_s: float = 0.0
    p_success: float = 0.3
    cost: float = 1.0          # thousands of rollouts
    info_gain: float = 0.0     # 0..1: how much a result (either way) would reduce uncertainty
    relevance: float = 1.0
    generalizes: float = 0.0

    @property
    def family(self) -> str:
        """Identity of the QUESTION being asked (seed-independent): used to avoid re-testing disproven hypotheses."""
        return hashlib.sha1(json.dumps([self.kind, _round(self.params)], sort_keys=True, default=str).encode()).hexdigest()[:12]

    @property
    def score(self) -> float:
        return ((self.expected_gain_s * self.p_success * self.relevance * (1 + 0.5 * self.generalizes) + INFO_WEIGHT * self.info_gain)
                / max(self.cost, 1e-6))

    def to_dict(self):
        d = asdict(self); d["family"] = self.family; d["score"] = self.score
        return d


def _round(o):
    if isinstance(o, (int, float)) and not isinstance(o, bool):
        return round(float(o), 1)
    if isinstance(o, dict):
        return {k: _round(v) for k, v in sorted(o.items())}
    if isinstance(o, (list, tuple)):
        return [_round(v) for v in o]
    return o


class ExperimentGenerator:
    def __init__(self, lap_time: float, generations=12, popsize=10, S=10, train=3):
        self.lap, self.g, self.p, self.S, self.tr = lap_time, generations, popsize, S, train

    def _cost(self, extra_evals=0):
        return (self.g * self.p * self.tr + 2 * self.S + extra_evals) / 1000.0

    def from_mistakes(self, findings):
        return [ExperimentSpec("section_reopt", f"Test whether re-optimising the line near s={f.s0:.0f}-{f.s1:.0f} removes the '{f.cause}' loss "
                               f"({f.time_lost:.2f}s). Hypothesis: {f.hypothesis}", "mistake", {"section": [f.s0, f.s1], "cause": f.cause},
                               0.5 * f.time_lost, 0.4 if f.cause != "unexplained" else 0.25, self._cost(), 0.3, 1.0, 0.1) for f in findings]

    def from_weak_sections(self, run_log, ref_speed_fn, top=4):
        pot = sorted(section_potential(run_log, ref_speed_fn), key=lambda x: -x[2])
        return [ExperimentSpec("section_reopt", f"Section s={a:.0f}-{b:.0f} is {p:.2f}s slower than the physical reference speed; re-optimise it.",
                               "weak_section", {"section": [a, b], "cause": "weak"}, 0.5 * p, 0.45, self._cost(), 0.2)
                for a, b, p in pot[:top] if a >= 30]

    def from_model_uncertainty(self, poorly_identified, trust=None):
        specs = []
        for n in poorly_identified:
            specs.append(ExperimentSpec("calibration", f"Parameter '{n}' is poorly identified; run protocols that excite it and refit.",
                                        "model_uncertainty", {"names": [n]}, 0.0, 0.8, 0.6, 0.8, 1.0, 1.0))
        if trust is not None and trust < 0.7:
            specs.append(ExperimentSpec("calibration", f"Model trust is {trust:.2f}; refit all calibratable parameters.", "model_uncertainty",
                                        {"names": "all"}, 0.0, 0.8, 1.0, 1.0, 1.0, 1.0))
        return specs

    def from_failed_shortcuts(self, kb, attempts):
        """Failed hypotheses get ONE structured retry with a different search budget, then the scheduler treats them as disproven."""
        out = []
        for e in kb.find(kind="exploit", environment="sim"):
            fl = e["flags"]
            if e["data"].get("kind") in ("geometry_cut", "jump") and not fl.get("valid_complete_run") and attempts.get(e["id"], 0) < 2:
                out.append(ExperimentSpec("hypothesis", f"Retry '{e['title']}' with a larger search budget (previous attempt did not produce a valid run).",
                                          "failed_shortcut", {"hypothesis_id": e["id"], "generations": self.g * 2}, e["data"].get("expected_gain_s", 1.0) * 0.5,
                                          0.2, self._cost() * 2, 0.5, 1.0, 0.0))
        return out

    def from_alternative_trajectories(self, hypotheses):
        return [ExperimentSpec("hypothesis", f"Test alternative route: {h.title}. {h.description}", "alternative_trajectory",
                               {"hypothesis_id": h.id, "generations": self.g}, max(h.expected_gain_s, 0.0), h.p_success, self._cost(60), 0.6, 1.0, 0.0)
                for h in hypotheses]

    def from_unexplored_geometry(self, audit_report, tested_titles=()):
        specs = []
        for j in audit_report.jumps:
            if not j.feasible:
                specs.append(ExperimentSpec("calibration", f"Jump candidate (gap {j.gap:.0f} m) is infeasible by the model (needs {j.u_min:.0f} m/s, run-up reaches "
                                            f"{j.attainable:.0f}); check whether the model under-estimates speed or launch slope.", "unexplored_geometry",
                                            {"names": ["a0", "vmax", "kdrag"]}, 0.0, 0.2, 0.6, 0.5, 1.0, 0.5))
        return specs

    def from_policy_disagreement(self, comp, recipient: str, min_rel=0.03):
        """Sections where the pool disagrees most are where a transplant is most informative."""
        names = list(comp.reports)
        if len(names) < 2 or recipient not in comp.reports:
            return []
        secs = np.array([comp.reports[n].section_times for n in names])
        out = []
        for j in range(secs.shape[1]):
            col = secs[:, j]
            best = int(np.argmin(col))
            gap = comp.reports[recipient].section_times[j] - col[best]
            if names[best] != recipient and gap > min_rel * col[best]:
                a, b = comp.edges[j], comp.edges[j + 1]
                out.append(ExperimentSpec("transplant", f"Pool disagrees on s={a:.0f}-{b:.0f}: {names[best]} is {gap:.2f}s faster than {recipient}; test transferring its controller.",
                                          "policy_disagreement", {"recipient": recipient, "donor": names[best], "section": [a, b]}, 0.5 * gap, 0.4, 0.05, 0.4, 1.0, 0.3))
        return out

    def from_unusual_behavior(self, run_log, slide_w=6.0, drop=12.0):
        """Flag anomalies in a real run log: large sideslip, or big unexplained speed drops with no wall hit."""
        out, s, w, v, hits = run_log["s"], run_log["w"], run_log["speed"], run_log["speed"], run_log["hits"]
        t = run_log["t"]
        specs = []
        idx = np.nonzero(np.abs(run_log["w"]) > slide_w)[0]
        if len(idx):
            a, b = float(s[idx[0]]), float(s[idx[-1]])
            specs.append(ExperimentSpec("anomaly_probe", f"Large sideslip (|w|>{slide_w} m/s) at s={a:.0f}-{b:.0f}: is it reproducible or noise?", "unusual_behavior",
                                        {"s0": a, "s1": b, "predicate": "slide", "thr": slide_w}, 0.3, 0.5, 0.01, 0.6))
        k = 10
        dv = v[:-k] - v[k:]
        bad = np.nonzero((dv > drop) & ((hits[k:] - hits[:-k]) == 0) & (~run_log["air"][:-k]))[0]
        if len(bad):
            a = float(s[bad[0]])
            specs.append(ExperimentSpec("anomaly_probe", f"Unexplained speed drop (>{drop} m/s in {k} ticks, no wall hit) near s={a:.0f}", "unusual_behavior",
                                        {"s0": a - 10, "s1": a + 30, "predicate": "speed_drop", "thr": drop}, 0.3, 0.5, 0.01, 0.6))
        return specs
