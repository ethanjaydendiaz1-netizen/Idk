"""Candidate-policy pool and continuous competitive evaluation (spec 5.4, 5.7).

* Policies are IMMUTABLE once in the pool (hybrids/transplants are new entries with recorded parents).
* All candidates are evaluated on the SAME scenarios, by actual completion time, splits, consistency and validity.
* Ranking never uses training fitness or any internal reward.
* Section specialists are kept and reported even if they are poor overall.
"""
from __future__ import annotations
import time
from dataclasses import dataclass, field, asdict
import numpy as np
from ..sim.world import MU
from ..learning.evaluate import Scenarios, SectionedEvaluator
from ..learning.env import gate_arclengths
from .stats import compare


@dataclass
class PolicyEntry:
    name: str
    zs: list                      # (nsec, D) one parameter vector per section
    bounds: list                  # section edges in route arc-length, len nsec+1
    origin: str = "manual"        # preset:<n> | hybrid | transplant | champion | search
    parents: list = field(default_factory=list)
    notes: str = ""
    created: float = field(default_factory=time.time)

    @classmethod
    def single(cls, name, z, length, **kw):
        return cls(name, [list(map(float, z))], [0.0, float(length)], **kw)

    @property
    def nsec(self):
        return len(self.zs)

    def section_at(self, s):
        return int(min(np.searchsorted(self.bounds[1:-1], s, side="right"), self.nsec - 1))

    def z_at(self, s):
        return np.array(self.zs[self.section_at(s)])

    def expanded(self, bounds):
        """Same behaviour, re-expressed on a finer set of section edges (needed to transplant into one section)."""
        b = []
        for x in sorted(set(map(float, bounds)) | set(map(float, self.bounds))):
            if not b or x - b[-1] > 1e-2:
                b.append(x)
        zs = [self.z_at(0.5 * (b[i] + b[i + 1])).tolist() for i in range(len(b) - 1)]
        return PolicyEntry(self.name, zs, b, self.origin, self.parents, self.notes, self.created)


class PolicyPool:
    def __init__(self, store=None, track="track"):
        self.store, self.track, self.entries = store, track, {}
        self.rel = f"policies/{track}_pool.json"
        if store:
            data = store.load_json(self.rel, default=None)
            if data:
                self.entries = {k: PolicyEntry(**v) for k, v in data.items()}

    def add(self, e: PolicyEntry):
        if e.name in self.entries:
            raise ValueError(f"policy '{e.name}' already exists; policies are immutable (use a new name)")
        self.entries[e.name] = e
        self._save()
        return e

    def _save(self):
        if self.store:
            self.store.save_json(self.rel, {k: asdict(v) for k, v in self.entries.items()})

    def __getitem__(self, k):
        return self.entries[k]

    def names(self):
        return list(self.entries)


@dataclass
class PolicyReport:
    name: str
    times: list
    finish_rate: float
    median: float
    p90: float
    std: float
    cv: float
    hits: float
    air: float
    gate_splits: list              # median gate-crossing times (checkpoint splits)
    section_times: list            # median time per section (progress-based)
    valid: bool


def physics_bound_section_times(world, route, vp, edges):
    """OPTIMISTIC lower bound per section: integrate ds / v_ref with v_ref = min(0.92 vmax, sqrt(1.15*lat_g*mu/curvature)).
    Ignores acceleration/braking transients, so real times are always above it; used only to rank 'problem' sections."""
    d = np.diff(np.unwrap(route.heading)) / route.ds
    kap = np.abs(np.concatenate([[d[0]], d]))
    mu = MU[world.surface_at(route.pts[:, 0], route.pts[:, 1]).clip(0, 3)]
    mu = np.where(mu <= 0, 1.0, mu)
    v = np.minimum(0.92 * vp.vmax, np.sqrt(1.15 * vp.lat_g * mu / np.maximum(kap, 1e-4)))
    out = []
    for a, b in zip(edges[:-1], edges[1:]):
        m = (route.s >= a) & (route.s < b)
        out.append(float(np.sum(route.ds / v[m])) if m.any() else 0.0)
    return out


