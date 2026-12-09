"""Learned driving policy, version 2: richer observations, configurable MLP, analog OR digital (keyboard) actions.

Why a v2 (v1 in nn_policy.py is kept unchanged and still loads):
  * TMNF through TMInterface + Linesight's Python_Link.as plugin can ONLY press keys (left/right/accelerate/brake: see
    integration/tmnf_linesight.py). A policy trained with analog steering would be deployed on a different action space.
    `action_mode="digital"` trains on exactly the 3x3 key space (steer -1/0/+1, gas/coast/brake). ES does not need gradients,
    so the hard quantisation is no problem for training.
  * v1 masked the acceleration feature because training and deployment computed it differently. v2 computes it inside the
    shared feature code (EMA of du/dt at decision times), so both paths are identical by construction.
  * v1 looked at most 140 m ahead (1.4 s at 100 m/s). v2 looks 260 m ahead and also sees the route heading relative to the car
    nose at 15/40/80 m (the quantity pure pursuit uses), plus its own previous action (helps under latency / key quantisation).

Still NOT learned (honest): observation features are fixed code relative to a reference route (centre line in the simulator,
a recorded reference lap in the real game). No vision, no lidar."""
from __future__ import annotations
from dataclasses import dataclass, asdict, field
import numpy as np
from ..interfaces import Controls
from ..perception import VehicleState, wrap
from ..sim.world import World, MU
from ..track.route import Route, JUMP

LOOK2 = (5.0, 10.0, 18.0, 27.0, 38.0, 52.0, 70.0, 92.0, 120.0, 155.0, 200.0, 260.0)
HEAD_AHEAD = (15.0, 40.0, 80.0)
FEATURE_NAMES_V2 = (["u", "w", "r", "off", "herr", "air", "ax"] + [f"curv{int(L)}" for L in LOOK2] + [f"head{int(L)}" for L in HEAD_AHEAD]
                    + ["halfw_now", "halfw30", "mu30", "mu80", "jump_ahead", "to_finish", "prev_steer", "prev_pedal"])
OBS_DIM_V2 = len(FEATURE_NAMES_V2)
FORMAT_V2 = "velocity-nn-v2"
RAY_ANGLES = tuple(np.radians([-90, -60, -35, -15, 0, 15, 35, 60, 90]))
FEATURE_NAMES_V3 = FEATURE_NAMES_V2 + ([f"ray{int(round(np.degrees(a)))}" for a in RAY_ANGLES]
                                      + ["geo_dir", "geo8", "geo16", "geo32", "geo48", "geo_left", "shortcut_gain", "off_route"])
OBS_DIM_V3 = len(FEATURE_NAMES_V3)


_MIRROR_NEG = {"w", "r", "off", "herr", "prev_steer", "geo_dir", "geo8", "geo16", "geo32", "geo48"}


def mirror_index(names):
    """Permutation + sign that maps an observation to the one of the left-right mirrored situation."""
    names = list(names)
    perm = np.arange(len(names))
    rays = [i for i, n in enumerate(names) if n.startswith("ray")]
    if rays:
        perm[rays] = rays[::-1]                           # ray at -a <-> ray at +a
    sign = np.array([-1.0 if (n in _MIRROR_NEG or n.startswith("curv") or n.startswith("head")) else 1.0 for n in names])
    return perm, sign


@dataclass(frozen=True)
class PolicySpec:
    hidden: tuple = (64, 64)
    action_mode: str = "analog"          # "analog" | "digital" (TMNF keys)
    decision_dt: float = 0.02            # seconds between decisions (training: sim dt * hold; real TMNF: on_step period)
    ax_alpha: float = 0.5                # EMA factor of the acceleration feature (same value as perception.StateEstimator)
    features: str = "v2"
    symmetric: bool = False              # exact left-right mirror equivariance: pi(mirror(o)) = mirror(pi(o)) (2x forward cost)

    @property
    def sizes(self):
        return (OBS_DIM_V3 if self.features == "v3" else OBS_DIM_V2, *self.hidden, 2)

    @property
    def n_params(self):
        s = self.sizes
        return sum((i + 1) * o for i, o in zip(s[:-1], s[1:]))

    def to_dict(self):
        d = asdict(self); d["hidden"] = list(self.hidden); return d

    @classmethod
    def from_dict(cls, d):
        d = dict(d); d["hidden"] = tuple(d.get("hidden", (64, 64)))
        return cls(**{k: v for k, v in d.items() if k in cls.__dataclass_fields__})


