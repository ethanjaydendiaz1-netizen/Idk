"""Physics Intelligence: controlled experiments, parameter fitting, uncertainty, and an online monitor
that tells the rest of the engine when the model cannot be trusted."""
from __future__ import annotations
from dataclasses import dataclass, replace
import numpy as np
from ..interfaces import GameInterface, Controls, Telemetry
from ..perception import StateEstimator, wrap
from ..sim.vehicle import BatchSim, VehicleParams
from ..sim.tracks import proving_ground
from ..learning.cmaes import minimize

_OPEN = None


def open_world():
    global _OPEN
    if _OPEN is None:
        _OPEN = proving_ground()
    return _OPEN


# ---------------------------------------------------------------- experiments (phase 1.4)
def _log(est, tel, c, rows):
    st = est.update(tel)
    rows.append([tel.t, st.x, st.y, st.psi, st.u, st.w, st.r, float(st.air), c.steer, c.gas, c.brake])


def _drive(game: GameInterface, controller, seconds, dt, rows, est):
    tel = game.reset()
    est.reset()
    n = int(seconds / dt)
    c = Controls()
    for _ in range(n):
        st = est.update(tel)
        c = controller(st, tel.t)
        tel = game.step(c)
        _log(est, tel, c, rows)
        if tel.finished or tel.failed:
            break


def run_protocols(game: GameInterface, dt: float = 0.01, speeds=(25.0, 45.0, 65.0), steers=(0.12, 0.35, 1.0)) -> list[dict]:
    """Standard physics experiments, expressed against the GameInterface so they run on any backend.
    Returns logs (dict of equal-length arrays): accel, coast-down, brake-from-speed, constant-steer circles."""
    logs = []
    def hold(v):
        return lambda st: (1.0 if st.u < v - 0.3 else 0.0, 1.0 if st.u > v + 1.5 else 0.0)

    def mk(name, ctrl, seconds):
        rows: list = []
        _drive(game, ctrl, seconds, dt, rows, StateEstimator(alpha=1.0))
        a = np.array(rows)
        if len(a) > 5:
            logs.append({"name": name, **{k: a[:, i] for i, k in enumerate(("t", "x", "y", "psi", "u", "w", "r", "air", "steer", "gas", "brake"))}})

    mk("accel", lambda st, t: Controls(0.0, 1.0, 0.0), 14.0)
    for v in speeds:
        def coast(st, t, v=v):
            g, b = hold(v)(st)
            return Controls(0.0, g, b) if t < 8.0 else Controls(0.0, 0.0, 0.0)
        mk(f"coast@{v:.0f}", coast, 12.0)
        def brake(st, t, v=v):
            g, b = hold(v)(st)
            return Controls(0.0, g, b) if t < 7.0 else Controls(0.0, 0.0, 1.0)
        mk(f"brake@{v:.0f}", brake, 12.0)
        for s in steers:
            def circ(st, t, v=v, s=s):
                g, b = hold(v)(st)
                return Controls(0.0, g, b) if t < 7.0 else Controls(s, g, b)
            mk(f"circle@{v:.0f}/{s:.2f}", circ, 11.0)
    return logs


# ---------------------------------------------------------------- fitting
def make_windows(logs, H=30, stride=15):
    init, ctrl, tgt = [], [], []
    for lg in logs:
        n = len(lg["t"])
        for i in range(0, n - H - 1, stride):
            init.append([lg["x"][i], lg["y"][i], lg["psi"][i], lg["u"][i], lg["w"][i], lg["r"][i], lg["air"][i]])
            ctrl.append(np.stack([lg["steer"][i + 1: i + 1 + H], lg["gas"][i + 1: i + 1 + H], lg["brake"][i + 1: i + 1 + H]], 1))
            tgt.append(np.stack([lg["u"][i + 1: i + 1 + H], lg["w"][i + 1: i + 1 + H], lg["r"][i + 1: i + 1 + H]], 1))
    return np.array(init), np.array(ctrl), np.array(tgt)


SCALE = np.array([1.0, 0.5, 0.05])   # u (m/s), w (m/s), r (rad/s) error scales


def predict_windows(params: VehicleParams, init, ctrl, dt, world=None):
    B, H = len(init), ctrl.shape[1]
    sim = BatchSim(world or open_world(), params, B, dt, 1e9)
    sim.reset(x=init[:, 0], y=init[:, 1], psi=init[:, 2], u=init[:, 3], w=init[:, 4], r=init[:, 5])
    sim.air = init[:, 6] > 0.5
    out = np.zeros((B, H, 3))
    for k in range(H):
        sim.step(ctrl[:, k, 0], ctrl[:, k, 1], ctrl[:, k, 2])
        out[:, k] = np.stack([sim.u, sim.w, sim.r], 1)
    return out