class Competition:
    def __init__(self, world, route, vp, space, pool: PolicyPool, store=None, S=10, seed=4242, n_sub=1, dt=0.02, airtime_weight=0.15,
                 consistency_weight=0.5):
        self.world, self.route, self.vp, self.space, self.pool, self.store = world, route, vp, space, pool, store
        self.scen = Scenarios.make(S, seed=seed)
        self.ev = SectionedEvaluator(world, route, vp, space, self.scen, dt=dt, airtime_weight=airtime_weight)
        gs = list(gate_arclengths(world, route))[:-1]
        edges = [0.0]
        for a, b in zip([0.0] + gs, gs + [route.length]):
            for k in range(1, n_sub + 1):
                edges.append(a + (b - a) * k / n_sub)
        self.edges = sorted(set(round(e, 3) for e in edges))
        self.edges[0], self.edges[-1] = 0.0, float(route.length)       # exact ends so expanded() never makes a sliver section
        self.cw = consistency_weight
        self.reports: dict[str, PolicyReport] = {}

    def run_entry(self, e: PolicyEntry, scen=None):
        """Evaluate one policy; `scen` lets callers use held-out scenarios (default: the competition's fixed set)."""
        ev = self.ev if scen is None else SectionedEvaluator(self.world, self.route, self.vp, self.space, scen)
        return ev.detailed_sections(np.array([e.zs]), e.bounds, split_s=self.edges[1:-1])

    def evaluate(self, names=None):
        for n in (names or self.pool.names()):
            e = self.pool[n]
            res = self.run_entry(e)
            t = res.time[0]
            fin = np.isfinite(t)
            vs = res.vsplits[0]                                  # (S, nb)
            bnd = np.concatenate([np.zeros((vs.shape[0], 1)), vs, np.where(fin, t, np.inf)[:, None]], 1)
            sec = np.diff(bnd, axis=1)
            sec_med = [float(np.median(sec[np.isfinite(sec[:, j]), j])) if np.isfinite(sec[:, j]).any() else float("inf") for j in range(sec.shape[1])]
            self.reports[n] = PolicyReport(
                n, t.tolist(), float(fin.mean()), float(np.median(t[fin])) if fin.any() else float("inf"),
                float(np.percentile(t[fin], 90)) if fin.any() else float("inf"), float(t[fin].std()) if fin.any() else float("inf"),
                float(t[fin].std() / t[fin].mean()) if fin.any() else float("inf"), float(res.hits.mean()), float(res.air.mean()),
                np.nanmedian(np.where(np.isfinite(res.splits[0]), res.splits[0], np.nan), axis=0).tolist(), sec_med,
                bool(fin.mean() >= 0.9 and (res.gates[0][fin] >= len(self.world.gates)).all()))
        return self.reports

    def rank(self, persist=True):
        rows = sorted(self.reports.values(), key=lambda r: (not r.valid, r.median + self.cw * r.std if r.valid else r.median))
        table = [{"rank": i + 1, "name": r.name, "valid": r.valid, "median": r.median, "std": r.std, "cv": r.cv, "p90": r.p90,
                  "finish_rate": r.finish_rate, "hits": r.hits, "air": r.air} for i, r in enumerate(rows)]
        if persist and self.store:
            self.store.rankings.append({"ts": time.time(), "scenarios": list(self.scen.seeds), "edges": self.edges, "ranking": table})
        return table

    def specialists(self, min_gain=0.03, min_frac=0.01):
        """Policies that beat the overall best on a section by a real margin. They stay in the pool even if bad overall."""
        table = self.rank(persist=False)
        if not table:
            return []
        best = self.reports[table[0]["name"]]
        out = []
        for n, r in self.reports.items():
            if n == best.name:
                continue
            for j, (a, b) in enumerate(zip(r.section_times, best.section_times)):
                if np.isfinite(a) and np.isfinite(b) and b - a > max(min_gain, min_frac * b):
                    out.append({"policy": n, "section": j, "edges": (self.edges[j], self.edges[j + 1]), "gain_s": b - a, "overall_rank": next(t["rank"] for t in table if t["name"] == n)})
        return sorted(out, key=lambda x: -x["gain_s"])

    def problem_sections(self, top=3):
        bound = physics_bound_section_times(self.world, self.route, self.vp, self.edges)
        best_known = np.min([r.section_times for r in self.reports.values() if r.valid], axis=0)
        rows = [{"section": j, "edges": (self.edges[j], self.edges[j + 1]), "best_known_s": float(best_known[j]), "optimistic_bound_s": bound[j],
                 "excess_s": float(best_known[j] - bound[j])} for j in range(len(bound))]
        return sorted(rows, key=lambda r: -r["excess_s"])[:top]

    def answers(self, champion_times=None, benchmark_ms=None, benchmark_source=None):
        """The seven continuous-evaluation questions (spec 5.7), each answered only from measured data."""
        table = self.rank(persist=False)
        valid = [r for r in table if r["valid"]]
        a = {"1_best_policy": table[0]["name"] if table else None,
             "2_most_consistent": min(valid, key=lambda r: r["cv"])["name"] if valid else None,
             "3_problem_sections": self.problem_sections() if valid else [],
             "4_promising": [r["name"] for r in valid[1:] if r["median"] <= valid[0]["median"] * 1.02] + sorted({s["policy"] for s in self.specialists()}),
             "5_reusable_techniques": self.specialists()[:5]}
        if champion_times is not None:
            a["6_vs_champion"] = {n: compare(self.reports[n].times, champion_times).verdict for n in self.reports}
        else:
            a["6_vs_champion"] = "no champion configured"
        if benchmark_ms:
            best = valid[0]["median"] * 1000 if valid else float("inf")
            a["7_benchmark"] = {"best_median_ms": best, "benchmark_ms": benchmark_ms, "gap_pct": 100 * (best - benchmark_ms) / benchmark_ms, "source": benchmark_source}
        else:
            a["7_benchmark"] = "no benchmark configured (none is ever assumed)"
        return a