def init_params2(rng, spec: PolicySpec, n=1, out_scale=0.1, throttle_bias=0.5):
    """Xavier-style init; small last layer; positive throttle bias so random cars move at all (learned away or over)."""
    sizes, outs = spec.sizes, []
    for _ in range(n):
        parts = []
        for k, (i, o) in enumerate(zip(sizes[:-1], sizes[1:])):
            last = k == len(sizes) - 2
            W = rng.standard_normal((i, o)) * np.sqrt(1.0 / i) * (out_scale if last else 1.0)
            b = np.zeros(o)
            if last:
                b[1] = throttle_bias
            parts += [W.ravel(), b]
        outs.append(np.concatenate(parts))
    return np.array(outs)


def forward2(theta, obs, spec: PolicySpec):
    """theta (N, P), obs (N, S, D) -> (N, S, 2) in [-1, 1]. One weight vector per candidate, S cars per candidate.
    spec.symmetric: output = average of the net on the observation and (mirrored back) on its mirror image, so a left
    corner and the mirrored right corner are driven identically by construction (all experience is shared between sides)."""
    if spec.symmetric:
        perm, sign = mirror_index(FEATURE_NAMES_V3 if spec.features == "v3" else FEATURE_NAMES_V2)
        both = np.concatenate([obs, obs[..., perm] * sign], 1)              # (N, 2S, D)
        out = _forward_raw(theta, both, spec)
        S = obs.shape[1]
        return 0.5 * (out[:, :S] + out[:, S:] * np.array([-1.0, 1.0]))
    return _forward_raw(theta, obs, spec)


def _forward_raw(theta, obs, spec: PolicySpec):
    sizes = spec.sizes
    theta = np.atleast_2d(theta)
    h, off, N = obs.astype(float), 0, theta.shape[0]
    for k, (i, o) in enumerate(zip(sizes[:-1], sizes[1:])):
        W = theta[:, off: off + i * o].reshape(N, i, o); off += i * o
        b = theta[:, off: off + o]; off += o
        h = np.matmul(h, W) + b[:, None, :]          # batched matmul: ~4x faster than the equivalent einsum
        if k < len(sizes) - 2:
            h = np.tanh(h)
    return np.tanh(h)


def quantise(a, mode):
    """Network output -> applied command, still as (steer, pedal) in [-1, 1]. Digital = the 3x3 key space."""
    if mode == "analog":
        return a
    q = np.where(a > 1 / 3, 1.0, np.where(a < -1 / 3, -1.0, 0.0))
    return q


def to_controls2(cmd):
    """(.., 2) applied command -> steer, gas, brake (never gas and brake together)."""
    return cmd[..., 0], np.clip(cmd[..., 1], 0, 1), np.clip(-cmd[..., 1], 0, 1)


def to_keys(cmd, steer_sign=1.0):
    """Applied DIGITAL command -> TMNF keys. Simulator convention: steer > 0 turns left (yaw rate > 0).
    steer_sign lets the real-game frame probe flip this if the game frame turns out mirrored."""
    s = float(cmd[0]) * steer_sign
    return {"left": s > 0.5, "right": s < -0.5, "accelerate": float(cmd[1]) > 0.5, "brake": float(cmd[1]) < -0.5}


@dataclass
class FeatureDR:
    """Training-only perturbations of what the policy SEES (all zero/one at deployment). Per-car arrays or scalars."""
    obs_noise: float = 0.0               # std of Gaussian noise on the kinematic features
    hw_scale: np.ndarray | float = 1.0   # perceived half-width / true half-width (reference width is a user estimate on real maps)
    bias_amp: np.ndarray | float = 0.0   # reference line is not the centre line: lateral shift b(s) = amp*sin(2*pi*s/lam + phase)
    bias_lam: np.ndarray | float = 300.0
    bias_phase: np.ndarray | float = 0.0
    rng: np.random.Generator | None = None


