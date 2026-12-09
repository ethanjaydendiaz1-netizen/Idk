"""Expected-value experiment scheduling (spec 6.2). Greedy by value per cost under a rollout budget, with explicit skip reasons:
trivial (negligible time and no information), duplicate, over budget, and DISPROVEN (the same question already failed MAX_ATTEMPTS times)."""
from __future__ import annotations
from collections import defaultdict

MAX_ATTEMPTS = 2


class ExperimentScheduler:
    def __init__(self, records, max_attempts=MAX_ATTEMPTS):
        """records: previously persisted experiment records (from ResearchStore.all_experiments())."""
        self.max_attempts = max_attempts
        self.attempts, self.successes = defaultdict(int), defaultdict(int)
        for r in records:
            fam = r.get("spec", {}).get("family")
            if fam and r.get("status") == "completed":
                self.attempts[fam] += 1
                if r.get("result", {}).get("verdict") in ("A_faster", "helps", "reproducible", "improved", "fitted"):
                    self.successes[fam] += 1

    def attempt_count(self, spec):
        return self.attempts[spec.family]

    def plan(self, specs, budget_k_rollouts: float, lap_time: float, min_share=0.004, min_info=0.2):
        scheduled, skipped, seen, spent = [], [], set(), 0.0
        for s in sorted(specs, key=lambda x: -x.score):
            fam = s.family
            if fam in seen:
                skipped.append((s, "duplicate question in this batch")); continue
            seen.add(fam)
            if self.attempts[fam] >= self.max_attempts and self.successes[fam] == 0:
                skipped.append((s, f"disproven: asked {self.attempts[fam]}x without a verified positive result")); continue
            if self.successes[fam] > 0:
                skipped.append((s, "already answered positively; use the result instead of re-testing")); continue
            if s.expected_gain_s < min_share * lap_time and s.info_gain < min_info:
                skipped.append((s, "trivial: negligible time and information")); continue
            if spent + s.cost > budget_k_rollouts:
                skipped.append((s, "over compute budget")); continue
            spent += s.cost
            scheduled.append(s)
        return scheduled, skipped, spent
