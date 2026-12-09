"""Rasterised 2.5D track world used by the offline surrogate simulator.

IMPORTANT: this is a *surrogate*, not Trackmania. It exists so every subsystem (control, search,
discovery, knowledge base, experiment management) can be developed and regression-tested offline.
Anything learned here is labelled environment="sim" and can never be promoted to a real-game fact.
"""
from __future__ import annotations
from dataclasses import dataclass, field
import numpy as np
from scipy import ndimage

VOID, ROAD, DIRT, ICE = 0, 1, 2, 3
SURFACE_NAMES = {VOID: "void", ROAD: "road", DIRT: "dirt", ICE: "ice"}
MU = np.array([0.0, 1.0, 0.6, 0.18])      # grip multiplier
ENG = np.array([0.0, 1.0, 0.8, 0.3])      # traction-limited engine multiplier
ROLL = np.array([0.0, 0.0, 1.5, 0.2])     # extra rolling resistance (m/s^2)
SPEED_FACTOR = np.array([0.0, 1.0, 0.62, 0.9])  # coarse "how fast can you go" used by geodesic audit


def densify(pts: np.ndarray, ds: float) -> np.ndarray:
    pts = np.asarray(pts, float)
    seg = np.hypot(*np.diff(pts, axis=0).T)
    s = np.concatenate([[0], np.cumsum(seg)])
    n = max(2, int(round(s[-1] / ds)) + 1)
    si = np.linspace(0, s[-1], n)
    return np.stack([np.interp(si, s, pts[:, 0]), np.interp(si, s, pts[:, 1])], 1)


def smooth_polyline(pts: np.ndarray, radius: float = 25.0, n_arc: int = 8) -> np.ndarray:
    """Round the corners of a waypoint polyline with circular-ish fillets (quadratic Beziers)."""
    pts = np.asarray(pts, float)
    out = [pts[0]]
    for i in range(1, len(pts) - 1):
        a, b, c = pts[i - 1], pts[i], pts[i + 1]
        ra = min(radius, np.linalg.norm(b - a) * 0.45)
        rc = min(radius, np.linalg.norm(c - b) * 0.45)
        p0 = b + (a - b) / max(np.linalg.norm(a - b), 1e-9) * ra
        p2 = b + (c - b) / max(np.linalg.norm(c - b), 1e-9) * rc
        for t in np.linspace(0, 1, n_arc):
            out.append((1 - t) ** 2 * p0 + 2 * (1 - t) * t * b + t ** 2 * p2)
    out.append(pts[-1])
    return np.array(out)


@dataclass
class RampInfo:
    center: tuple
    heading: float
    k: float            # rise/run launch slope
    length: float
    width: float

    @property
    def end(self) -> np.ndarray:
        c = np.array(self.center)
        return c + 0.5 * self.length * np.array([np.cos(self.heading), np.sin(self.heading)])


def _poly_mask(poly: np.ndarray, X: np.ndarray, Y: np.ndarray) -> np.ndarray:
    inside = np.zeros(X.shape, bool)
    x, y = poly[:, 0], poly[:, 1]
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi, xj, yj = x[i], y[i], x[j], y[j]
        cond = ((yi > Y) != (yj > Y)) & (X < (xj - xi) * (Y - yi) / (yj - yi + 1e-12) + xi)
        inside ^= cond
        j = i
    return inside


