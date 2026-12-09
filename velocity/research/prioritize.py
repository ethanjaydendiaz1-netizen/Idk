"""Spend compute where the time is. Score = expected seconds saved x P(success) x relevance x (1+generalisation/2)
x (1 + uncertainty bonus) / cost. Opportunities below `min_share` of the lap are dropped outright."""
from __future__ import annotations
from dataclasses import dataclass


@dataclass
class Opportunity:
    id: str
    kind: str
    potential_gain_s: float
    p_success: float
    cost: float = 1.0               # relative compute cost (e.g. rollouts / 1000)
    uncertainty: float = 0.0        # 0..1, how little we know (explore bonus)
    relevance: float = 1.0          # 1 = on the target track
    generalizes: float = 0.0        # 0..1
    payload: object = None

    @property
    def score(self):
        return (self.potential_gain_s * self.p_success * self.relevance * (1 + 0.5 * self.generalizes)
                * (1 + 0.5 * self.uncertainty) / max(self.cost, 1e-6))


def prioritize(opps, lap_time, min_share=0.004, top=None):
    keep = [o for o in opps if o.potential_gain_s >= min_share * lap_time]
    keep.sort(key=lambda o: -o.score)
    return keep[:top] if top else keep


def section_potential(run: dict, ref_speed_fn, window=30.0):
    """Per-window potential: time spent minus time at the physical reference speed for that window."""
    import numpy as np
    out, s = [], run["s"]
    for a in np.arange(0, s.max() - window, window):
        m = (s >= a) & (s < a + window)
        if m.sum() < 2:
            continue
        t_run = run["t"][m][-1] - run["t"][m][0]
        v_ref = max(ref_speed_fn(a, a + window), 5.0)
        out.append((float(a), float(a + window), float(max(t_run - window / v_ref, 0.0))))
    return out
