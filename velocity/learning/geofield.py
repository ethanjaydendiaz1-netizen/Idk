"""Geodesic distance-to-finish fields: the map, not the reference route, defines progress.

Why: route-arclength progress (v2) only rewards driving ALONG the reference line, and the policy only sees the route. On real
maps the fastest way to the finish often leaves the intended road (cuts across grass/dirt, through gaps in walls, over
open platforms) while still crossing every checkpoint. A world-record-style policy must therefore (1) be rewarded for getting
closer to the finish by ANY drivable path and (2) be able to see drivable space off the route.

GeoField(world) precomputes, for every "stage" l (= index of the next checkpoint the car must cross; checkpoints in order, as
the simulator enforces), the cheapest ground distance from every cell to the finish THROUGH the remaining checkpoints:
    D_{G-1}(c) = d(c, finish gate)
    D_l(c)     = min over cells g of gate l  [ d(c, g) + D_{l+1}(g) ]          (one Dijkstra per stage, super-source trick)
Edge costs are the TrackAuditor's (dirt/ice are slower, cells close to walls cost slightly more). Cells the car cannot occupy
get the value of the nearest drivable cell plus the distance to it, so the field is defined everywhere.

Limits (honest): flat 2.5D ground graph. No jumps/airtime edges, no wall-rides, no loops. A shortcut that needs air is not
in the field (the airtime module handles those separately). Real maps need geometry import (not done) for this to work in-game.
"""
from __future__ import annotations

import numpy as np
from scipy import ndimage, sparse
from scipy.sparse.csgraph import dijkstra

from ..sim.world import World, VOID