def window_loss(params, init, ctrl, tgt, dt):
    pred = predict_windows(params, init, ctrl, dt)
    return float(np.mean(((pred - tgt) / SCALE) ** 2))


@dataclass
class Calibration:
    params: VehicleParams
    loss_before: float
    loss_after: float
    sensitivity: dict      # name -> relative loss increase for +-10% change (identifiability)
    poorly_identified: list


def fit(logs, base: VehicleParams | None = None, dt=0.01, generations=45, popsize=14, seed=0, names=None, H=30) -> Calibration:
    base = base or VehicleParams()
    names = names or VehicleParams.CALIBRATABLE
    init, ctrl, tgt = make_windows(logs, H=H)
    p0 = base.vector(names)
    loss_before = window_loss(base, init, ctrl, tgt, dt)
    B = len(init)

    def fn(X):                              # X in log-multiplier space, vectorised over candidates x windows
        lam = len(X)
        vals = p0[None] * np.exp(X)         # (lam, n)
        big = replace(base, **{n: np.repeat(vals[:, i], B) for i, n in enumerate(names)})
        pred = predict_windows(big, np.tile(init, (lam, 1)), np.tile(ctrl, (lam, 1, 1)), dt)
        err = (((pred - np.tile(tgt, (lam, 1, 1))) / SCALE) ** 2).reshape(lam, B, -1).mean((1, 2))
        return err
    x, f, _ = minimize(fn, np.zeros(len(names)), 0.15, popsize, generations, seed, clip=(-1.2, 1.2))
    best = base.with_vector(p0 * np.exp(x), names)
    sens = {}
    for i, n in enumerate(names):
        up, dn = np.zeros(len(names)), np.zeros(len(names))
        up[i], dn[i] = 0.1, -0.1
        l = fn(np.stack([up, dn]) + x)
        sens[n] = float((l.mean() - f) / max(f, 1e-9))
    poor = [n for n, v in sens.items() if v < 0.05]
    return Calibration(best, loss_before, window_loss(best, init, ctrl, tgt, dt), sens, poor)


# ---------------------------------------------------------------- online monitor
class ModelMonitor:
    """Compares k-step-ahead predictions with what actually happened and reports a trust score.
    Wall contact and surface changes are 'unmodelled regimes' for the open-field model and are logged separately."""

    def __init__(self, params: VehicleParams, horizon=20, every=10, dt=0.01, tol=(1.5, 1.0, 0.15)):
        self.p, self.H, self.every, self.dt, self.tol = params, horizon, every, dt, np.array(tol)
        self.buf: list = []
        self.err = {"ground": [], "air": []}
        self.skipped_contact = 0
        self._n = 0

    def update(self, st, c: Controls, contact: bool = False):
        self.buf.append((np.array([st.x, st.y, st.psi, st.u, st.w, st.r, float(st.air)]), np.array([c.steer, c.gas, c.brake]), contact))
        self._n += 1
        if len(self.buf) > self.H + 1:
            self.buf.pop(0)
        if len(self.buf) == self.H + 1 and self._n % self.every == 0:
            if any(b[2] for b in self.buf):
                self.skipped_contact += 1
                return
            init = self.buf[0][0][None]
            ctrl = np.stack([b[1] for b in self.buf[1:]])[None]
            pred = predict_windows(self.p, init, ctrl, self.dt)[0, -1]
            act = self.buf[-1][0][3:6]
            regime = "air" if self.buf[0][0][6] > 0.5 or self.buf[-1][0][6] > 0.5 else "ground"
            self.err[regime].append(np.abs(pred - act))

    def trust(self, regime="ground") -> float:
        e = self.err[regime][-20:]
        if not e:
            return 0.5   # unknown, not trusted blindly
        return float(np.exp(-np.mean(np.mean(np.array(e) / self.tol, axis=1))))

    def report(self) -> dict:
        return {r: {"n": len(v), "mean_abs_err(u,w,r)": np.mean(v, 0).round(3).tolist() if v else None, "trust": round(self.trust(r), 3)}
                for r, v in self.err.items()} | {"windows_skipped_for_contact": self.skipped_contact}
