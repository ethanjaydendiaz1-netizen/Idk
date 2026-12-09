"""A LEARNED driving policy: a small MLP, observation -> (steer, throttle/brake). There is no line, no speed profile and no pure-pursuit
in it: everything it does is in its weights, which are found by training (see nn_train.py).

What is NOT learned (honest list): the observation features (route-relative geometry: lateral offset, heading error, curvature
lookahead, speed, air flag, ...) are computed by fixed code, as in other Trackmania RL systems that use telemetry/checkpoints.
`RouteFeatures` is shared by training (batched) and deployment (single car) so the two cannot drift apart."""
from __future__ import annotations
import numpy as np
from ..interfaces import Controls
from ..perception import LOOKAHEADS, OBS_DIM, VehicleState, wrap
from ..sim.world import World, MU
from ..track.route import Route, JUMP

SIZES = (OBS_DIM, 32, 32, 2)


def n_params(sizes=SIZES):
    return sum((i + 1) * o for i, o in zip(sizes[:-1], sizes[1:]))


def init_params(rng, n=1, sizes=SIZES, out_scale=0.1, throttle_bias=0.5):
    """Xavier init; last layer small. The throttle output starts with a positive bias (a prior so cars move at all; it is learned away/over)."""
    outs = []
    for _ in range(n):
        parts = []
        for k, (i, o) in enumerate(zip(sizes[:-1], sizes[1:])):
            W = rng.standard_normal((i, o)) * np.sqrt(1.0 / i) * (out_scale if k == len(sizes) - 2 else 1.0)
            b = np.zeros(o)
            if k == len(sizes) - 2:
                b[1] = throttle_bias
            parts += [W.ravel(), b]
        outs.append(np.concatenate(parts))
    return np.array(outs)


def forward(params, obs, sizes=SIZES):
    """params (B, P) one weight vector per car, obs (B, 16) -> actions (B, 2) in [-1, 1]."""
    h, off, B = obs.astype(float), 0, obs.shape[0]
    for k, (i, o) in enumerate(zip(sizes[:-1], sizes[1:])):
        W = params[:, off: off + i * o].reshape(B, i, o); off += i * o
        b = params[:, off: off + o]; off += o
        h = np.einsum("bi,bio->bo", h, W) + b
        if k < len(sizes) - 2:
            h = np.tanh(h)
    return np.tanh(h)


def to_controls(a):
    """a[..., 0] steer, a[..., 1] pedal: >0 throttle, <0 brake."""
    return a[..., 0], np.clip(a[..., 1], 0, 1), np.clip(-a[..., 1], 0, 1)


class RouteFeatures:
    """Precomputed per-waypoint features. `mu` (grip per waypoint) comes from the world in the simulator and defaults to 1.0 when the
    world is unknown (a route recorded from a real game)."""

    def __init__(self, route: Route, mu: np.ndarray | None = None):
        self.route = route
        self.curv = np.concatenate([[0], wrap(np.diff(route.heading)) / route.ds, [0]])[: route.M]
        self.mu = np.ones(route.M) if mu is None else np.where(np.asarray(mu) <= 0, 1.0, mu)
        self.jump_cum = np.concatenate([[0], np.cumsum(route.flags == JUMP)])
        self.look_shift = [int(L / route.ds) for L in LOOKAHEADS]
        self.j_shift, self.jump_n = int(30 / route.ds), int(120 / route.ds)

    @classmethod
    def from_world(cls, world: World, route: Route):
        return cls(route, MU[world.surface_at(route.pts[:, 0], route.pts[:, 1])])

    def features(self, x, y, psi, u, w, r, air, idx_hint):
        """Batched. All args (B,) arrays; idx_hint (B,) ints or None (None = whole-route nearest search). Returns obs (B, 16), idx (B,)."""
        R = self.route
        B = len(x)
        if idx_hint is None:
            d2 = (R.pts[None, :, 0] - x[:, None]) ** 2 + (R.pts[None, :, 1] - y[:, None]) ** 2
            idx = np.argmin(d2, axis=1)
        else:
            win = np.clip(idx_hint[:, None] + np.arange(-5, 40)[None], 0, R.M - 1)
            pw = R.pts[win]
            d2 = (pw[..., 0] - x[:, None]) ** 2 + (pw[..., 1] - y[:, None]) ** 2
            idx = win[np.arange(B), np.argmin(d2, axis=1)]
        off = (x - R.pts[idx, 0]) * R.nrm[idx, 0] + (y - R.pts[idx, 1]) * R.nrm[idx, 1]
        herr = wrap(R.heading[idx] - psi)
        look = [self.curv[np.minimum(idx + s, R.M - 1)] * 50.0 for s in self.look_shift]
        j = np.minimum(idx + self.j_shift, R.M - 1)
        hi = np.minimum(idx + self.jump_n, R.M)
        jump_ahead = (self.jump_cum[hi] - self.jump_cum[idx] > 0).astype(float)
        obs = np.stack([u / 100, w / 20, r, off / np.maximum(R.halfw[idx], 1), herr, air.astype(float), np.zeros(B),   # acceleration feature masked to 0 (see docs)
                        *look, R.halfw[j] / 12, self.mu[j], jump_ahead, 1.0 - idx / (R.M - 1)], 1)
        return obs, idx


class NNController:
    """Single-car deployment wrapper: VehicleState -> Controls. Works through any GameInterface via `rollout_on_game`.
    `hold` repeats each decision for that many ticks (training used dt=0.02: use hold=2 on a 100 Hz game)."""

    def __init__(self, route: Route, theta, mu=None, hold=1, sizes=SIZES):
        self.feat, self.theta, self.hold, self.sizes = RouteFeatures(route, mu), np.asarray(theta, float)[None], hold, sizes
        self.reset()

    def reset(self):
        self.idx, self._k, self._last = None, 0, Controls()

    def act(self, st: VehicleState) -> Controls:
        if self._k % self.hold == 0:
            hint = None if self.idx is None else np.array([self.idx])
            obs, idx = self.feat.features(np.array([st.x]), np.array([st.y]), np.array([st.psi]), np.array([st.u]), np.array([st.w]), np.array([st.r]),
                                          np.array([st.air]), hint)
            self.idx = int(idx[0])
            s, g, b = to_controls(forward(self.theta, obs, self.sizes))
            self._last = Controls(float(s[0]), float(g[0]), float(b[0]))
        self._k += 1
        return self._last


def rollout_on_game(game, controller, max_seconds=120.0, tick=None):
    """Drive ANY GameInterface (simulator, or a real backend) with a controller and report what actually happened."""
    from ..perception import StateEstimator
    est = StateEstimator()
    tel = game.reset()
    est.reset(); controller.reset()
    n = 0
    while not (tel.finished or tel.failed) and tel.t < max_seconds:
        tel = game.step(controller.act(est.update(tel)))
        n += 1
    tf = tel.extra.get("t_finish") if tel.finished else None
    return {"finished": bool(tel.finished), "time": float(tf) if tf is not None and np.isfinite(tf) else (tel.t if tel.finished else float("inf")),
            "failed": bool(tel.failed), "steps": n, "gates": tel.gates_passed}
