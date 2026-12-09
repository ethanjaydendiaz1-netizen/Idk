"""Distribution-level comparison. One lucky run never decides anything."""
from __future__ import annotations
from dataclasses import dataclass
import math
import numpy as np


def mann_whitney_less(a: np.ndarray, b: np.ndarray) -> float:
    """One-sided p-value for H1: a tends to be smaller (faster) than b. Normal approximation with tie correction.
    DNFs must be passed as +inf (they rank last)."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    n1, n2 = len(a), len(b)
    allv = np.concatenate([a, b])
    order = allv.argsort(kind="mergesort")
    ranks = np.empty(len(allv)); ranks[order] = np.arange(1, len(allv) + 1)
    # average ranks for ties
    vals, inv, cnt = np.unique(allv, return_inverse=True, return_counts=True)
    sums = np.bincount(inv, weights=ranks)
    ranks = (sums / cnt)[inv]
    u1 = ranks[:n1].sum() - n1 * (n1 + 1) / 2
    mu = n1 * n2 / 2
    tie = ((cnt ** 3 - cnt).sum()) / ((n1 + n2) * (n1 + n2 - 1))
    sd = math.sqrt(max(n1 * n2 / 12 * ((n1 + n2 + 1) - tie), 1e-12))
    z = (u1 - mu + 0.5) / sd
    return 0.5 * math.erfc(-z / math.sqrt(2))


@dataclass
class Comparison:
    n_a: int
    n_b: int
    finish_a: float
    finish_b: float
    median_a: float
    median_b: float
    median_gain: float        # b - a  (positive = A faster)
    ci_low: float
    ci_high: float
    p_value: float
    verdict: str              # "A_faster" | "B_faster" | "inconclusive"
    reason: str


def compare(a, b, alpha=0.05, min_gain=0.02, min_n=8, boot=1500, seed=0) -> Comparison:
    """A vs B completion times (inf = DNF). Requires >= min_n samples each, a finish rate not worse,
    a one-sided significant rank test AND a median gain larger than min_gain seconds."""
    a, b = np.asarray(a, float).ravel(), np.asarray(b, float).ravel()
    fa, fb = np.isfinite(a).mean(), np.isfinite(b).mean()
    med = lambda x: float(np.median(x))
    ma, mb = med(a), med(b)
    rng = np.random.default_rng(seed)
    diffs = []
    for _ in range(boot):
        diffs.append(med(rng.choice(b, len(b))) - med(rng.choice(a, len(a))))
    diffs = np.array(diffs)
    fin = np.isfinite(diffs)
    lo, hi = (np.percentile(diffs[fin], [2.5, 97.5]) if fin.any() else (np.nan, np.nan))
    gain = mb - ma if np.isfinite(ma) and np.isfinite(mb) else (np.inf if np.isfinite(ma) else -np.inf)
    p = mann_whitney_less(a, b)
    if min(len(a), len(b)) < min_n:
        v, why = "inconclusive", f"need >= {min_n} runs per side (have {len(a)}/{len(b)})"
    elif fa < fb - 1e-9:
        v, why = "inconclusive" if p > alpha else "B_faster", "A finishes less often"
    elif p < alpha and gain > min_gain:
        v, why = "A_faster", f"p={p:.4f}, median gain {gain:.3f}s"
    elif mann_whitney_less(b, a) < alpha and -gain > min_gain:
        v, why = "B_faster", f"B significantly faster by {-gain:.3f}s"
    else:
        v, why = "inconclusive", f"p={p:.3f}, median gain {gain:.3f}s (min {min_gain}s)"
    return Comparison(len(a), len(b), float(fa), float(fb), ma, mb, float(gain), float(lo), float(hi), float(p), v, why)
