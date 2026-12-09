"""Route = ordered waypoints the controller follows. Intended routes come from the track; alternative
routes come from the discovery engine (geodesic cuts, jump lines)."""
from __future__ import annotations
from dataclasses import dataclass, field
import numpy as np

NORMAL, JUMP = 0, 1


@dataclass
class Route:
    name: str
    pts: np.ndarray
    halfw: np.ndarray
    flags: np.ndarray
    ds: float
    s: np.ndarray = field(init=False)
    nrm: np.ndarray = field(init=False)
    heading: np.ndarray = field(init=False)
    length: float = field(init=False)

    def __post_init__(self):
        d = np.diff(self.pts, axis=0)
        seg = np.hypot(d[:, 0], d[:, 1])
        self.s = np.concatenate([[0], np.cumsum(seg)])
        self.length = float(self.s[-1])
        ang = np.arctan2(d[:, 1], d[:, 0])
        self.heading = np.concatenate([ang, ang[-1:]])
        self.nrm = np.stack([-np.sin(self.heading), np.cos(self.heading)], 1)

    @property
    def M(self):
        return len(self.pts)

    @classmethod
    def from_points(cls, name, pts, halfw, ds=4.0, flags=None):
        pts = np.asarray(pts, float)
        seg = np.hypot(*np.diff(pts, axis=0).T)
        s = np.concatenate([[0], np.cumsum(seg)])
        n = max(3, int(round(s[-1] / ds)) + 1)
        si = np.linspace(0, s[-1], n)
        P = np.stack([np.interp(si, s, pts[:, 0]), np.interp(si, s, pts[:, 1])], 1)
        hw = np.interp(si, s, np.broadcast_to(np.asarray(halfw, float), (len(pts),)))
        fl = np.zeros(n, int) if flags is None else np.asarray(flags, int)[np.minimum(np.searchsorted(s, si), len(pts) - 1)]
        return cls(name, P, hw, fl, float(s[-1] / (n - 1)))

    @classmethod
    def intended(cls, world, ds=4.0):
        return cls.from_points(f"{world.name}:intended", world.route_pts, world.route_halfw, ds)

    def interp_matrix(self, K: int) -> np.ndarray:
        """(M, K) hat-basis matrix: knot values -> per-waypoint values."""
        kx = np.linspace(0, self.M - 1, K)
        idx = np.arange(self.M)[:, None]
        return np.clip(1 - np.abs(idx - kx[None]) / (kx[1] - kx[0]), 0, 1)

    def lock_mask(self, dilate: int = 3) -> np.ndarray:
        m = (self.flags == JUMP).astype(float)
        if dilate:
            k = np.ones(2 * dilate + 1)
            m = (np.convolve(np.pad(m, dilate), k, mode="valid") > 0).astype(float)
        return m

    def progress(self, x, y):
        d2 = (self.pts[None, :, 0] - np.asarray(x)[:, None]) ** 2 + (self.pts[None, :, 1] - np.asarray(y)[:, None]) ** 2
        return self.s[np.argmin(d2, axis=1)]