class RouteFeaturesV2:
    """Per-waypoint precomputation + batched feature computation shared by training AND deployment."""

    def __init__(self, route: Route, mu: np.ndarray | None = None):
        self.route = R = route
        self.curv = np.concatenate([[0], wrap(np.diff(R.heading)) / R.ds, [0]])[: R.M]
        self.mu = np.ones(R.M) if mu is None else np.where(np.asarray(mu, float) <= 0, 1.0, np.asarray(mu, float))
        self.jump_cum = np.concatenate([[0], np.cumsum(R.flags == JUMP)])
        self.look = np.array([int(L / R.ds) for L in LOOK2])
        self.head = np.array([int(L / R.ds) for L in HEAD_AHEAD])
        self.j30, self.j80, self.jn = int(30 / R.ds), int(80 / R.ds), int(120 / R.ds)

    @classmethod
    def from_world(cls, world: World, route: Route):
        return cls(route, MU[world.surface_at(route.pts[:, 0], route.pts[:, 1])])

    def locate(self, x, y, idx):
        """Nearest waypoint; windowed (cheap, monotone-ish) when idx is known, global otherwise."""
        R = self.route
        if idx is None:
            d2 = (R.pts[None, :, 0] - x[:, None]) ** 2 + (R.pts[None, :, 1] - y[:, None]) ** 2
            return np.argmin(d2, axis=1)
        win = np.clip(idx[:, None] + np.arange(-5, 40)[None], 0, R.M - 1)
        pw = R.pts[win]
        d2 = (pw[..., 0] - x[:, None]) ** 2 + (pw[..., 1] - y[:, None]) ** 2
        return win[np.arange(len(x)), np.argmin(d2, axis=1)]

    @staticmethod
    def new_state(B):
        return {"idx": None, "u_prev": None, "ax": np.zeros(B), "prev": np.zeros((B, 2))}

    def features(self, x, y, psi, u, w, r, air, st: dict, spec: PolicySpec, dr: FeatureDR | None = None):
        """Batched, B cars. Updates `st` (idx, acceleration EMA). Returns obs (B, OBS_DIM_V2)."""
        R, B = self.route, len(x)
        idx = st["idx"] if st.pop("fresh", False) else self.locate(x, y, st["idx"])   # caller may have located this exact position
        st["idx"] = idx
        if st["u_prev"] is not None:
            st["ax"] = spec.ax_alpha * (u - st["u_prev"]) / spec.decision_dt + (1 - spec.ax_alpha) * st["ax"]
        st["u_prev"] = np.array(u, float)
        off = (x - R.pts[idx, 0]) * R.nrm[idx, 0] + (y - R.pts[idx, 1]) * R.nrm[idx, 1]
        herr = wrap(R.heading[idx] - psi)
        head = [wrap(R.heading[np.minimum(idx + k, R.M - 1)] - psi) for k in self.head]
        hw_now, hw30 = R.halfw[idx], R.halfw[np.minimum(idx + self.j30, R.M - 1)]
        uu, ww, rr = np.array(u, float), np.array(w, float), np.array(r, float)
        ax = st["ax"]
        if dr is not None:
            s_here = R.s[idx]
            b = dr.bias_amp * np.sin(2 * np.pi * s_here / dr.bias_lam + dr.bias_phase)
            db = dr.bias_amp * 2 * np.pi / dr.bias_lam * np.cos(2 * np.pi * s_here / dr.bias_lam + dr.bias_phase)
            off, herr = off - b, herr + np.arctan(db)
            head = [h + np.arctan(db) for h in head]
            hw_now, hw30 = hw_now * dr.hw_scale, hw30 * dr.hw_scale
            if dr.obs_noise > 0 and dr.rng is not None:
                n = dr.rng.standard_normal((6, B)) * dr.obs_noise
                uu, ww, rr = uu + 3.0 * n[0], ww + 0.5 * n[1], rr + 0.05 * n[2]
                off, herr, ax = off + 0.5 * n[3], herr + 0.02 * n[4], ax + 2.0 * n[5]
        hi = np.minimum(idx + self.jn, R.M)
        jump_ahead = (self.jump_cum[hi] - self.jump_cum[idx] > 0).astype(float)
        to_finish = np.minimum((R.length - R.s[idx]) / 200.0, 1.0)
        obs = np.stack([uu / 100, ww / 20, rr, off / np.maximum(hw_now, 1), herr, np.asarray(air, float), np.clip(ax / 20, -3, 3),
                        *[self.curv[np.minimum(idx + k, R.M - 1)] * 50.0 for k in self.look], *head,
                        hw_now / 12, hw30 / 12, self.mu[np.minimum(idx + self.j30, R.M - 1)], self.mu[np.minimum(idx + self.j80, R.M - 1)],
                        jump_ahead, to_finish, st["prev"][:, 0], st["prev"][:, 1]], 1)
        return obs


