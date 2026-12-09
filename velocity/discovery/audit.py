"""Track audit: finds mapper mistakes and unintended connections by *search*, not by assumption.

All outputs are HYPOTHESES (candidates). Nothing here proves a route is valid; the exploit engine tests candidates
against the real gate/finish rules of the environment.
"""
from __future__ import annotations
from dataclasses import dataclass, field
import numpy as np
from scipy import sparse
from scipy.sparse.csgraph import dijkstra
from ..sim.world import World, VOID, SPEED_FACTOR, ROAD
from ..sim.vehicle import VehicleParams, top_speed_over_distance
from .airtime import min_clear_speed, max_land_speed, min_airtime
from ..track.route import Route, JUMP

V_REF = 45.0
DIRS = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)]


@dataclass
class JumpCandidate:
    ramp_index: int
    takeoff: tuple
    landing: tuple
    heading: float
    gap: float
    platform: float
    k: float
    runup: float
    u_min: float
    u_max: float
    attainable: float
    feasible: bool
    min_airtime: float


@dataclass
class AuditReport:
    ground_cost: float
    centerline_cost: float
    geodesic_path: np.ndarray
    offcorridor_segments: list = field(default_factory=list)   # dicts: entry, exit, length, skipped_route_m
    jumps: list = field(default_factory=list)
    jump_cost: float | None = None
    jump_path: np.ndarray | None = None
    unguarded: list = field(default_factory=list)
    open_flanks: list = field(default_factory=list)

    @property
    def ground_saving_m(self):
        return self.centerline_cost - self.ground_cost

    @property
    def jump_saving_m(self):
        return None if self.jump_cost is None else self.ground_cost - self.jump_cost


