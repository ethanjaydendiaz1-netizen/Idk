"""Predictive engine: learn what the simulator gets wrong from a REPLAY BUFFER of transitions recorded in the target
environment (the real game), and train policies in the CORRECTED simulator instead of the target.

Why: Yosh's AI and TMRL learn by driving the game itself, so every training lap costs real time. Here the expensive part
(millions of laps of policy search) stays in the simulator; the game only supplies a few laps of transitions to fit a
correction model. This is model-based reinforcement learning (Dyna-style): collect -> fit model -> improve policy in the model
-> collect again.

Pieces:
  * ReplayBuffer           - transitions (pre-state, applied controls, post-state) with save/load.
  * ResidualModel          - ridge regression on a quadratic + grip-saturation basis: d(u, w, r)/dt the nominal simulator misses.
  * CorrectedSim           - BatchSim + the learned residual on the ground.
  * GapSim                 - a TEST STAND-IN for the real game: hidden parameter shifts + effects no VehicleParams value can
                             express (high-speed understeer, an engine torque dip, extra slip loss). It is used to measure
                             learning efficiency honestly in the simulator. It says nothing about the real game's real gap.
  * make_sim(...)          - picklable factory used by nn_train2.rollout_batch (sim_mod={"kind": "gap"|"residual", ...}).
"""
from __future__ import annotations
from dataclasses import dataclass, replace, asdict
import json
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams

COLS = ("x", "y", "psi", "u", "w", "r", "air", "steer", "gas", "brake", "hits")


# ------------------------------------------------------------------------------------------------ hidden reality (testbed)
@dataclass(frozen=True)
class Gap:
    a0: float = 0.93               # parameter shifts (representable by calibration)
    lat_g: float = 1.06
    kdrag: float = 1.12
    understeer_k: float = 1.6      # yaw-rate decay per second at (u/60)^2: high-speed understeer
    dip_a: float = 2.2             # m/s^2 engine torque hole centred on dip_u
    dip_u: float = 48.0
    dip_w: float = 7.0
    slip_loss: float = 0.10        # extra speed loss per second per (|w| m/s): sliding costs more than modelled

    def to_dict(self):
        return asdict(self)


class GapSim(BatchSim):
    """Stand-in 'real game' for experiments. Never used to make claims about Trackmania."""

    def __init__(self, world, params: VehicleParams, n, dt=0.02, t_max=120.0, gap: Gap = Gap()):
        self.gap = gap
        super().__init__(world, replace(params, a0=params.a0 * gap.a0, lat_g=params.lat_g * gap.lat_g, kdrag=params.kdrag * gap.kdrag), n, dt, t_max)

    def step(self, steer, gas, brake):
        g, dt = self.gap, self.dt
        ground = (~self.air) & self.active
        gas_c = np.clip(gas, 0, 1)
        super().step(steer, gas, brake)
        u = self.u
        du = (-g.dip_a * gas_c * np.exp(-((u - g.dip_u) / g.dip_w) ** 2) - g.slip_loss * np.abs(self.w)) * dt
        dr = -g.understeer_k * (u / 60.0) ** 2 * self.r * dt
        self.u = np.where(ground, u + np.where(u > 0, du, 0.0), u)
        self.r = np.where(ground, self.r + dr, self.r)


