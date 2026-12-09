"""World-record benchmarking. A benchmark cannot be constructed without a source and retrieval date, and the module
contains no record times - they must be looked up (e.g. official leaderboards / trackmania.io / TMX) and passed in."""
from __future__ import annotations
from dataclasses import dataclass, field
import datetime as dt
import numpy as np


@dataclass(frozen=True)
class Benchmark:
    track_id: str
    category: str                  # e.g. 'TOTD', 'campaign', 'TMNF A01 - TMX'
    time_ms: int
    source_url: str
    retrieved_on: str              # ISO date
    holder: str | None = None
    splits_ms: tuple = ()
    rules_note: str = ""

    def __post_init__(self):
        if not self.source_url.startswith("http"):
            raise ValueError("Benchmark requires a source_url (never invent record times)")
        dt.date.fromisoformat(self.retrieved_on)
        if self.time_ms <= 0:
            raise ValueError("time_ms must be positive")


@dataclass
class GapReport:
    pb_ms: float
    bench_ms: int
    diff_ms: float
    pct: float
    split_gaps: list
    worst_sections: list


def gap_report(pb_ms: float, pb_splits_ms, bench: Benchmark) -> GapReport:
    diff = pb_ms - bench.time_ms
    gaps, worst = [], []
    if bench.splits_ms and len(pb_splits_ms) == len(bench.splits_ms):
        pb = np.diff(np.concatenate([[0], pb_splits_ms])); bm = np.diff(np.concatenate([[0], bench.splits_ms]))
        gaps = (pb - bm).tolist()
        worst = sorted(range(len(gaps)), key=lambda i: -gaps[i])[:3]
    return GapReport(pb_ms, bench.time_ms, diff, 100.0 * diff / bench.time_ms, gaps, worst)