class GeoField:
    def __init__(self, world: World, clearance: float = 1.3, corridor_only: bool = False, block=None):
        """block: optional bool grid (world.free.shape); True cells are removed from the field, e.g. ShortcutLab.blocked_mask()
        so a policy is not drawn towards shortcuts the lab found slower or could not drive."""
        from ..discovery.audit import TrackAuditor
        self.w = w = world
        aud = TrackAuditor(world, clearance=clearance, clear_pen=0.5)
        if corridor_only or block is not None:
            if corridor_only:                                     # reference: the intended road only (no shortcuts)
                aud.passable &= world.corridor
            if block is not None:
                aud.passable &= ~np.asarray(block, bool)
            aud.nid[:] = -1
            aud.nid[aud.passable] = np.arange(aud.passable.sum())
            aud.Nn = int(aud.passable.sum())
        Nn, G = aud.Nn, len(world.gates)
        r, c, wt = aud._edges()
        S = Nn                                                    # super-source node id
        inv = np.nonzero(aud.passable.ravel())[0]
        fields = np.full((G, *world.free.shape), np.inf, np.float32)
        nxt = None                                                # D_{l+1} on graph nodes
        for l in range(G - 1, -1, -1):
            gc = world.gate_cells(l)
            ids = aud.nid[gc[:, 0], gc[:, 1]]
            ids = np.unique(ids[ids >= 0])
            if len(ids) == 0:
                raise ValueError(f"gate {l} has no drivable cell")
            off = np.zeros(len(ids)) if nxt is None else nxt[ids]
            ok = np.isfinite(off)
            ids, off = ids[ok], off[ok]
            R = np.concatenate([r, np.full(len(ids), S)]); C = np.concatenate([c, ids]); WT = np.concatenate([wt, off + 1e-6])
            A = sparse.csr_matrix((WT, (R, C)), shape=(Nn + 1, Nn + 1))
            d = dijkstra(A, directed=True, indices=S)[:Nn]
            f = np.full(world.free.size, np.inf, np.float64)
            f[inv] = d
            fields[l] = f.reshape(world.free.shape)
            nxt = d
        # fill cells the car cannot be in (and unreachable cells) from the nearest reachable drivable cell
        self.res, self.origin = world.res, world.origin
        H, W = world.free.shape
        self.D = np.empty_like(fields)
        for l in range(G):
            good = np.isfinite(fields[l])
            dist, (iy, ix) = ndimage.distance_transform_edt(~good, return_indices=True)
            self.D[l] = fields[l][iy, ix] + dist * world.res
        gy, gx = np.gradient(self.D, world.res, axis=(1, 2))
        self.gx, self.gy = gx.astype(np.float32), gy.astype(np.float32)
        self._gxf, self._gyf = self.gx.ravel(), self.gy.ravel()       # views for flat-index sampling
        # hazard distance for ray casting: walls AND void (falling off) both end a ray
        hazard = (~world.free) | (world.surface == VOID)
        self.hazard_d = (ndimage.distance_transform_edt(~hazard) * world.res).astype(np.float32)
        self.G = G
        sx, sy, _ = world.start
        self.total = float(self.at(0, np.array([sx]), np.array([sy]))[0])

    # ---- sampling (bilinear, per-car stage) ----
    def _bil(self, grid, x, y):
        fx = (x - self.origin[0]) / self.res - 0.5
        fy = (y - self.origin[1]) / self.res - 0.5
        H, W = grid.shape[-2:]
        x0 = np.clip(np.floor(fx).astype(int), 0, W - 2)
        y0 = np.clip(np.floor(fy).astype(int), 0, H - 2)
        tx, ty = np.clip(fx - x0, 0, 1), np.clip(fy - y0, 0, 1)
        return grid, x0, y0, tx, ty

    def _sample(self, grid3, l, x, y):
        g, x0, y0, tx, ty = self._bil(grid3, x, y)
        l = np.clip(np.asarray(l, int), 0, self.G - 1)
        if np.ndim(l) == 0:
            l = np.full(np.shape(x), int(l))
        g00, g10, g01, g11 = g[l, y0, x0], g[l, y0, x0 + 1], g[l, y0 + 1, x0], g[l, y0 + 1, x0 + 1]
        return (g00 * (1 - tx) + g10 * tx) * (1 - ty) + (g01 * (1 - tx) + g11 * tx) * ty

    def at(self, stage, x, y):
        """Distance to finish (m of weighted ground path) for cars at (x, y) whose next checkpoint is `stage`.
        stage >= G (all crossed = finished) -> 0."""
        stage = np.asarray(stage)
        d = self._sample(self.D, np.minimum(stage, self.G - 1), np.asarray(x, float), np.asarray(y, float))
        return np.where(stage >= self.G, 0.0, d)

    def progress(self, stage, x, y):
        """Metres of geodesic progress made from the start (can exceed route arclength progress when cutting)."""
        return self.total - self.at(stage, x, y)

    def _grad_flat(self, l, x, y):
        """Both gradient components at once with flat-index gathers (same bilinear arithmetic as _sample; ~2x faster).
        l must already be an int array clipped to [0, G-1] with x's shape."""
        H, W = self.gx.shape[-2:]
        fx = (x - self.origin[0]) / self.res - 0.5
        fy = (y - self.origin[1]) / self.res - 0.5
        x0 = np.minimum(np.maximum(np.floor(fx).astype(np.intp), 0), W - 2)
        y0 = np.minimum(np.maximum(np.floor(fy).astype(np.intp), 0), H - 2)
        tx = np.minimum(np.maximum(fx - x0, 0.0), 1.0)
        ty = np.minimum(np.maximum(fy - y0, 0.0), 1.0)
        i = (l * H + y0) * W + x0
        out = []
        for g in (self._gxf, self._gyf):
            g00, g10, g01, g11 = g[i], g[i + 1], g[i + W], g[i + W + 1]
            out.append((g00 * (1 - tx) + g10 * tx) * (1 - ty) + (g01 * (1 - tx) + g11 * tx) * ty)
        return out

    def _stage_arr(self, stage, shape):
        l = np.clip(np.minimum(np.asarray(stage), self.G - 1).astype(np.intp), 0, self.G - 1)
        return np.full(shape, int(l)) if l.ndim == 0 else l

    def direction(self, stage, x, y):
        """Unit vector of steepest descent of the field (the locally shortest way to the finish)."""
        x, y = np.asarray(x, float), np.asarray(y, float)
        gx, gy = self._grad_flat(self._stage_arr(stage, x.shape), x, y)
        n = np.hypot(gx, gy) + 1e-9
        return -gx / n, -gy / n

    def preview(self, stage, x, y, steps=(8.0, 8.0, 16.0, 16.0), sub=2.0):
        """Follow the field downhill from each car; returns list of (x, y) points after cumulative `steps` metres.
        Sub-stepped so it does not jump through thin walls."""
        px, py, out = np.array(x, float), np.array(y, float), []
        l = self._stage_arr(stage, px.shape)
        for L in steps:
            n = max(1, int(round(L / sub)))
            for _ in range(n):
                gx, gy = self._grad_flat(l, px, py)
                nn = np.hypot(gx, gy) + 1e-9
                px, py = px - gx / nn * (L / n), py - gy / nn * (L / n)
            out.append((px.copy(), py.copy()))
        return out

    def rays(self, x, y, psi, angles, max_d=120.0, iters=10):
        """Sphere-traced distance to the nearest wall or void along each ray (B, len(angles)), capped at max_d."""
        B = len(x)
        a = psi[:, None] + np.asarray(angles)[None, :]
        ca, sa = np.cos(a), np.sin(a)
        t = np.zeros((B, len(angles)))
        X = np.broadcast_to(np.asarray(x, float)[:, None], t.shape)
        Y = np.broadcast_to(np.asarray(y, float)[:, None], t.shape)
        g = self.hazard_d.ravel()
        H, W = self.hazard_d.shape
        for _ in range(iters):
            px, py = X + ca * t, Y + sa * t
            fx = (px - self.origin[0]) / self.res - 0.5
            fy = (py - self.origin[1]) / self.res - 0.5
            x0 = np.minimum(np.maximum(np.floor(fx).astype(np.intp), 0), W - 2)
            y0 = np.minimum(np.maximum(np.floor(fy).astype(np.intp), 0), H - 2)
            tx = np.minimum(np.maximum(fx - x0, 0.0), 1.0)
            ty = np.minimum(np.maximum(fy - y0, 0.0), 1.0)
            i = y0 * W + x0
            d = (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - ty) + (g[i + W] * (1 - tx) + g[i + W + 1] * tx) * ty
            t = np.where(d < 0.3, t, np.minimum(t + d, max_d))        # stop at the surface (no overshoot into walls)
        return t