class TrackAuditor:
    def __init__(self, world: World, vp: VehicleParams | None = None, clearance=1.4, clear_pen=2.0):
        self.w, self.vp, self.clearance, self.clear_pen = world, vp or VehicleParams(), clearance, clear_pen
        self.passable = world.free & (world.surface != VOID) & (world.sdf >= clearance)
        self.nid = -np.ones(world.free.shape, int)
        self.nid[self.passable] = np.arange(self.passable.sum())
        self.Nn = int(self.passable.sum())
        sf = SPEED_FACTOR[np.clip(world.surface, 0, 3)]
        self.sf = np.where(sf <= 0, 1.0, sf)
        self.pen = 1.0 + clear_pen * np.clip((3.5 - world.sdf) / 3.5, 0, 1)

    # ---------- graph
    def _edges(self):
        w = self.w
        H, W = w.free.shape
        rows, cols, wt = [], [], []
        for dx, dy in DIRS:
            ys, xs = np.nonzero(self.passable)
            y2, x2 = ys + dy, xs + dx
            ok = (y2 >= 0) & (y2 < H) & (x2 >= 0) & (x2 < W)
            ys, xs, y2, x2 = ys[ok], xs[ok], y2[ok], x2[ok]
            ok = self.passable[y2, x2]
            ys, xs, y2, x2 = ys[ok], xs[ok], y2[ok], x2[ok]
            step = np.hypot(dx, dy) * w.res
            cost = step * 0.5 * (self.pen[ys, xs] / self.sf[ys, xs] + self.pen[y2, x2] / self.sf[y2, x2])
            rows.append(self.nid[ys, xs]); cols.append(self.nid[y2, x2]); wt.append(cost)
        return np.concatenate(rows), np.concatenate(cols), np.concatenate(wt)

    def geodesic(self, extra_edges=None):
        """Cheapest ground path that crosses every gate in order (layered graph, optimal over gate-crossing points)."""
        w, G, Nn = self.w, len(self.w.gates), self.Nn
        r, c, wt = self._edges()
        R, C, WT = [], [], []
        for l in range(G + 1):
            R.append(r + l * Nn); C.append(c + l * Nn); WT.append(wt)
        for l in range(G):
            gc = w.gate_cells(l)
            ids = self.nid[gc[:, 0], gc[:, 1]]
            ids = ids[ids >= 0]
            R.append(ids + l * Nn); C.append(ids + (l + 1) * Nn); WT.append(np.full(len(ids), 1e-6))
        if extra_edges:
            for (a, b, cost) in extra_edges:
                for l in range(G + 1):
                    R.append(np.array([a + l * Nn])); C.append(np.array([b + l * Nn])); WT.append(np.array([cost]))
        A = sparse.csr_matrix((np.concatenate(WT), (np.concatenate(R), np.concatenate(C))), shape=((G + 1) * Nn, (G + 1) * Nn))
        sx, sy, _ = w.start
        iy, ix = w._ij(np.array([sx]), np.array([sy]))
        src = self.nid[iy[0], ix[0]]
        if src < 0:
            raise ValueError("start cell not passable")
        dist, pred = dijkstra(A, directed=True, indices=src, return_predecessors=True)
        gc = w.gate_cells(G - 1)
        tid = self.nid[gc[:, 0], gc[:, 1]]
        tid = tid[tid >= 0] + G * Nn
        best = tid[np.argmin(dist[tid])]
        if not np.isfinite(dist[best]):
            return float("inf"), None
        path, n = [], best
        inv = np.nonzero(self.passable.ravel())[0]
        while n != src and n >= 0:
            path.append(inv[n % Nn])
            n = pred[n]
        path.append(inv[src])
        idx = np.array(path[::-1])
        ys, xs = np.unravel_index(idx, self.passable.shape)
        x, y = w.cell_xy(ys, xs)
        xy = np.stack([x, y], 1)
        keep = np.r_[True, np.hypot(*np.diff(xy, axis=0).T) > 1e-9]
        return float(dist[best]), xy[keep]

    def polyline_cost(self, pts: np.ndarray) -> float:
        w = self.w
        seg = np.hypot(*np.diff(pts, axis=0).T)
        mid = 0.5 * (pts[1:] + pts[:-1])
        iy, ix = w._ij(mid[:, 0], mid[:, 1])
        return float(np.sum(seg * self.pen[iy, ix] / self.sf[iy, ix]))

    # ---------- structure audits
    def offcorridor(self, path: np.ndarray) -> list[dict]:
        w = self.w
        iy, ix = w._ij(path[:, 0], path[:, 1])
        off = ~w.corridor[iy, ix]
        route = Route.from_points("c", w.route_pts, w.route_halfw, 2.0)
        s = route.progress(path[:, 0], path[:, 1])
        segs, i, n = [], 0, len(path)
        while i < n:
            if off[i]:
                j = i
                while j < n and off[j]:
                    j += 1
                a, b = max(i - 1, 0), min(j, n - 1)
                plen = float(np.hypot(*np.diff(path[a:b + 1], axis=0).T).sum())
                segs.append({"entry": tuple(path[a]), "exit": tuple(path[b]), "length": plen,
                             "skipped_route_m": float(max(s[b] - s[a] - plen, 0.0)), "s_from": float(s[a]), "s_to": float(s[b])})
                i = j
            else:
                i += 1
        return [g for g in segs if g["skipped_route_m"] > 5.0]

    def unguarded_stretches(self, factor=3.0, frac=0.4):
        """Route stretches with no gate for a large share of the lap: where a cut would go unnoticed."""
        w = self.w
        route = Route.from_points("c", w.route_pts, w.route_halfw, 2.0)
        mid = np.stack([(w.gates[:, 0] + w.gates[:, 2]) / 2, (w.gates[:, 1] + w.gates[:, 3]) / 2], 1)
        sg = np.concatenate([[0.0], route.progress(mid[:, 0], mid[:, 1])])
        gaps = np.diff(sg)
        med = float(np.median(gaps))
        return [{"from_gate": i - 1, "to_gate": i, "s_from": float(sg[i]), "s_to": float(sg[i + 1]), "length": float(g),
                 "median_spacing": med} for i, g in enumerate(gaps) if g > frac * route.length or g > factor * med]

    def open_flanks(self, reach=1.5):
        w, out = self.w, []
        for k, g in enumerate(w.gates):
            d = np.array([g[2] - g[0], g[3] - g[1]]); L = np.hypot(*d); d /= L
            for end, sgn in ((np.array(g[:2]), -1), (np.array(g[2:]), 1)):
                p = end + sgn * d * reach
                if w.is_free_xy(p[0], p[1]) and w.surface_at(np.array([p[0]]), np.array([p[1]]))[0] != VOID:
                    out.append({"gate": k, "end": tuple(end)})
        return out

    def jump_candidates(self, max_scan=250.0) -> list[JumpCandidate]:
        w, vp, out = self.w, self.vp, []
        for i, rp in enumerate(w.ramps):
            d = np.array([np.cos(rp.heading), np.sin(rp.heading)])
            p0 = rp.end
            ts = np.arange(0.0, max_scan, 0.5)
            pts = p0[None] + ts[:, None] * d[None]
            iy, ix = w._ij(pts[:, 0], pts[:, 1])
            free, surf = w.free[iy, ix], w.surface[iy, ix]
            void = free & (surf == VOID)
            if not void.any():
                continue
            a = int(np.argmax(void))
            tail = ~void[a:]
            if not tail.any():
                continue
            b = a + int(np.argmax(tail))
            if not (free[b] and surf[b] != VOID):
                continue
            gap = float(ts[b] - ts[a])
            c = b
            while c < len(ts) and free[c] and surf[c] != VOID:
                c += 1
            platform = float(ts[min(c, len(ts) - 1)] - ts[b])
            back = np.arange(0.0, 600.0, 1.0)
            bp = rp.center - back[:, None] * d[None] * 1.0
            by, bx = w._ij(bp[:, 0], bp[:, 1])
            okb = w.free[by, bx] & (w.surface[by, bx] != VOID) & (w.sdf[by, bx] > 1.0)
            runup = float(back[np.argmin(okb)] if (~okb).any() else back[-1])
            att = top_speed_over_distance(vp, runup)
            u_min, u_max = min_clear_speed(gap, rp.k, vp.gravity) * 1.04, max_land_speed(gap, platform, rp.k, vp.gravity) * 0.97
            out.append(JumpCandidate(i, tuple(p0), tuple(p0 + ts[b] * d), rp.heading, gap, platform, rp.k, runup, u_min, u_max, att,
                                     bool(att >= u_min and u_min < u_max), min_airtime(gap, rp.k, vp.gravity)))
        return out

    # ---------- orchestration
    def run(self) -> AuditReport:
        cost, path = self.geodesic()
        center_cost = self.polyline_cost(self.w.route_pts)
        rep = AuditReport(cost, center_cost, path)
        if path is not None:
            rep.offcorridor_segments = self.offcorridor(path)
        rep.unguarded, rep.open_flanks = self.unguarded_stretches(), self.open_flanks()
        rep.jumps = self.jump_candidates()
        feas = [j for j in rep.jumps if j.feasible]
        if feas:
            edges = []
            for j in feas:
                a, b = self._cell_id(j.takeoff), self._cell_id(j.landing)
                if a >= 0 and b >= 0:
                    t_air = j.gap / max(j.u_min, 1.0)
                    edges.append((a, b, (j.gap + 8.0 * 0) * 1.0 + V_REF * t_air * 0.15 + 4.0))
            if edges:
                rep.jump_cost, rep.jump_path = self.geodesic(edges)
        return rep

    def _cell_id(self, p):
        iy, ix = self.w._ij(np.array([p[0]]), np.array([p[1]]))
        n = self.nid[iy[0], ix[0]]
        if n >= 0:
            return int(n)
        # snap to nearest passable cell
        ys, xs = np.nonzero(self.passable)
        x, y = self.w.cell_xy(ys, xs)
        k = int(np.argmin((x - p[0]) ** 2 + (y - p[1]) ** 2))
        return int(self.nid[ys[k], xs[k]])


def smooth_path(path: np.ndarray, window_m=10.0, ds=2.0) -> np.ndarray:
    seg = np.hypot(*np.diff(path, axis=0).T)
    s = np.concatenate([[0], np.cumsum(seg)])
    si = np.arange(0, s[-1], ds)
    P = np.stack([np.interp(si, s, path[:, 0]), np.interp(si, s, path[:, 1])], 1)
    k = max(1, int(window_m / ds))
    ker = np.ones(2 * k + 1) / (2 * k + 1)
    Pp = np.pad(P, ((k, k), (0, 0)), mode="edge")
    Q = np.stack([np.convolve(Pp[:, 0], ker, "valid"), np.convolve(Pp[:, 1], ker, "valid")], 1)
    Q[0], Q[-1] = P[0], P[-1]
    return Q
