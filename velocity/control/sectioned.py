"""Hierarchical / sectioned line controller: a different policy (line + speed profile + tail parameters) per route section,
blended smoothly across each boundary. This is how "specialised section controllers" and hybrid/transplanted policies are
executed WITHOUT merging their parameter vectors, so the original policies stay intact.
With a single section it is numerically identical to LinePolicy (tested)."""
from __future__ import annotations
import numpy as np
from ..sim.vehicle import BatchSim
from ..track.route import JUMP
from .line_policy import LinePolicy, wrap


class SectionedLinePolicy(LinePolicy):
    def section_weights(self, bounds, blend=30.0):
        s = self.route.s
        edges = np.asarray(bounds, float)[1:-1]
        sig = lambda x: 1.0 / (1.0 + np.exp(-np.clip(x, -50, 50)))
        cum = [np.ones_like(s)] + [sig((s - e) / (blend / 4.0)) for e in edges] + [np.zeros_like(s)]
        return np.stack([cum[k] - cum[k + 1] for k in range(len(edges) + 1)], 1)          # (M, nsec)

    def prepare_sections(self, Zs, bounds, repeat=1, blend=30.0):
        Zs = np.asarray(Zs, float)
        if Zs.ndim == 2:
            Zs = Zs[None]
        N, nsec, D = Zs.shape
        r, vp = self.route, self.vp
        Wt = self.section_weights(bounds, blend)                                              # (M, nsec)
        dec = [self.space.decode(Zs[:, k]) for k in range(nsec)]
        mix = lambda f: sum(f(dec[k])[:, None] * Wt[None, :, k] for k in range(nsec))          # (N, M)
        off = sum((dec[k]["off"] @ self.space.B.T) * Wt[None, :, k] for k in range(nsec)) * (1 - self.lock)[None]
        g_scale, brake_scale = mix(lambda d: d["g_scale"]), mix(lambda d: d["brake_scale"])
        ld0, kv, v_jump = mix(lambda d: d["ld0"]), mix(lambda d: d["kv"]), mix(lambda d: d["v_jump"])
        dom = np.argmax(Wt, axis=1)
        airbrake = np.stack([dec[dom[m]]["airbrake"] for m in range(r.M)], 1) > 0.5            # (N, M)

        line = r.pts[None] + r.nrm[None] * (off * self.usable[None])[..., None]
        dd = np.diff(line, axis=1)
        seg = np.hypot(dd[..., 0], dd[..., 1]) + 1e-9
        ang = np.arctan2(dd[..., 1], dd[..., 0])
        kap = np.zeros(line.shape[:2])
        kap[:, 1:-1] = wrap(np.diff(ang, axis=1)) / (0.5 * (seg[:, :-1] + seg[:, 1:]))
        kap[:, 0], kap[:, -1] = kap[:, 1], kap[:, -2]
        kap = np.abs(kap)
        pe = np.pad(kap, ((0, 0), (1, 1)), mode="edge")
        kap = (pe[:, :-2] + 2 * kap + pe[:, 2:]) / 4
        v = np.sqrt(g_scale * vp.lat_g * self.mu_wp[None] / np.maximum(kap, 1e-4))
        v = np.minimum(v, 0.97 * vp.vmax)
        v = np.where((r.flags == JUMP)[None], v_jump, v)
        a_b = brake_scale * vp.brake * self.mu_wp[None] * 0.8
        for i in range(r.M - 2, -1, -1):
            v[:, i] = np.minimum(v[:, i], np.sqrt(v[:, i + 1] ** 2 + 2 * a_b[:, i] * seg[:, i]))
        rep = lambda a: np.repeat(a, repeat, axis=0)
        self.line, self.vprof = rep(line), rep(v)
        self.ld0_wp, self.kv_wp, self.airbrake_wp = rep(ld0), rep(kv), rep(airbrake)
        self.idx = np.zeros(len(self.line), int)
        self._rows = np.arange(len(self.line))
        return self

    def act(self, sim: BatchSim):
        r, vp, rows = self.route, self.vp, self._rows
        win = np.clip(self.idx[:, None] + np.arange(-2, 14)[None], 0, r.M - 1)
        pw = self.line[rows[:, None], win]
        d2 = (pw[..., 0] - sim.x[:, None]) ** 2 + (pw[..., 1] - sim.y[:, None]) ** 2
        self.idx = np.maximum(self.idx, win[rows, np.argmin(d2, axis=1)])
        Ld = self.ld0_wp[rows, self.idx] + self.kv_wp[rows, self.idx] * np.abs(sim.u)
        it = np.minimum(self.idx + np.ceil(Ld / r.ds).astype(int), r.M - 1)
        tgt = self.line[rows, it]
        dx, dy = tgt[:, 0] - sim.x, tgt[:, 1] - sim.y
        alpha = wrap(np.arctan2(dy, dx) - sim.psi)
        dist = np.maximum(np.hypot(dx, dy), 1.0)
        delta = np.arctan(vp.wheelbase * 2 * np.sin(alpha) / dist)
        steer = np.clip(delta / (vp.steer_max / (1 + (sim.u / vp.u_ref) ** 2)), -1, 1)
        vt = self.vprof[rows, np.minimum(self.idx + 2, r.M - 1)]
        err = sim.u - vt
        gas, brake = np.clip(1 - err / 1.0, 0, 1), np.clip((err - 0.5) / 3.0, 0, 1)
        air = sim.air
        return (np.where(air, 0.0, steer), np.where(air, 0.0, gas),
                np.where(air, self.airbrake_wp[rows, self.idx].astype(float), brake))