class NNControllerV2:
    """Single-car deployment through ANY GameInterface (via nn_policy.rollout_on_game). `hold` = game ticks per decision,
    so hold * game_tick must equal spec.decision_dt (e.g. 0.02 s: hold=2 on a 100 Hz game, hold=1 in the 50 Hz simulator)."""

    def __init__(self, route: Route, theta, spec: PolicySpec, mu=None, hold=1, recover=False):
        self.feat, self.theta, self.spec, self.hold = RouteFeaturesV2(route, mu), np.asarray(theta, float)[None], spec, hold
        self.recover = recover
        self.reset()

    def reset(self):
        self.st, self._k, self._last, self.last_cmd = RouteFeaturesV2.new_state(1), 0, Controls(), np.zeros(2)
        self.rec = None
        if self.recover:
            from .recovery import Recovery
            self.rec = Recovery(1, self.spec.decision_dt)

    def decide(self, st: VehicleState):
        a1 = lambda v: np.array([v], float)
        obs = self.feat.features(a1(st.x), a1(st.y), a1(st.psi), a1(st.u), a1(st.w), a1(st.r), a1(float(st.air)), self.st, self.spec)
        cmd = quantise(forward2(self.theta, obs[None], self.spec)[0], self.spec.action_mode)     # (1, 2)
        if self.rec is not None:
            herr = self.feat.route.heading[self.st["idx"]] - st.psi
            cmd, _ = self.rec.apply(cmd, np.array([st.u], float), np.asarray(herr, float))
        self.st["prev"] = cmd.copy()
        self.last_cmd = cmd[0]
        return cmd[0]

    def act(self, st: VehicleState) -> Controls:
        if self._k % self.hold == 0:
            s, g, b = to_controls2(self.decide(st))
            self._last = Controls(float(s), float(g), float(b))
        self._k += 1
        return self._last


# ---------------------------------------------------------------- persistence (v1 files still load)
def save_policy2(path, theta, spec: PolicySpec, meta=None):
    from ..research.store import write_checked_json
    theta = np.asarray(theta, float)
    if theta.size != spec.n_params:
        raise ValueError(f"theta has {theta.size} values, spec needs {spec.n_params}")
    write_checked_json(path, {"format": FORMAT_V2, "spec": spec.to_dict(), "theta": [float(x) for x in theta], "meta": meta or {}})


def load_any_policy(path):
    """Returns dict(kind='v1'|'v2', theta, spec (v2 only), meta). Checksums are verified for both formats."""
    from ..research.store import read_checked_json
    d = read_checked_json(path)
    if d.get("format") == FORMAT_V2:
        spec = PolicySpec.from_dict(d["spec"])
        th = np.array(d["theta"], float)
        if th.size != spec.n_params:
            raise ValueError("stored theta does not match its spec")
        return {"kind": "v2", "theta": th, "spec": spec, "meta": d.get("meta", {})}
    from .nn_policy import SIZES
    if tuple(d["sizes"]) != tuple(SIZES):
        raise ValueError(f"v1 policy with sizes {d['sizes']} does not match code {SIZES}")
    return {"kind": "v1", "theta": np.array(d["theta"], float), "spec": None, "meta": d.get("meta", {})}