# ------------------------------------------------------------------------------------------------ replay buffer
class ReplayBuffer:
    """Pre-step rows (COLS) and the matching post-step rows, plus dt. Transitions that hit a wall or are airborne are kept
    but flagged; the residual model is fitted on clean ground transitions only."""

    def __init__(self, dt: float):
        self.dt, self.pre, self.post, self.worlds = dt, [], [], []

    def add(self, pre: np.ndarray, post: np.ndarray, world=None):
        """world: the map these transitions were driven on (surface + walls for the nominal prediction); None = the open
        flat test field (real-game logs, where the engine has no map geometry)."""
        self.pre.append(np.asarray(pre, float)); self.post.append(np.asarray(post, float)); self.worlds.append(world)

    def add_trace(self, tr: np.ndarray, world=None):
        """tr: (B, T, len(COLS)) rows recorded BEFORE each step (rollout_batch record='transitions'); consecutive rows
        form transitions. Rows after a car stopped being active are dropped (they repeat)."""
        a, b = tr[:, :-1].reshape(-1, tr.shape[-1]), tr[:, 1:].reshape(-1, tr.shape[-1])
        moved = np.any(np.abs(b[:, :6] - a[:, :6]) > 1e-9, axis=1)
        self.add(a[moved], b[moved], world)

    def chunks(self):
        return zip(self.pre, self.post, self.worlds)

    def arrays(self):
        if not self.pre:
            return np.zeros((0, len(COLS))), np.zeros((0, len(COLS)))
        return np.concatenate(self.pre), np.concatenate(self.post)

    def __len__(self):
        return sum(len(p) for p in self.pre)

    def save(self, path):
        """Saved buffers lose map identity: reloaded transitions are predicted on the open field."""
        a, b = self.arrays()
        np.savez_compressed(path, pre=a, post=b, dt=self.dt, cols=np.array(COLS))

    @classmethod
    def load(cls, path):
        d = np.load(path)
        rb = cls(float(d["dt"])); rb.add(d["pre"], d["post"], None); return rb


def nominal_step(world, vp: VehicleParams, pre: np.ndarray, dt: float, chunk=20000) -> np.ndarray:
    """What the nominal simulator predicts for each pre-state + control (one step), as rows of (u, w, r)."""
    out = []
    for i in range(0, len(pre), chunk):
        p = pre[i:i + chunk]
        sim = BatchSim(world, vp, len(p), dt, 1e9)
        sim.reset(x=p[:, 0], y=p[:, 1], psi=p[:, 2], u=p[:, 3], w=p[:, 4], r=p[:, 5])
        sim.air[:] = p[:, 6] > 0.5
        sim.step(p[:, 7], p[:, 8], p[:, 9])
        out.append(np.stack([sim.u, sim.w, sim.r], 1))
    return np.concatenate(out) if out else np.zeros((0, 3))


# ------------------------------------------------------------------------------------------------ residual model
def _phi(u, w, r, steer, gas, brake, mu=None):
    """Quadratic basis on normalised inputs plus grip-saturation terms (lateral acceleration relative to surface grip),
    which is where a grip/understeer mismatch shows up. mu = surface grip under the car (1.0 if unknown)."""
    mu = np.ones_like(u) if mu is None else np.broadcast_to(mu, np.shape(u))
    z = [u / 50.0, w / 5.0, r, steer, gas, brake]
    cols = [np.ones_like(u)] + z
    for i in range(len(z)):
        for j in range(i, len(z)):
            cols.append(z[i] * z[j])
    alat = u * r / 28.0
    sat = np.abs(alat) / np.maximum(mu, 0.1)
    cols += [(u / 50.0) ** 3, np.exp(-((u - 45.0) / 10.0) ** 2) * gas, np.abs(w) / 5.0,
             alat, alat * np.abs(alat), sat, sat ** 2, np.maximum(sat - 0.8, 0), np.sign(r) * np.maximum(sat - 0.8, 0), mu, mu * u / 50.0,
             (u / 60.0) ** 2 * r, w * np.abs(w) / 25.0, np.sign(u) * np.abs(w)]
    return np.stack(cols, -1)


