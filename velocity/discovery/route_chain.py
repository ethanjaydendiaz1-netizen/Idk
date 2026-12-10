"""Route chain search: find shortcuts, CHAIN them in combinations, refine the best chain, and fall back honestly.

Pipeline (simulator; glitchless: map geometry + normal driving inputs only, every checkpoint kept):
  1. FIND. ShortcutLab enumerates off-road candidates per checkpoint segment and prunes what cannot work: geometrically longer
     paths, paths too narrow for the car, and paths whose idealised speed profile cannot beat the road.
  2. DRIVE each surviving candidate alone with a trained closed-loop policy on S scenarios. A candidate the policy cannot get
     through at all (finish rate 0) is 'abandoned' (not proven impossible). One it gets through sometimes (finish rate below
     50%) is kept as 'fragile': its lap time is the median over the runs that finished. A deterministic game (TMNF) can
     still use it, because one finishing input sequence is enough to refine. The flag stays in the report.
  3. CHAIN (beam search). Combinations are built one shortcut at a time, from different segments, keeping the `beam` best
     chains per depth. STOP RULE: a chain is only extended if every extension it gets is itself faster than the chain;
     a chain that gets slower when a shortcut is added is not extended further (segments interact through exit speed).
  4. REFINE. The reference road lap and the best chains are each refined with the same segment input bruteforce budget
     (optimise/segment_bruteforce: new braking points, turn-in points, steering and throttle 'tricks'; a change is
     kept only if the WHOLE lap gets faster).
  5. DECIDE. A refined chain is taken only if it beats the refined reference lap by more than `margin_s`. If it still
     falls behind, the next chain (a different shortcut combination) is refined and tried. If none wins, the
     answer is the optimised reference line.

What the numbers are: policy laps are medians over S scenarios (closed loop, robust); refined laps are ONE deterministic
input sequence from the nominal start (TMNF-style bruteforce, which would have to be replayed through TMInterface to count).
Both are simulator evidence (environment='sim') until reproduced in the game.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import numpy as np

from ..sim.world import MU
from ..sim.vehicle import BatchSim, VehicleParams
from ..learning.evaluate import Scenarios
from ..learning.nn2 import RouteFeaturesV2, PolicySpec
from ..learning import nn_train2
from ..optimise.segment_bruteforce import bruteforce
from ..research.stats import compare
from .shortcut_lab import ShortcutLab, optimistic_time


@dataclass
class Chain:
    ids: tuple                        # candidate ids, sorted by segment ('()' = the reference road)
    lap_median: float = float("inf")
    finish_rate: float = 0.0
    times: list = field(default_factory=list)
    parent: tuple | None = None
    refined: float | None = None      # bruteforce-refined deterministic lap (nominal start)
    policy_lap_nominal: float | None = None
    verdict: str = ""

    def to_dict(self):
        return {"ids": list(self.ids), "lap_median": self.lap_median, "finish_rate": self.finish_rate, "times": self.times,
                "parent": list(self.parent) if self.parent is not None else None, "refined": self.refined,
                "policy_lap_nominal": self.policy_lap_nominal, "verdict": self.verdict}


class RouteChainSearch:
    def __init__(self, world, theta, spec: PolicySpec, vp: VehicleParams | None = None, dt=0.02, recover=True, S=8, seed=4242,
                 log=print, lab: ShortcutLab | None = None):
        if spec.features != "v2":
            raise ValueError("route chain search drives explicit routes: use a v2-feature policy (e.g. recipe C)")
        self.w, self.theta, self.spec, self.vp, self.dt = world, np.atleast_2d(theta), spec, vp or VehicleParams(), dt
        self.recover, self.S, self.seed, self.log = recover, S, seed, log
        self.lab = lab or ShortcutLab(world, self.vp, log=log)
        self.chains: dict[tuple, Chain] = {}
        self.decisions: list[str] = []
        self.start_used: dict = {}
        self.refined_inputs: dict = {}            # ids -> (start snapshot, best inputs)

    # ------------------------------------------------------------------ driving
    def _key(self, ids):
        return ("chain", self.w.name, tuple(ids))

    def _register(self, ids):
        key = self._key(ids)
        if key not in nn_train2._WORLD_CACHE:
            byid = {c.id: c for c in self.lab.candidates}
            route = self.lab.route if not ids else self.lab._lap_route([byid[i] for i in ids])
            nn_train2._WORLD_CACHE[key] = (self.w, route, RouteFeaturesV2.from_world(self.w, route))
        return key

    def drive(self, ids, record=False, S=None, scen=None):
        key = self._register(ids)
        scen = scen or Scenarios.make(S or self.S, seed=self.seed)
        return nn_train2.rollout_batch(self.theta, key, self.spec, scen, None, vp=self.vp, dt=self.dt, recover=self.recover,
                                       contact_w=4.0, record=record)

    def evaluate(self, ids, parent=None) -> Chain:
        ids = tuple(sorted(ids, key=lambda i: (self._seg(i), i)))
        if ids in self.chains:
            return self.chains[ids]
        r = self.drive(ids)
        t = r["time"][0]
        fin = np.isfinite(t)
        c = Chain(ids, float(np.median(t[fin])) if fin.any() else float("inf"), float(fin.mean()), t.tolist(), parent)
        self.chains[ids] = c
        return c

    def _seg(self, cid):
        return next(c.segment for c in self.lab.candidates if c.id == cid)

    # ------------------------------------------------------------------ refinement
    def refine(self, ids, iters_per_segment=20, K=32, seed=0):
        """Bruteforce the policy's lap on this route from the nominal start; if the policy does not finish from there, from the
        first of the evaluation scenarios it does finish (stated in `start`). Returns (policy lap, refined lap, result)."""
        scen = Scenarios.make(self.S, seed=self.seed)
        starts = [(Scenarios.make(1), 0, "nominal")] + [(scen, j, f"scenario {j}") for j in range(self.S)]
        for sc, j, name in starts:
            r = self.drive(ids, record=True, scen=sc)
            t0 = float(r["time"][0][j])
            if np.isfinite(t0):
                break
        else:
            return float("inf"), float("inf"), None
        self.start_used[tuple(ids)] = name
        A = r["trace"][j][:, 3:5]
        x0, y0, h0 = self.w.start
        dp, dpsi, du = float(sc.dpos[j]), float(sc.dpsi[j]), float(sc.du[j])
        sim = BatchSim(self.w, self.vp, 1, self.dt, 1e9)
        sim.reset(x=np.array([x0 - np.sin(h0) * dp]), y=np.array([y0 + np.cos(h0) * dp]), psi=np.array([h0 + dpsi]), u=np.array([du]))
        snap = sim.snapshot()
        res = bruteforce(self.w, self.vp, snap, A, self.dt, iters_per_segment=iters_per_segment, K=K,
                         digital=self.spec.action_mode == "digital", seed=seed)
        self.refined_inputs[tuple(ids)] = (snap, res.actions)
        return t0, res.best_time, res

    # ------------------------------------------------------------------ the search
    def candidates_to_try(self, margin_s=0.3):
        """Off-road candidates that survive geometric and optimistic-time pruning against the policy's own road segments."""
        if not self.lab.candidates:
            self.lab.find()
        ref = self.drive(())
        ok = []
        for cd in self.lab.candidates:
            if cd.kind != "offroad" or cd.path is None or cd.status.startswith(("pruned", "impossible")):
                continue
            mu = MU[self.w.surface_at(cd.path[:, 0], cd.path[:, 1])]
            cd.optimistic_s = optimistic_time(cd.path, self.vp, mu)
            ok.append(cd)
        return ok, ref

    def run(self, beam=3, max_depth=4, max_refine=3, iters_per_segment=20, K=32, margin_s=0.05, seed=0, fallback_rounds=2):
        ref = self.evaluate(())
        self.log(f"reference road: policy lap median {ref.lap_median:.2f}s (finish {ref.finish_rate:.0%})")
        cands, _ = self.candidates_to_try()
        self.log(f"{len(cands)} shortcut candidate(s) survive pruning; "
                 f"{sum(1 for c in self.lab.candidates if c.status.startswith(('pruned', 'impossible')))} pruned with reasons")
        singles = []
        for cd in cands:
            c = self.evaluate((cd.id,), parent=())
            cd.finish_rate = c.finish_rate
            if not np.isfinite(c.lap_median):
                cd.status, cd.reason = "abandoned", f"policy finish rate {c.finish_rate:.0%} through it; not proven impossible"
                self.decisions.append(f"{cd.id}: abandoned (finish {c.finish_rate:.0%})")
                continue
            cd.status = "driven" if c.finish_rate >= 0.5 else "fragile"
            singles.append(cd)
            self.log(f"  {cd.id}: lap {c.lap_median:.2f}s ({c.lap_median - ref.lap_median:+.2f}s vs road, finish {c.finish_rate:.0%})")
        # beam search over chains of shortcuts from different segments
        level = [self.chains[(cd.id,)] for cd in singles]
        level.sort(key=lambda c: c.lap_median)
        level = level[:beam]
        for depth in range(2, max_depth + 1):
            nxt = []
            for ch in level:
                used = {self._seg(i) for i in ch.ids}
                for cd in singles:
                    if cd.segment in used:
                        continue
                    c = self.evaluate(ch.ids + (cd.id,), parent=ch.ids)
                    if c.lap_median < ch.lap_median:
                        nxt.append(c)
                    else:
                        self.decisions.append(f"chain {'+'.join(c.ids)} not extended: {c.lap_median:.2f}s is not faster than "
                                              f"{'+'.join(ch.ids)} at {ch.lap_median:.2f}s")
            if not nxt:
                self.decisions.append(f"stop at depth {depth - 1}: no extension improves any chain")
                break
            uniq = {c.ids: c for c in nxt}
            level = sorted(uniq.values(), key=lambda c: c.lap_median)[:beam]
            self.log(f"depth {depth}: best chain {'+'.join(level[0].ids)} {level[0].lap_median:.2f}s")
        ranked = sorted([c for k, c in self.chains.items() if k and np.isfinite(c.lap_median)], key=lambda c: c.lap_median)
        # refine the reference line itself first: this is the bar every chain must clear
        ref.policy_lap_nominal, ref.refined, ref_bf = self.refine((), iters_per_segment, K, seed)
        self.log(f"reference road refined: {ref.policy_lap_nominal:.3f}s -> {ref.refined:.3f}s")
        winner = None
        for c in ranked[:max_refine]:
            c.policy_lap_nominal, c.refined, _ = self.refine(c.ids, iters_per_segment, K, seed)
            self.log(f"chain {'+'.join(c.ids)} refined: {c.policy_lap_nominal:.3f}s -> {c.refined:.3f}s (reference {ref.refined:.3f}s)")
            if c.refined < ref.refined - margin_s:
                c.verdict = "faster than optimised reference"
                winner = c
                self.decisions.append(f"accept {'+'.join(c.ids)}: refined {c.refined:.3f}s beats refined reference {ref.refined:.3f}s")
                break
            c.verdict = "falls behind optimised reference"
            self.decisions.append(f"reject {'+'.join(c.ids)}: refined {c.refined:.3f}s does not beat refined reference "
                                  f"{ref.refined:.3f}s by {margin_s}s; trying the next combination")
        if winner is None:
            self.decisions.append("no shortcut chain beats the optimised reference line: follow and optimise the reference line")
            if () in self.refined_inputs:                 # keep optimising the reference line itself: more rounds, new random tricks
                snap, A = self.refined_inputs[()]
                for k in range(fallback_rounds):
                    before = ref.refined
                    res = bruteforce(self.w, self.vp, snap, A, self.dt, iters_per_segment=iters_per_segment, K=K,
                                     digital=self.spec.action_mode == "digital", seed=seed + 101 + k)
                    if res.best_time < ref.refined:
                        ref.refined, A = res.best_time, res.actions
                    self.decisions.append(f"reference line extra round {k + 1}: {before:.3f}s -> {ref.refined:.3f}s")
                    self.log(f"reference line extra round {k + 1}: {before:.3f}s -> {ref.refined:.3f}s")
                self.refined_inputs[()] = (snap, A)
        robust = None
        if winner is not None:                          # closed-loop robustness check: policy laps, S scenarios, rank test
            cmp_ = compare(winner.times, ref.times, min_gain=0.02)
            robust = {"verdict": cmp_.verdict, "median_gain_s": float(cmp_.median_gain), "p_value": float(cmp_.p_value)}
        return {
            "world": self.w.name, "environment": "sim", "category": "glitchless (map geometry + normal driving inputs)",
            "reference": ref.to_dict(), "candidates": [c.to_dict() for c in self.lab.candidates],
            "chains_ranked": [c.to_dict() for c in ranked], "decisions": self.decisions,
            "choice": "chain" if winner else "reference_line",
            "chosen_ids": list(winner.ids) if winner else [],
            "chosen_refined_lap": winner.refined if winner else ref.refined,
            "policy_scenarios_check": robust, "refine_start": {"+".join(k) or "reference": v for k, v in self.start_used.items()},
            "note": "refined laps are one deterministic input sequence (nominal start); policy laps are medians over S scenarios",
        }