def make_controller(policy: dict, route: Route, mu=None, hold=1):
    """Deployment controller for either policy format."""
    if policy["kind"] == "v2" and policy["spec"].features == "v3":
        raise NotImplementedError("v3 (map-aware) policies need the map's geometry (walls, open areas, checkpoints); real TMNF maps "
                                  "cannot be imported yet (GBX import not done). Use a v2 policy for real-game runs.")
    if policy["kind"] == "v2":
        rc = bool(policy.get("meta", {}).get("config", {}).get("recover", False))
        return NNControllerV2(route, policy["theta"], policy["spec"], mu=mu, hold=hold, recover=rc)
    from .nn_policy import NNController
    return NNController(route, policy["theta"], mu=mu, hold=hold)


# ---------------------------------------------------------------- v3: sees the MAP, not only the route (shortcut-capable)
class RouteFeaturesV3(RouteFeaturesV2):
    """v2 features + what is needed to leave the route on purpose:
      * 9 wall/void rays (-90..+90 deg, up to 120 m): drivable space around the car, including off-route grass/gaps;
      * direction of the geodesic field (shortest drivable way to the finish through the remaining checkpoints) at the car
        and at 8/16/32/48 m along it, relative to the car's nose;
      * remaining geodesic distance, how much shorter it is than the remaining route ("shortcut_gain"), off-route flag.
    Needs map geometry (GeoField from a World). In the simulator that exists; for real TMNF maps it needs geometry import
    (not done), so v3 policies are SIMULATOR-ONLY for now. Caller must set st["stage"] = index of the next checkpoint."""

    def __init__(self, route: Route, geo, mu: np.ndarray | None = None):
        super().__init__(route, mu)
        self.geo = geo

    @classmethod
    def from_world(cls, world: World, route: Route, geo=None):
        from .geofield import GeoField
        return cls(route, geo or GeoField(world), MU[world.surface_at(route.pts[:, 0], route.pts[:, 1])])

    def locate(self, x, y, idx):
        """Windowed like v2, but cars far from the window (after a cut) are re-located globally."""
        new = super().locate(x, y, idx)
        if idx is None:
            return new
        R = self.route
        far = np.hypot(x - R.pts[new, 0], y - R.pts[new, 1]) > 2.5 * R.halfw[new] + 5.0
        if far.any():
            new = new.copy()
            new[far] = super().locate(x[far], y[far], None)
        return new

    @staticmethod
    def new_state(B):
        st = RouteFeaturesV2.new_state(B)
        st["stage"] = np.zeros(B, int)
        return st

    def features(self, x, y, psi, u, w, r, air, st: dict, spec: PolicySpec, dr: FeatureDR | None = None):
        base = super().features(x, y, psi, u, w, r, air, st, spec, dr)
        g, R, idx = self.geo, self.route, st["idx"]
        stage = st.get("stage", np.zeros(len(x), int))
        x, y, psi = np.asarray(x, float), np.asarray(y, float), np.asarray(psi, float)
        rays = g.rays(x, y, psi, RAY_ANGLES) / 120.0
        dx, dy = g.direction(stage, x, y)
        gdir = wrap(np.arctan2(dy, dx) - psi)
        prev = [wrap(np.arctan2(py - y, px - x) - psi) for px, py in g.preview(stage, x, y)]
        left = g.at(stage, x, y)
        route_left = R.length - R.s[idx]
        gain = np.clip((route_left - left) / 200.0, -1.0, 3.0)
        off_route = (np.abs(base[:, 3]) > 1.05).astype(float)
        if dr is not None and dr.obs_noise > 0 and dr.rng is not None:
            rays = np.clip(rays * (1 + 0.05 * dr.rng.standard_normal(rays.shape) * dr.obs_noise), 0, 1)
        extra = np.column_stack([rays, gdir, *prev, np.minimum(left / 1000.0, 2.0), gain, off_route])
        return np.concatenate([base, extra], 1)
