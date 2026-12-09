"""Parametric, vectorised racing-line follower.

Parameters (searched by CMA-ES / compared across policy presets):
  * lateral offsets at K knots along the route (the racing line: entry, apex, exit all emerge from these)
  * g_scale       fraction of lateral grip the speed profile is allowed to use
  * brake_scale   fraction of braking capacity used when planning braking points
  * ld0, kv       pure-pursuit lookahead = ld0 + kv * speed
  * v_jump        speed cap on jump-flagged waypoints (lower = shorter airtime, if the gap is still cleared)
  * airbrake      brake while airborne (1) or not (0)
The speed profile is a forward/backward pass over the offset line, so braking points are planned
for the *whole* upcoming section, not corner by corner.
"""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..sim.world import World, MU
from ..track.route import Route, JUMP


def wrap(a):
    return (a + np.pi) % (2 * np.pi) - np.pi


class LineParamSpace:
    TAIL = ("g_scale", "brake_scale", "ld0", "kv", "v_jump", "airbrake")
    TAIL_LO = np.array([0.55, 0.5, 3.0, 0.0, 30.0, 0.0])
    TAIL_HI = np.array([1.20, 1.0, 16.0, 0.30, 90.0, 1.0])
    TAIL_DEFAULT = np.array([0.80, 0.80, 8.0, 0.12, 55.0, 1.0])
    OFF_LIM = 0.95

    def __init__(self, route: Route, knot_spacing: float = 30.0):
        self.route = route
        self.K = max(3, int(route.length / knot_spacing) + 1)
        self.D = self.K + len(self.TAIL)
        self.B = route.interp_matrix(self.K)
        self.lo = np.concatenate([np.full(self.K, -self.OFF_LIM), self.TAIL_LO])
        self.hi = np.concatenate([np.full(self.K, self.OFF_LIM), self.TAIL_HI])

    def to_z(self, vals):
        return np.clip((np.asarray(vals, float) - self.lo) / (self.hi - self.lo), 0, 1)

    def default(self, **tail):
        t = dict(zip(self.TAIL, self.TAIL_DEFAULT)); t.update(tail)
        return self.to_z(np.concatenate([np.zeros(self.K), [t[k] for k in self.TAIL]]))

    def decode(self, Z):
        V = self.lo + np.atleast_2d(Z) * (self.hi - self.lo)
        d = {"off": V[:, : self.K]}
        for i, k in enumerate(self.TAIL):
            d[k] = V[:, self.K + i]
        return d


class LinePolicy:
    def __init__(self, world: World, route: Route, vp: VehicleParams, space: LineParamSpace, margin: float = 1.6):
        self.world, self.route, self.vp, self.space = world, route, vp, space
        self.usable = np.maximum(route.halfw - margin, 0.3)
        sx, sy = route.pts[:, 0], route.pts[:, 1]
        self.mu_wp = MU[world.surface_at(sx, sy).clip(0, 3)]
        self.mu_wp = np.where(self.mu_wp <= 0, 1.0, self.mu_wp)
        self.lock = route.lock_mask()

    def prepare(self, Z, repeat: int = 1):
        r, vp = self.route, self.vp
        d = self.space.decode(Z)
        off = d["off"] @ self.space.B.T * (1 - self.lock)[None]
        line = r.pts[None] + r.nrm[None] * (off * self.usable[None])[..., None]
        dd = np.diff(line, axis=1)
        seg = np.hypot(dd[..., 0], dd[..., 1]) + 1e-9
        ang = np.arctan2(dd[..., 1], dd[..., 0])
        kap = np.zeros(line.shape[:2])
        kap[:, 1:-1] = wrap(np.diff(ang, axis=1)) / (0.5 * (seg[:, :-1] + seg[:, 1:]))
        kap[:, 0], kap[:, -1] = kap[:, 1], kap[:, -2]
        kap = np.abs(kap)
        kap = (np.pad(kap, ((0, 0), (1, 1)), mode="edge")[:, :-2] + 2 * kap + np.pad(kap, ((0, 0), (1, 1)), mode="edge")[:, 2:]) / 4
        v = np.sqrt(d["g_scale"][:, None] * vp.lat_g * self.mu_wp[None] / np.maximum(kap, 1e-4))
        v = np.minimum(v, 0.97 * vp.vmax)
        jmask = (r.flags == JUMP)[None]
        v = np.where(jmask, d["v_jump"][:, None], v)
        a_b = d["brake_scale"][:, None] * vp.brake * self.mu_wp[None] * 0.8
        for i in range(r.M - 2, -1, -1):
            v[:, i] = np.minimum(v[:, i], np.sqrt(v[:, i + 1] ** 2 + 2 * a_b[:, i] * seg[:, i]))
        rep = lambda a: np.repeat(a, repeat, axis=0)
        self.line, self.vprof = rep(line), rep(v)
        self.ld0, self.kv = rep(d["ld0"]), rep(d["kv"])
        self.airbrake = rep(d["airbrake"]) > 0.5
        self.idx = np.zeros(len(self.line), int)
        self._rows = np.arange(len(self.line))
        return self

    def progress_s(self):
        return self.route.s[self.idx]

    def act(self, sim: BatchSim):
        r, vp, rows = self.route, self.vp, self._rows
        win = self.idx[:, None] + np.arange(-2, 14)[None]
        win = np.clip(win, 0, r.M - 1)
        pw = self.line[rows[:, None], win]
        d2 = (pw[..., 0] - sim.x[:, None]) ** 2 + (pw[..., 1] - sim.y[:, None]) ** 2
        self.idx = np.maximum(self.idx, win[rows, np.argmin(d2, axis=1)])
        Ld = self.ld0 + self.kv * np.abs(sim.u)
        sh = np.ceil(Ld / r.ds).astype(int)
        it = np.minimum(self.idx + sh, r.M - 1)
        tgt = self.line[rows, it]
        dx, dy = tgt[:, 0] - sim.x, tgt[:, 1] - sim.y
        alpha = wrap(np.arctan2(dy, dx) - sim.psi)
        dist = np.maximum(np.hypot(dx, dy), 1.0)
        delta = np.arctan(vp.wheelbase * 2 * np.sin(alpha) / dist)
        steer = np.clip(delta / (vp.steer_max / (1 + (sim.u / vp.u_ref) ** 2)), -1, 1)
        vt = self.vprof[rows, np.minimum(self.idx + 2, r.M - 1)]
        err = sim.u - vt
        gas = np.clip(1 - err / 1.0, 0, 1)
        brake = np.clip((err - 0.5) / 3.0, 0, 1)
        air = sim.air
        steer = np.where(air, 0.0, steer)
        gas = np.where(air, 0.0, gas)
        brake = np.where(air, self.airbrake.astype(float), brake)
        return steer, gas, brake
