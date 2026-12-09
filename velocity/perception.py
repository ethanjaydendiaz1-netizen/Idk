"""Perception: telemetry -> consistent vehicle state -> route-relative observation.

Telemetry-first by design. Computer vision is NOT implemented here: it is a supplement for backends
that expose no state, and any such backend must be added behind GameInterface (see docs/INTEGRATION.md).
"""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np
from .interfaces import Telemetry
from .sim.world import World, MU
from .track.route import Route, JUMP


def wrap(a):
    return (a + np.pi) % (2 * np.pi) - np.pi


@dataclass
class VehicleState:
    t: float
    x: float
    y: float
    z: float
    psi: float
    u: float            # forward speed (m/s)
    w: float            # lateral speed (m/s)
    r: float            # yaw rate (rad/s)
    ax: float           # forward accel (m/s^2)
    ay: float           # lateral accel (m/s^2)
    air: bool
    surface: int
    gates: int
    finished: bool
    inferred: tuple = ()   # names of fields that were derived rather than reported


class StateEstimator:
    """Finite-difference estimator with light exponential smoothing. Exact telemetry passes through."""

    def __init__(self, alpha: float = 0.5):
        self.alpha, self.prev, self._acc = alpha, None, (0.0, 0.0)

    def reset(self):
        self.prev, self._acc = None, (0.0, 0.0)

    def update(self, tel: Telemetry) -> VehicleState:
        inferred = []
        p, v = np.asarray(tel.pos, float), None if tel.vel is None else np.asarray(tel.vel, float)
        if v is None and self.prev is not None:
            dt = max(tel.t - self.prev["t"], 1e-6)
            v = (p - self.prev["p"]) / dt
            inferred.append("vel")
        if v is None:
            v = np.zeros(3)
        psi = tel.heading
        if psi is None:
            psi = float(np.arctan2(v[1], v[0])) if np.hypot(v[0], v[1]) > 2 else (self.prev["psi"] if self.prev else 0.0)
            inferred.append("heading")
        c, s = np.cos(psi), np.sin(psi)
        u, w = v[0] * c + v[1] * s, -v[0] * s + v[1] * c
        r = tel.yaw_rate
        if r is None:
            r = wrap(psi - self.prev["psi"]) / max(tel.t - self.prev["t"], 1e-6) if self.prev else 0.0
            inferred.append("yaw_rate")
        ax, ay = self._acc
        if self.prev is not None:
            dt = max(tel.t - self.prev["t"], 1e-6)
            ax_n, ay_n = (u - self.prev["u"]) / dt, (w - self.prev["w"]) / dt + r * u
            ax, ay = self.alpha * ax_n + (1 - self.alpha) * ax, self.alpha * ay_n + (1 - self.alpha) * ay
        self._acc = (ax, ay)
        air = tel.airborne
        if air is None:
            air = bool(abs(v[2]) > 3.0)
            inferred.append("air")
        self.prev = {"t": tel.t, "p": p, "psi": psi, "u": u, "w": w}
        return VehicleState(tel.t, p[0], p[1], p[2], psi, u, w, r, ax, ay, air, tel.surface if tel.surface is not None else 1,
                            tel.gates_passed or 0, tel.finished, tuple(inferred))


LOOKAHEADS = (10.0, 25.0, 50.0, 90.0, 140.0)
OBS_DIM = 7 + len(LOOKAHEADS) + 4


class ObservationBuilder:
    """Route-relative features for learned policies: speed state, line error, upcoming curvature, width, surface, jump flag."""

    def __init__(self, world: World, route: Route):
        self.world, self.route = world, route
        d = np.diff(route.heading)
        self.curv = np.concatenate([[0], wrap(d) / route.ds, [0]])[: route.M]
        self.mu = MU[world.surface_at(route.pts[:, 0], route.pts[:, 1])]
        self.mu = np.where(self.mu <= 0, 1.0, self.mu)

    def nearest(self, x, y, hint=None):
        r = self.route
        lo, hi = (0, r.M) if hint is None else (max(0, hint - 5), min(r.M, hint + 40))
        d2 = (r.pts[lo:hi, 0] - x) ** 2 + (r.pts[lo:hi, 1] - y) ** 2
        return lo + int(np.argmin(d2))

    def build(self, st: VehicleState, hint=None):
        r = self.route
        i = self.nearest(st.x, st.y, hint)
        off = (st.x - r.pts[i, 0]) * r.nrm[i, 0] + (st.y - r.pts[i, 1]) * r.nrm[i, 1]
        herr = wrap(r.heading[i] - st.psi)
        look = [self.curv[min(i + int(L / r.ds), r.M - 1)] * 50.0 for L in LOOKAHEADS]
        j = min(i + int(30 / r.ds), r.M - 1)
        jump_ahead = float(np.any(r.flags[i: min(i + int(120 / r.ds), r.M)] == JUMP))
        obs = np.array([st.u / 100, st.w / 20, st.r, off / max(r.halfw[i], 1), herr, float(st.air), st.ax / 20,
                        *look, r.halfw[j] / 12, self.mu[j], jump_ahead, 1.0 - i / (r.M - 1)], np.float32)
        return obs, i
