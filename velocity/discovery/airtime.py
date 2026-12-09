"""Airtime study. Policy (from the user's brief + community guidance that the car only accelerates on the ground):
airtime is a cost. A route with MORE airtime than the ground alternative is accepted only if it is *much* faster
(AirtimePolicy.margin) and statistically so; inside any given route, airtime carries a small explicit tax in the fitness."""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np


@dataclass
class AirtimePolicy:
    weight: float = 0.15         # seconds of fitness penalty per second airborne
    margin_s: float = 0.25       # minimum absolute gain to accept extra airtime
    margin_frac: float = 0.03    # ... or this fraction of the baseline time, whichever is larger
    tolerance_s: float = 0.05    # airtime difference below this counts as 'same airtime'

    def required_gain(self, baseline_time: float) -> float:
        return max(self.margin_s, self.margin_frac * baseline_time)

    def accept(self, cand_time, cand_air, base_time, base_air):
        extra_air = cand_air - base_air
        gain = base_time - cand_time
        if extra_air <= self.tolerance_s:
            return gain > 0, f"no extra airtime ({extra_air:+.2f}s); gain {gain:+.3f}s"
        need = self.required_gain(base_time)
        ok = gain >= need and gain - self.weight * extra_air > 0
        return ok, f"extra airtime {extra_air:.2f}s needs gain >= {need:.2f}s; actual {gain:+.2f}s"


def jump_airtime(u, k, g=20.0):
    return 2.0 * k * np.asarray(u, float) / g


def jump_range(u, k, g=20.0):
    return np.asarray(u, float) * jump_airtime(u, k, g)


def min_clear_speed(gap, k, g=20.0):
    return float(np.sqrt(gap * g / (2.0 * k)))


def max_land_speed(gap, platform, k, g=20.0):
    return float(np.sqrt((gap + platform) * g / (2.0 * k)))


def min_airtime(gap, k, g=20.0):
    """Shortest possible flight over `gap` with launch slope k: it is flown at the minimum clearing speed.
    Airtime cannot be reduced below this without changing k (i.e. taking a different/lower launch line)."""
    return float(np.sqrt(2.0 * k * gap / g))


def analyze_airtime(log: dict) -> list[dict]:
    """Per-flight statistics from a RunLog dict: take-off s, duration, speed in/out, speed lost (landing + drag)."""
    air = np.asarray(log["air"]).astype(bool)
    t, u, s = log["t"], log["speed"], log["s"]
    flights, i, n = [], 0, len(air)
    while i < n:
        if air[i]:
            j = i
            while j < n and air[j]:
                j += 1
            lo, hi = max(i - 1, 0), min(j, n - 1)
            flights.append({"s_takeoff": float(s[lo]), "duration": float(t[hi] - t[lo]), "speed_takeoff": float(u[lo]),
                            "speed_landing": float(u[hi]), "speed_lost": float(u[lo] - u[hi])})
            i = j
        else:
            i += 1
    return flights


def study_jump(evaluator, z_base, space, speeds, airbrake_options=(0.0, 1.0)):
    """Scan the launch speed cap (and air-brake on/off) on a jump route; returns rows sorted by adjusted time.
    Uses the same scenarios for every row so rows are comparable."""
    rows_z, meta = [], []
    names = list(space.TAIL)
    iv, ia = space.K + names.index("v_jump"), space.K + names.index("airbrake")
    for ab in airbrake_options:
        for v in speeds:
            z = z_base.copy()
            z[iv] = (v - space.lo[iv]) / (space.hi[iv] - space.lo[iv])
            z[ia] = (ab - space.lo[ia]) / (space.hi[ia] - space.lo[ia])
            rows_z.append(np.clip(z, 0, 1)); meta.append((v, ab))
    res = evaluator.detailed(np.array(rows_z))
    out = []
    for (v, ab), t, f, a in zip(meta, res.time, res.finished, res.air):
        out.append({"v_jump": v, "airbrake": bool(ab), "finish_rate": float(f.mean()),
                    "median_time": float(np.median(t)) if f.any() else float("inf"), "airtime": float(a.mean())})
    return sorted(out, key=lambda r: (-r["finish_rate"], r["median_time"] + 0.15 * r["airtime"]))