@dataclass
class World:
    name: str
    origin: tuple
    res: float
    free: np.ndarray            # bool (H, W): not a solid wall
    surface: np.ndarray         # int8
    ramp_k: np.ndarray          # float32
    corridor: np.ndarray        # bool: cells inside the *intended* corridor
    gates: np.ndarray           # (G, 4)
    start: tuple                # x, y, heading
    ramps: list[RampInfo]
    route_pts: np.ndarray       # intended centreline
    route_halfw: np.ndarray
    meta: dict = field(default_factory=dict)

    def __post_init__(self):
        inside = ndimage.distance_transform_edt(self.free) * self.res
        outside = ndimage.distance_transform_edt(~self.free) * self.res
        self.sdf = (inside - outside).astype(np.float32)
        gy, gx = np.gradient(self.sdf, self.res)
        self.gx, self.gy = gx.astype(np.float32), gy.astype(np.float32)
        self.H, self.W = self.free.shape

    # ----- sampling -----
    def _ij(self, x, y):
        ix = np.clip(((x - self.origin[0]) / self.res).astype(int), 0, self.W - 1)
        iy = np.clip(((y - self.origin[1]) / self.res).astype(int), 0, self.H - 1)
        return iy, ix

    def surface_at(self, x, y):
        iy, ix = self._ij(x, y)
        return self.surface[iy, ix]

    def ramp_at(self, x, y):
        iy, ix = self._ij(x, y)
        return self.ramp_k[iy, ix]

    def _bilinear(self, grid, x, y):
        fx = (x - self.origin[0]) / self.res - 0.5
        fy = (y - self.origin[1]) / self.res - 0.5
        x0 = np.clip(np.floor(fx).astype(int), 0, self.W - 2)
        y0 = np.clip(np.floor(fy).astype(int), 0, self.H - 2)
        tx = np.clip(fx - x0, 0, 1)
        ty = np.clip(fy - y0, 0, 1)
        g00, g10 = grid[y0, x0], grid[y0, x0 + 1]
        g01, g11 = grid[y0 + 1, x0], grid[y0 + 1, x0 + 1]
        return (g00 * (1 - tx) + g10 * tx) * (1 - ty) + (g01 * (1 - tx) + g11 * tx) * ty

    def sdf_at(self, x, y):
        return self._bilinear(self.sdf, x, y)

    def normal_at(self, x, y):
        gx, gy = self._bilinear(self.gx, x, y), self._bilinear(self.gy, x, y)
        n = np.hypot(gx, gy) + 1e-9
        return gx / n, gy / n

    def is_free_xy(self, x, y):
        iy, ix = self._ij(np.asarray(x), np.asarray(y))
        return self.free[iy, ix]

    def cell_xy(self, iy, ix):
        return (ix + 0.5) * self.res + self.origin[0], (iy + 0.5) * self.res + self.origin[1]

    def gate_cells(self, k: int, step: float = 0.5) -> np.ndarray:
        g = self.gates[k]
        n = max(2, int(np.hypot(g[2] - g[0], g[3] - g[1]) / step))
        t = np.linspace(0, 1, n)
        xs, ys = g[0] + t * (g[2] - g[0]), g[1] + t * (g[3] - g[1])
        iy, ix = self._ij(xs, ys)
        ok = self.free[iy, ix] & (self.surface[iy, ix] != VOID)
        return np.unique(np.stack([iy[ok], ix[ok]], 1), axis=0)