@dataclass
class ResidualModel:
    coef: np.ndarray | None = None       # (F, 3): residual accelerations (du, dw, dr per second)
    lam: float = 1e-4                    # ridge strength per sample (1e-2 shrank the fit to near zero: measured R2 0.07 vs 0.87)
    trim: float = 50.0                   # drop targets above this (m/s^2 or rad/s^2): rare contact/clamp events
    n_fit: int = 0
    r2: tuple = ()

    def fit(self, vp: VehicleParams, rb: ReplayBuffer, val_frac=0.2, seed=0):
        from ..physics.calibration import open_world
        P, Ys = [], []
        MUs = []
        from ..sim.world import MU
        for pre, post, world in rb.chunks():
            clean = (pre[:, 6] < 0.5) & (post[:, 6] < 0.5) & (post[:, 10] == pre[:, 10])  # ground, no new wall hit
            pre, post = pre[clean], post[clean]
            if len(pre):
                wd = world if world is not None else open_world()
                pred = nominal_step(wd, vp, pre, rb.dt)
                y = (post[:, 3:6] - pred) / rb.dt
                keep = np.all(np.abs(y) < self.trim, axis=1)
                P.append(pre[keep]); Ys.append(y[keep]); MUs.append(MU[wd.surface_at(pre[keep, 0], pre[keep, 1])])
        pre = np.concatenate(P) if P else np.zeros((0, len(COLS)))
        if len(pre) < 200:
            raise ValueError(f"only {len(pre)} clean ground transitions: drive more laps first")
        Y = np.concatenate(Ys)
        X = _phi(pre[:, 3], pre[:, 4], pre[:, 5], pre[:, 7], pre[:, 8], pre[:, 9], np.concatenate(MUs))
        rng = np.random.default_rng(seed)
        val = rng.random(len(X)) < val_frac
        A = X[~val].T @ X[~val] + self.lam * len(X) * np.eye(X.shape[1])
        self.coef = np.linalg.solve(A, X[~val].T @ Y[~val])
        P = X[val] @ self.coef
        ss = ((Y[val] - Y[val].mean(0)) ** 2).sum(0) + 1e-12
        self.r2 = tuple(float(v) for v in 1 - ((Y[val] - P) ** 2).sum(0) / ss)
        self.n_fit = int((~val).sum())
        return self

    def predict(self, u, w, r, steer, gas, brake, mu=None):
        return _phi(u, w, r, steer, gas, brake, mu) @ self.coef

    def to_dict(self):
        return {"coef": self.coef.tolist(), "lam": self.lam, "n_fit": self.n_fit, "r2": list(self.r2), "trim": self.trim}

    @classmethod
    def from_dict(cls, d):
        return cls(np.asarray(d["coef"], float), d.get("lam", 1e-4), d.get("n_fit", 0), tuple(d.get("r2", ())), d.get("trim", 50.0))

    def save(self, path):
        json.dump(self.to_dict(), open(path, "w", encoding="utf-8"))


class CorrectedSim(BatchSim):
    """Nominal simulator + learned residual on the ground (explicit Euler on the residual accelerations)."""

    def __init__(self, world, params, n, dt=0.02, t_max=120.0, model: ResidualModel | None = None, clip=(6.0, 6.0, 1.5)):
        self.model, self.clip = model, np.asarray(clip, float)
        super().__init__(world, params, n, dt, t_max)

    def step(self, steer, gas, brake):
        u0, w0, r0 = self.u.copy(), self.w.copy(), self.r.copy()
        from ..sim.world import MU
        mu0 = MU[self.world.surface_at(self.x, self.y)] * self.mu_scale
        ground = (~self.air) & self.active
        st, ga, br = np.clip(steer, -1, 1), np.clip(gas, 0, 1), np.clip(brake, 0, 1)
        super().step(steer, gas, brake)
        if self.model is None:
            return
        d = np.clip(self.model.predict(u0, w0, r0, st * np.ones_like(u0), ga * np.ones_like(u0), br * np.ones_like(u0), mu0), -self.clip, self.clip) * self.dt
        g = ground & ~self.air
        self.u = np.where(g, self.u + d[:, 0], self.u)
        self.w = np.where(g, self.w + d[:, 1], self.w)
        self.r = np.where(g, self.r + d[:, 2], self.r)


def make_sim(world, params, n, dt, t_max, sim_mod: dict | None):
    """Factory for rollouts. sim_mod: None | {"kind": "gap", "gap": {...}} | {"kind": "residual", "model": {...}}."""
    if not sim_mod:
        return BatchSim(world, params, n, dt, t_max)
    if sim_mod["kind"] == "gap":
        return GapSim(world, params, n, dt, t_max, Gap(**sim_mod.get("gap", {})))
    if sim_mod["kind"] == "residual":
        return CorrectedSim(world, params, n, dt, t_max, ResidualModel.from_dict(sim_mod["model"]))
    raise ValueError(sim_mod)
