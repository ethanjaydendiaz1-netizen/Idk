"""Experiment manager: every experiment is a record with the fields the spec requires."""
from __future__ import annotations
import time, uuid
from dataclasses import dataclass, field, asdict
import numpy as np
from ..knowledge.kb import KnowledgeBase
from .stats import compare, Comparison


@dataclass
class Experiment:
    id: str
    policy_version: str
    track: str
    initial_conditions: dict
    training_config: dict
    variables_changed: list
    completion_times: list = field(default_factory=list)   # inf = DNF
    splits: list = field(default_factory=list)
    failure_reasons: list = field(default_factory=list)
    result: str = "pending"
    confidence: float = 0.0
    environment: str = "sim"
    notes: str = ""
    category: str = "offline_simulation"                     # see benchmark.rules.RunCategory
    assistance: list = field(default_factory=lambda: ["engine-generated inputs"])
    seeds: dict = field(default_factory=dict)
    env_version: dict = field(default_factory=dict)
    duration_s: float = 0.0
    created: float = field(default_factory=time.time)


class ExperimentManager:
    def __init__(self, kb: KnowledgeBase):
        self.kb = kb

    def new(self, policy_version, track, variables_changed, initial_conditions=None, training_config=None, environment="sim") -> Experiment:
        return Experiment(f"exp-{uuid.uuid4().hex[:8]}", policy_version, track, initial_conditions or {}, training_config or {},
                          list(variables_changed), environment=environment)

    def record_eval(self, exp: Experiment, res, row=0) -> Experiment:
        """res: EvalResult from RouteEvaluator.detailed; row = candidate index."""
        exp.completion_times = [float(t) if np.isfinite(t) else float("inf") for t in res.time[row]]
        exp.failure_reasons = ["fell" if res.fell[row, i] else ("dnf" if not res.finished[row, i] else "")
                               for i in range(res.time.shape[1])]
        return exp

    def conclude(self, exp: Experiment, baseline_times, **cmp_kw) -> Comparison:
        c = compare(exp.completion_times, baseline_times, **cmp_kw)
        exp.result = c.verdict
        exp.confidence = float(1 - min(c.p_value, 1.0)) if c.verdict == "A_faster" else float(min(c.p_value, 1.0)) * 0.5
        exp.notes = c.reason
        self.save(exp)
        return c

    def save(self, exp: Experiment):
        self.kb.record_experiment(exp.id, asdict(exp))