class TrackBuilder:
    def __init__(self, name: str, bounds: tuple, res: float = 1.0):
        x0, y0, x1, y1 = bounds
        self.name, self.res, self.origin = name, res, (x0, y0)
        self.W, self.H = int((x1 - x0) / res), int((y1 - y0) / res)
        self.free = np.zeros((self.H, self.W), bool)
        self.surface = np.zeros((self.H, self.W), np.int8)
        self.ramp_k = np.zeros((self.H, self.W), np.float32)
        self.corridor = np.zeros((self.H, self.W), bool)
        self.gates: list = []
        self.ramps: list[RampInfo] = []
        self._start = (0.0, 0.0, 0.0)

    def _grid_xy(self, bb):
        x0, y0 = self.origin
        i0 = max(0, int((bb[0] - x0) / self.res) - 1); i1 = min(self.W, int((bb[2] - x0) / self.res) + 2)
        j0 = max(0, int((bb[1] - y0) / self.res) - 1); j1 = min(self.H, int((bb[3] - y0) / self.res) + 2)
        xs = (np.arange(i0, i1) + 0.5) * self.res + x0
        ys = (np.arange(j0, j1) + 0.5) * self.res + y0
        X, Y = np.meshgrid(xs, ys)
        return (slice(j0, j1), slice(i0, i1)), X, Y

    def paint_poly(self, poly, surface=ROAD, ramp_k=0.0, intended=False, free=True):
        poly = np.asarray(poly, float)
        sl, X, Y = self._grid_xy((poly[:, 0].min(), poly[:, 1].min(), poly[:, 0].max(), poly[:, 1].max()))
        m = _poly_mask(poly, X, Y)
        self.free[sl][m] = free
        self.surface[sl][m] = surface if free else VOID
        self.ramp_k[sl][m] = ramp_k
        if intended:
            self.corridor[sl][m] = True

    def paint_disk(self, c, r, surface=ROAD, intended=False):
        sl, X, Y = self._grid_xy((c[0] - r, c[1] - r, c[0] + r, c[1] + r))
        m = (X - c[0]) ** 2 + (Y - c[1]) ** 2 <= r * r
        self.free[sl][m] = True
        self.surface[sl][m] = surface
        if intended:
            self.corridor[sl][m] = True

    def corridor_along(self, pts, halfw, surface=ROAD, intended=True):
        pts = np.asarray(pts, float)
        hw = np.broadcast_to(np.asarray(halfw, float), (len(pts),))
        for i in range(len(pts) - 1):
            d = pts[i + 1] - pts[i]
            n = np.array([-d[1], d[0]]) / (np.hypot(*d) + 1e-9)
            quad = np.array([pts[i] + n * hw[i], pts[i + 1] + n * hw[i + 1],
                             pts[i + 1] - n * hw[i + 1], pts[i] - n * hw[i]])
            self.paint_poly(quad, surface, intended=intended)
            self.paint_disk(pts[i + 1], hw[i + 1], surface, intended=intended)
        self.paint_disk(pts[0], hw[0], surface, intended=intended)

    def void_rect(self, center, heading, length, width):
        self.paint_poly(_rect(center, heading, length, width), surface=VOID)

    def ramp(self, center, heading, length, width, k):
        self.paint_poly(_rect(center, heading, length, width), ROAD, ramp_k=k, intended=False)
        self.ramps.append(RampInfo(tuple(center), heading, k, length, width))

    def gate_on(self, pts, dist, halfw):
        pts = np.asarray(pts, float)
        seg = np.hypot(*np.diff(pts, axis=0).T)
        s = np.concatenate([[0], np.cumsum(seg)])
        x, y = np.interp(dist, s, pts[:, 0]), np.interp(dist, s, pts[:, 1])
        i = min(np.searchsorted(s, dist), len(pts) - 1)
        d = pts[i] - pts[max(i - 1, 0)]
        n = np.array([-d[1], d[0]]) / (np.hypot(*d) + 1e-9)
        a, b = np.array([x, y]) + n * (halfw + 0.5), np.array([x, y]) - n * (halfw + 0.5)
        self.gates.append([a[0], a[1], b[0], b[1]])

    def set_start(self, x, y, heading):
        self._start = (x, y, heading)

    def build(self, route_pts, route_halfw, meta=None) -> World:
        return World(self.name, self.origin, self.res, self.free, self.surface, self.ramp_k,
                     self.corridor, np.array(self.gates, float), self._start, self.ramps,
                     np.asarray(route_pts, float), np.broadcast_to(route_halfw, (len(route_pts),)).copy(),
                     meta or {})


def _rect(center, heading, length, width):
    c = np.array(center, float)
    f = np.array([np.cos(heading), np.sin(heading)]) * length / 2
    n = np.array([-np.sin(heading), np.cos(heading)]) * width / 2
    return np.array([c + f + n, c + f - n, c - f - n, c - f + n])
