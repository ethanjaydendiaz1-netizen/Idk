"""Shortcut lab: find, test, rank and COMBINE shortcuts per checkpoint segment - and know when to stop.

For every segment between consecutive checkpoints (start -> CP1 -> ... -> finish):
  1. CANDIDATES. Every connected off-road drivable area (grass, gaps between sections, infields, unintended road) is a
     candidate; the cheapest ground path from the segment's start to its checkpoint THROUGH that area is computed. Ramps over
     void come from the existing jump audit.
  2. STOP EARLY when a candidate cannot work, with the reason recorded (never silently dropped):
       * 'geometrically longer'   - the path through the area is not shorter than the intended road;
       * 'too narrow'             - narrower than the car somewhere;
       * 'optimistic estimate slower' - even an idealised speed profile on the path (grip-limited corners, full acceleration,
         maximum entry speed) cannot beat the measured reference segment;
       * jumps: 'needs X m/s, max reachable Y m/s' - checked WITH combinations: run-up from standstill, and run-up carrying the
         reference speed from the previous section ("speed abuse"); only if both fail is it impossible;
       * 'abandoned after budget' - driving search found no finishing run (NOT a proof of impossibility; stated as such).
  3. DRIVE the survivors: a line/speed controller is optimised on the full lap with that segment replaced (search variables:
     racing line, speed profile, take-off speed, air-brake = 'precise timing'). Same-parameter confirmation on fresh scenarios;
     the SEGMENT time comes from checkpoint splits and is compared with the reference by research.stats.compare.
  4. RANK per segment (reference + every candidate, by measured segment time) and COMBINE the winners of all segments into one
     lap, which is verified again as a whole (segments interact through exit speed).

Category: every candidate is map geometry crossed with normal driving (category 'route'; air-brake and take-off timing are 'technique') and keeps all
checkpoints -> allowed in GLITCHLESS runs. Physics-bug techniques (uberbug, noseboost, TP-slide, wall clipping) are never
generated here; see velocity/rules.py. Everything is simulator evidence (environment='sim') until reproduced in the game.
"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
import numpy as np
from scipy import ndimage, sparse
from scipy.sparse.csgraph import dijkstra

from ..sim.world import World, MU, VOID
from ..sim.vehicle import VehicleParams, top_speed_over_distance
from ..track.route import Route
from ..learning.evaluate import Scenarios, RouteEvaluator, optimize_route
from ..control.line_policy import LineParamSpace
from ..research.stats import compare
from .audit import TrackAuditor, smooth_path


@dataclass
class Candidate:
    id: str
    segment: int                      # index of the checkpoint this segment ends at
    kind: str                         # 'offroad' | 'jump'
    area_cells: int
    geometric_m: float                # path cost through the area (TrackAuditor units ~ metres, slower surfaces cost more)
    reference_geometric_m: float
    min_halfwidth: float
    optimistic_s: float | None = None
    status: str = "untested"          # pruned:* | impossible:* | abandoned | inconclusive | feasible_slower | feasible_faster
    reason: str = ""
    segment_time: float | None = None
    reference_segment_time: float | None = None
    gain_s: float | None = None
    p_value: float | None = None
    finish_rate: float | None = None
    category: str = "route"           # velocity.rules category; lab candidates are always 'route' (glitchless-legal)
    path: np.ndarray | None = field(default=None, repr=False)

    def to_dict(self):
        d = asdict(self); d.pop("path"); return d


def optimistic_time(path: np.ndarray, vp: VehicleParams, mu: np.ndarray, v_entry: float | None = None, ds: float = 2.0) -> float:
    """Idealised traversal time: grip-limited corner speeds (v^2 <= lat_g*mu*R), full engine acceleration a0, full braking,
    entry at v_entry (default top speed), no drag. An optimistic ESTIMATE (the smoothed path may still be tighter than a
    real line), used only to stop testing clearly hopeless candidates with a safety margin."""
    P = smooth_path(path, window_m=12.0, ds=ds)
    if len(P) < 3:
        return 0.0
    seg = np.hypot(*np.diff(P, axis=0).T)
    h = np.unwrap(np.arctan2(np.diff(P[:, 1]), np.diff(P[:, 0])))
    k = np.abs(np.gradient(h)) / np.maximum(seg, 1e-6)
    m = np.interp(np.arange(len(seg)), np.linspace(0, len(seg) - 1, len(mu)), mu) if len(mu) > 1 else np.full(len(seg), float(mu[0]) if len(mu) else 1.0)
    vlim = np.minimum(vp.vmax, np.sqrt(vp.lat_g * np.maximum(m, 0.05) * vp.understeer / np.maximum(k, 1e-6)))
    v = vlim.copy()
    v[0] = min(v[0], vp.vmax if v_entry is None else v_entry)
    for i in range(1, len(v)):
        v[i] = min(v[i], np.sqrt(v[i - 1] ** 2 + 2 * vp.a0 * seg[i - 1]))
    for i in range(len(v) - 2, -1, -1):
        v[i] = min(v[i], np.sqrt(v[i + 1] ** 2 + 2 * vp.brake * seg[i]))
    return float(np.sum(seg / np.maximum(v, 1.0)))


class ShortcutLab:
    def __init__(self, world: World, vp: VehicleParams | None = None, clearance: float = 1.4, min_area_cells: int = 25, log=print):
        self.w, self.vp, self.log = world, vp or VehicleParams(), log
        self.aud = aud = TrackAuditor(world, self.vp, clearance=clearance, clear_pen=0.5)
        r, c, wt = aud._edges()
        self.A = sparse.csr_matrix((wt, (r, c)), shape=(aud.Nn, aud.Nn))
        corr = aud.passable & world.corridor
        keep = corr.ravel()[np.nonzero(aud.passable.ravel())[0]]
        ok = keep[r] & keep[c]
        self.Ac = sparse.csr_matrix((wt[ok], (r[ok], c[ok])), shape=(aud.Nn, aud.Nn))
        self.inv = np.nonzero(aud.passable.ravel())[0]
        lab, n = ndimage.label(aud.passable & ~world.corridor, structure=np.ones((3, 3)))
        sizes = ndimage.sum(np.ones_like(lab), lab, index=np.arange(1, n + 1))
        self.areas = [(i + 1) for i in range(n) if sizes[i] >= min_area_cells]
        self.lab = lab
        self.route = Route.intended(world)
        self.candidates: list[Candidate] = []

    # ---------------------------------------------------------------- geometry
    def _node(self, p):
        return self.aud._cell_id(p)

    def _xy(self, nodes):
        ys, xs = np.unravel_index(self.inv[nodes], self.aud.passable.shape)
        x, y = self.w.cell_xy(ys, xs)
        return np.stack([x, y], 1)

    def segment_points(self):
        g = self.w.gates
        cps = [((g[k, 0] + g[k, 2]) / 2, (g[k, 1] + g[k, 3]) / 2) for k in range(len(g))]
        return [(self.w.start[0], self.w.start[1])] + cps

    @staticmethod
    def _walk(pred, src, n):
        out = []
        while n != src and n >= 0:
            out.append(n); n = pred[n]
        out.append(src)
        return out[::-1]

    def find(self):
        """Enumerate off-road candidates per segment with their geometric cost; prune the geometrically pointless ones."""
        pts = self.segment_points()
        cands = []
        nid_flat = self.aud.nid.ravel()
        for k in range(1, len(pts)):
            a, b = self._node(pts[k - 1]), self._node(pts[k])
            dS, pS = dijkstra(self.A, directed=False, indices=a, return_predecessors=True)
            dE, pE = dijkstra(self.A, directed=False, indices=b, return_predecessors=True)
            ref = float(dijkstra(self.Ac, directed=False, indices=a)[b])
            for area in self.areas:
                cells = nid_flat[np.nonzero(self.lab.ravel() == area)[0]]
                cells = cells[cells >= 0]
                tot = dS[cells] + dE[cells]
                if not np.isfinite(tot).any():
                    continue
                c = int(cells[np.argmin(tot)])
                cost = float(tot.min())
                path_nodes = self._walk(pS, a, c) + self._walk(pE, b, c)[::-1][1:]
                path = self._xy(np.array(path_nodes))
                iy, ix = self.w._ij(path[:, 0], path[:, 1])
                minhw = float(self.w.sdf[iy, ix].min())
                cid = f"seg{k - 1}:area{area}"
                cd = Candidate(cid, k - 1, "offroad", int(len(cells)), cost, ref, minhw, path=path)
                if not np.isfinite(ref):
                    ref = np.inf
                if cost >= ref - 2.0:
                    cd.status, cd.reason = "pruned:geometrically_longer", f"{cost:.0f} m through the area vs {ref:.0f} m on the road"
                elif minhw < self.vp.radius + 0.2:
                    cd.status, cd.reason = "impossible:too_narrow", f"{2 * minhw:.1f} m wide at the narrowest point; the car needs {2 * (self.vp.radius + 0.2):.1f} m"
                cands.append(cd)
        # one candidate per (segment, area): an area used by several segments is kept for the one where it saves most
        best = {}
        for cd in cands:
            key = cd.area_cells, cd.id.split(":")[1]
            if key not in best or (cd.reference_geometric_m - cd.geometric_m) > (best[key].reference_geometric_m - best[key].geometric_m):
                best[key] = cd
        self.candidates = sorted(best.values(), key=lambda c: (c.segment, c.geometric_m - c.reference_geometric_m))
        self.candidates += self._jump_candidates()
        return self.candidates

    def _jump_candidates(self):
        out = []
        for j in self.aud.jump_candidates():
            ref_speed = self.vp.vmax * 0.8          # assumed carried speed when the run-up starts at the previous section's exit
            carried = top_speed_over_distance(self.vp, j.runup, v0=ref_speed)
            cd = Candidate(f"jump{j.ramp_index}", -1, "jump", 0, j.gap, float("nan"), float("nan"), category="route")
            if j.u_min >= j.u_max:
                cd.status, cd.reason = "impossible:no_speed_window", f"clearing the {j.gap:.0f} m gap needs >= {j.u_min:.1f} m/s but landing on the {j.platform:.0f} m platform needs <= {j.u_max:.1f} m/s"
            elif j.attainable >= j.u_min:
                cd.status, cd.reason = "untested", f"run-up from standstill reaches {j.attainable:.0f} m/s >= {j.u_min:.1f} m/s needed"
            elif carried >= j.u_min:
                cd.status, cd.reason = "untested", f"needs {j.u_min:.1f} m/s: only reachable by carrying ~{ref_speed:.0f} m/s into the run-up (combination: speed + timing)"
            else:
                cd.status, cd.reason = "impossible:too_slow", f"needs {j.u_min:.1f} m/s; max reachable {max(j.attainable, carried):.1f} m/s even carrying {ref_speed:.0f} m/s in"
            out.append(cd)
        return out

    # ---------------------------------------------------------------- driving
    def _lap_route(self, cands):
        """Intended route with each candidate's segment replaced by its path."""
        R = self.route
        pts = R.pts
        pieces, cur = [], 0
        for cd in sorted(cands, key=lambda c: c.segment):
            P = cd.path
            i0 = int(np.argmin(np.hypot(pts[:, 0] - P[0, 0], pts[:, 1] - P[0, 1])))
            i1 = int(np.argmin(np.hypot(pts[:, 0] - P[-1, 0], pts[:, 1] - P[-1, 1])))
            if i0 < cur:
                i0 = cur
            pieces += [pts[cur:i0 + 1], P]
            cur = max(i1, i0 + 1)
        pieces.append(pts[cur:])
        allp = np.concatenate([p for p in pieces if len(p)], 0)
        Pm = smooth_path(allp, 10.0, 2.0)
        iy, ix = self.w._ij(Pm[:, 0], Pm[:, 1])
        hw = np.clip(self.w.sdf[iy, ix] - 0.4, 2.2, 11.0)
        return Route.from_points(f"{self.w.name}:lab", Pm, hw, 4.0)

    def _drive(self, route, generations, popsize, seed, S_confirm, confirm_seed):
        train = Scenarios.make(3, seed=seed + 7)
        z, f, hist, sp, ev = optimize_route(self.w, route, self.vp, train, generations=generations, popsize=popsize, seed=seed)
        res = RouteEvaluator(self.w, route, self.vp, sp, Scenarios.make(S_confirm, seed=confirm_seed)).detailed(z)
        return res, z, sp

    def _segment_times(self, res, seg):
        sp = res.splits[0]                                   # (S, G)
        prev = sp[:, seg - 1] if seg > 0 else np.zeros(len(sp))
        ok = np.isfinite(sp[:, seg]) & np.isfinite(prev)
        return np.where(ok, np.where(ok, sp[:, seg], 0.0) - np.where(ok, prev, 0.0), np.inf)

    def run(self, generations=14, popsize=12, seed=0, S_confirm=8, confirm_seed=4242, margin_s=0.3, combine=True):
        """Full pipeline. Returns a JSON-able report with every candidate, the per-segment ranking and the combined lap."""
        if not self.candidates:
            self.find()
        self.log(f"reference lap: optimising the intended route ({generations} generations)")
        ref_res, _, _ = self._drive(self.route, generations, popsize, seed, S_confirm, confirm_seed)
        ref_lap = ref_res.time[0]
        G = len(self.w.gates)
        ref_seg = {k: self._segment_times(ref_res, k) for k in range(G)}
        for cd in self.candidates:
            if cd.kind != "offroad" or cd.status != "untested":
                continue
            rs = ref_seg[cd.segment]
            cd.reference_segment_time = float(np.median(rs)) if np.isfinite(rs).any() else None
            mu = MU[self.w.surface_at(cd.path[:, 0], cd.path[:, 1])]
            cd.optimistic_s = optimistic_time(cd.path, self.vp, mu)
            if cd.reference_segment_time is not None and cd.optimistic_s > cd.reference_segment_time + margin_s:
                cd.status = "pruned:optimistic_estimate_slower"
                cd.reason = f"even idealised driving needs {cd.optimistic_s:.2f}s vs {cd.reference_segment_time:.2f}s measured on the road"
                continue
            self.log(f"testing {cd.id}: {cd.reference_geometric_m - cd.geometric_m:.0f} m geometrically shorter, optimistic {cd.optimistic_s:.2f}s vs road {cd.reference_segment_time}")
            res, z, spc = self._drive(self._lap_route([cd]), generations, popsize, seed, S_confirm, confirm_seed)
            st = self._segment_times(res, cd.segment)
            cd.finish_rate = float(res.finished.mean())
            if not np.isfinite(st).any() or cd.finish_rate < 0.5:
                cd.status = "abandoned"
                cd.reason = f"no reliable run through it after {generations} generations of line/speed search (finish rate {cd.finish_rate:.0%}); not proven impossible"
                continue
            cd.segment_time = float(np.median(st))
            if cd.segment_time > cd.reference_segment_time and cd.segment_time > 1.6 * cd.optimistic_s:
                # Driving is far below what the geometry allows: the search failed, which proves nothing. Retry once, longer.
                self.log(f"{cd.id}: {cd.segment_time:.2f}s is far above the {cd.optimistic_s:.2f}s estimate; retrying with {2 * generations} generations")
                res2, _, _ = self._drive(self._lap_route([cd]), 2 * generations, popsize, seed + 1, S_confirm, confirm_seed)
                st2 = self._segment_times(res2, cd.segment)
                if np.isfinite(st2).any() and float(np.median(st2)) < cd.segment_time:
                    st, res = st2, res2
                    cd.segment_time, cd.finish_rate = float(np.median(st)), float(res.finished.mean())
            c = compare(st, rs, min_gain=0.02)
            cd.gain_s, cd.p_value = float(c.median_gain), float(c.p_value)
            cd.status = {"A_faster": "feasible_faster", "B_faster": "feasible_slower"}.get(c.verdict, "inconclusive")
            cd.reason = f"segment {cd.segment_time:.2f}s vs road {cd.reference_segment_time:.2f}s ({c.verdict}, p={c.p_value:.3f})"
            if cd.status == "feasible_slower" and cd.segment_time > 1.6 * cd.optimistic_s and cd.optimistic_s < cd.reference_segment_time:
                cd.status = "inconclusive"
                cd.reason += (f"; idealised estimate {cd.optimistic_s:.2f}s beats the road, but the line search drove it far slower:"
                              " a search failure, not evidence the route is slow (try a trained policy or more generations)")
        jumps = [c for c in self.candidates if c.kind == "jump" and c.status == "untested"]
        if jumps:
            self._drive_jumps(jumps, ref_lap, generations, popsize, seed, S_confirm, confirm_seed)
        ranking = {}
        for k in range(G):
            rows = [{"id": "reference road", "segment_time": float(np.median(ref_seg[k])), "status": "reference"}]
            rows += [{"id": c.id, "segment_time": c.segment_time, "status": c.status, "reason": c.reason}
                     for c in self.candidates if c.segment == k]
            rows.sort(key=lambda r: (r["segment_time"] is None, r["segment_time"] if r["segment_time"] is not None else 0))
            ranking[k] = rows
        from ..rules import label_run
        out = {"world": self.w.name, "environment": "sim",
               "category": label_run([c.kind for c in self.candidates]) + " (map geometry + normal driving only)",
               "reference_lap_median": float(np.median(ref_lap)), "reference_lap_times": ref_lap.tolist(),
               "candidates": [c.to_dict() for c in self.candidates], "ranking_per_segment": ranking}
        winners = {}
        for c in self.candidates:
            if c.status == "feasible_faster" and c.path is not None and (c.segment not in winners or c.segment_time < winners[c.segment].segment_time):
                winners[c.segment] = c
        if combine and winners:
            self.log(f"combining {len(winners)} segment winner(s) into one lap")
            res, _, _ = self._drive(self._lap_route(list(winners.values())), generations, popsize, seed, S_confirm, confirm_seed)
            lap = res.time[0]
            c = compare(lap, ref_lap, min_gain=0.02) if np.isfinite(lap).any() else None
            out["combined"] = {"uses": [w.id for w in winners.values()], "lap_times": lap.tolist(),
                               "median": float(np.median(lap)), "finish_rate": float(np.isfinite(lap).mean()),
                               "verdict_vs_reference": c.verdict if c else "DNF", "gain_s": float(c.median_gain) if c else None}
        return out

    def _drive_jumps(self, jumps, ref_lap, generations, popsize, seed, S_confirm, confirm_seed):
        """Jumps are judged on the whole lap (the audit's jump path), with take-off speed and air-brake in the search."""
        from .exploit_engine import ExploitEngine
        rep = self.aud.run()
        if rep.jump_path is None:
            for c in jumps:
                c.status, c.reason = "pruned:no_jump_route", "the audit found no ground connection to use the jump"
            return
        j = [x for x in rep.jumps if x.feasible][0]
        eng = ExploitEngine.__new__(ExploitEngine)
        eng.w = self.w
        route = eng._route_from_path(f"{self.w.name}:jump", rep.jump_path, (j.takeoff, j.landing))
        res, _, _ = self._drive(route, generations, popsize, seed, S_confirm, confirm_seed)
        lap = res.time[0]
        for c in jumps:
            c.finish_rate = float(np.isfinite(lap).mean())
            if c.finish_rate < 0.5:
                c.status = "abandoned"
                c.reason += f"; driving search found no reliable landing in {generations} generations (finish {c.finish_rate:.0%}); not proven impossible"
                continue
            cmp_ = compare(lap, ref_lap, min_gain=0.02)
            c.segment_time, c.reference_segment_time = float(np.median(lap)), float(np.median(ref_lap))
            c.gain_s, c.p_value = float(cmp_.median_gain), float(cmp_.p_value)
            c.status = {"A_faster": "feasible_faster", "B_faster": "feasible_slower"}.get(cmp_.verdict, "inconclusive")
            c.reason += f"; whole lap {c.segment_time:.2f}s vs road {c.reference_segment_time:.2f}s ({cmp_.verdict})"

    def blocked_mask(self):
        """Cells of off-road areas whose candidates were pruned / impossible / slower / abandoned (inconclusive ones stay open): a GeoField built with this mask no longer
        points a learned policy into shortcuts that were shown not to pay (see GeoField(block=...))."""
        bad = np.zeros_like(self.w.free)
        good_areas = {int(c.id.split("area")[1]) for c in self.candidates if c.kind == "offroad" and c.status == "feasible_faster"}
        for c in self.candidates:
            if c.kind == "offroad" and c.status not in ("feasible_faster", "untested", "inconclusive"):
                a = int(c.id.split("area")[1])
                if a not in good_areas:
                    bad |= self.lab == a
        return bad
