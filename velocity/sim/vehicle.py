"""Vectorised surrogate vehicle dynamics (N cars stepped at once).

Design notes (all assumptions are explicit knobs in VehicleParams so calibration can refit them):
  * body-frame velocity (u forward, w lateral); lateral tyre force saturates at mu*lat_g -> sliding
    bleeds speed (energy is lost through w * a_w).
  * engine force and tyre forces vanish while airborne -> airtime costs speed (community-documented:
    "the car only accelerates while on the ground").
  * pitch error at take-off decays while braking in the air (community-documented "air brake" levels
    the car); landing with pitch error costs speed. This is an ASSUMPTION encoded in the surrogate.
  * It deliberately does NOT model speedslide / bugslide / uberbug / nosebug etc. (see tricks catalog).
"""
from __future__ import annotations
from dataclasses import dataclass, fields, replace
import numpy as np
from .world import World, VOID, MU, ENG, ROLL


@dataclass
class VehicleParams:
    a0: float = 14.0
    vmax: float = 100.0
    kdrag: float = 0.0006
    brake: float = 32.0
    lat_g: float = 28.0
    tire_c: float = 12.0
    wheelbase: float = 2.7
    steer_max: float = 0.55
    u_ref: float = 35.0
    tau_r: float = 0.08
    gravity: float = 20.0
    air_ang_damp: float = 0.4
    air_steer: float = 0.0
    airbrake_tau: float = 0.25
    landing_loss_v: float = 0.012
    landing_loss_pitch: float = 0.06
    wall_e: float = 0.0
    wall_fric: float = 0.10
    radius: float = 1.2
    understeer: float = 1.15     # front tyres saturate: commanded yaw rate is capped at understeer*mu*lat_g/u (no instant spin-outs)
    reverse_a: float = 0.0       # brake held at (near) standstill drives backwards, as the brake key does in TMNF. 0 = off (the
    reverse_vmax: float = 12.0   # historical behaviour: braking stops the car at 0). Values are a HYPOTHESIS, not measured in-game.
    exact_rotation: bool = False # rotate the body-frame velocity exactly by r*dt. The historical explicit-Euler update inflates speed
                                 # by a factor sqrt(1 + (r dt)^2) every step the car yaws: a free, unphysical speed gain in corners
                                 # that a learner can exploit. False keeps old results reproducible; new training should use True.

    CALIBRATABLE = ("a0", "vmax", "kdrag", "brake", "lat_g", "tire_c", "steer_max", "u_ref", "tau_r")

    def vector(self, names=None):
        names = names or self.CALIBRATABLE
        return np.array([getattr(self, n) for n in names], float)

    def with_vector(self, vec, names=None):
        names = names or self.CALIBRATABLE
        return replace(self, **{n: float(v) for n, v in zip(names, vec)})


SIM_MODEL_VERSION = "surrogate-1.1"   # bump when dynamics change: stored with every experiment

_STATE_F = ("x", "y", "z", "psi", "u", "w", "r", "vz", "pe", "prev_k", "t", "t_finish", "wall_loss", "airtime")
_STATE_I = ("gates_passed", "hits")
_STATE_B = ("air", "finished", "fell", "timeout")


class BatchSim:
    def __init__(self, world: World, params: VehicleParams, n: int, dt: float = 0.02, t_max: float = 120.0):
        self.world, self.p, self.n, self.dt, self.t_max = world, params, n, dt, t_max
        self.mu_scale = 1.0     # per-car grip multiplier (scalar or (n,) array) for domain randomisation; 1.0 = original behaviour
        self.reset()

    def reset(self, x=None, y=None, psi=None, u=None, w=None, r=None):
        n, (sx, sy, sh) = self.n, self.world.start
        z = lambda v, d: np.full(n, d, float) if v is None else np.broadcast_to(np.asarray(v, float), (n,)).copy()
        self.x, self.y, self.psi = z(x, sx), z(y, sy), z(psi, sh)
        self.u, self.w, self.r = z(u, 0.0), z(w, 0.0), z(r, 0.0)
        for k in ("z", "vz", "pe", "prev_k", "t", "t_finish", "wall_loss", "airtime"):
            setattr(self, k, np.zeros(n))
        self.t_finish[:] = np.inf
        self.gate_t = np.full((n, max(len(self.world.gates), 1)), np.inf)   # time each gate was crossed (checkpoint splits)
        self.gates_passed, self.hits = np.zeros(n, int), np.zeros(n, int)
        self.air, self.finished = np.zeros(n, bool), np.zeros(n, bool)
        self.fell, self.timeout = np.zeros(n, bool), np.zeros(n, bool)

    @property
    def active(self):
        return ~(self.finished | self.fell | self.timeout)

    @property
    def speed(self):
        return np.hypot(self.u, self.w)

    def snapshot(self) -> dict:
        return {k: getattr(self, k).copy() for k in _STATE_F + _STATE_I + _STATE_B}

    @classmethod
    def from_snapshot(cls, world, params, snap: dict, repeat: int = 1, dt=0.02, t_max=120.0):
        n = len(snap["x"]) * repeat
        sim = cls(world, params, n, dt, t_max)
        for k, v in snap.items():
            setattr(sim, k, np.repeat(v, repeat, axis=0).copy())
        return sim

    def step(self, steer, gas, brake):
        P, W, dt = self.p, self.world, self.dt
        act = self.active
        steer = np.clip(steer, -1, 1); gas = np.clip(gas, 0, 1); brake = np.clip(brake, 0, 1)
        air = self.air
        surf = W.surface_at(self.x, self.y)
        mu, eng, roll = MU[surf], ENG[surf], ROLL[surf]
        if not (np.isscalar(self.mu_scale) and self.mu_scale == 1.0):
            mu = mu * self.mu_scale
        u, w, r = self.u, self.w, self.r

        d_eff = steer * P.steer_max / (1 + (u / P.u_ref) ** 2)
        r_cmd = u * np.tan(d_eff) / P.wheelbase
        r_lim = P.understeer * P.lat_g * mu / np.maximum(np.abs(u), 3.0)
        r_cmd = np.clip(r_cmd, -r_lim, r_lim)
        r_ground = r + (r_cmd - r) * np.minimum(1.0, dt / P.tau_r)
        r_air = r * (1 - P.air_ang_damp * dt) + P.air_steer * steer * dt * 5.0
        r_new = np.where(air, r_air, r_ground)

        drag = P.kdrag * u * np.abs(u)
        a_eng = gas * P.a0 * eng * np.clip(1 - (np.abs(u) / P.vmax) ** 1.5, 0, 1)
        a_brk = brake * P.brake * np.minimum(1.0, mu * 1.1)
        a_x = np.where(air, -drag, a_eng - np.sign(u) * (a_brk + roll) - drag)
        rev = None
        if np.any(np.asarray(P.reverse_a) > 0):
            # reverse gear: brake without gas at (or below) standstill accelerates backwards up to reverse_vmax
            rev = (~air) & (brake > 0) & (gas <= 0) & (u <= 0.3)
            a_rev = -brake * P.reverse_a * eng * np.clip(1 - np.abs(np.minimum(u, 0)) / P.reverse_vmax, 0, 1) - drag + np.where(u < 0, roll, 0.0)
            a_x = np.where(rev, a_rev, a_x)
        lat_max = P.lat_g * mu
        a_w = np.where(air, 0.0, -np.clip(P.tire_c * w, -lat_max, lat_max))

        if np.any(P.exact_rotation):
            ca, sa = np.cos(r_new * dt), np.sin(r_new * dt)
            u_rot, w_rot = u * ca + w * sa, -u * sa + w * ca
            u_new = u_rot + a_x * dt
        else:
            u_new = u + (a_x + r_new * w) * dt
        stop = (~air) & (u >= 0) & (u_new < 0)
        if rev is not None:
            stop = stop & ~rev
            stop = stop | ((~air) & (u < 0) & (u_new > 0) & ~rev)    # braking/coasting out of reverse also stops at 0
        u_new = np.where(stop, 0.0, u_new)
        w_new = (w_rot + a_w * dt) if np.any(P.exact_rotation) else (w + (a_w - r_new * u) * dt)

        psi_mid = self.psi + 0.5 * r_new * dt
        psi_new = self.psi + r_new * dt
        cp, sp = np.cos(psi_mid), np.sin(psi_mid)
        vx, vy = u_new * cp - w_new * sp, u_new * sp + w_new * cp
        x_new, y_new = self.x + vx * dt, self.y + vy * dt
        vz = np.where(air, self.vz - P.gravity * dt, 0.0)
        z_new = np.where(air, self.z + vz * dt, 0.0)
        pe = np.where(air, self.pe * np.exp(-brake * dt / P.airbrake_tau), 0.0)

        # ---- wall collision (circle vs SDF) ----
        pen = P.radius - W.sdf_at(x_new, y_new)
        col = (pen > 0) & act
        hit = np.zeros(self.n, bool)
        if col.any():
            nx, ny = W.normal_at(x_new, y_new)
            x_new = np.where(col, x_new + nx * pen, x_new)
            y_new = np.where(col, y_new + ny * pen, y_new)
            vn = vx * nx + vy * ny
            hit = col & (vn < 0)
            tx, ty = -ny, nx
            vt = vx * tx + vy * ty
            vt2 = np.sign(vt) * np.maximum(np.abs(vt) - P.wall_fric * np.abs(vn), 0.0)
            vn2 = -P.wall_e * vn
            vx2, vy2 = vt2 * tx + vn2 * nx, vt2 * ty + vn2 * ny
            before = np.hypot(vx, vy)
            vx, vy = np.where(hit, vx2, vx), np.where(hit, vy2, vy)
            cpn, spn = np.cos(psi_new), np.sin(psi_new)
            u_new = np.where(hit, vx * cpn + vy * spn, u_new)
            w_new = np.where(hit, -vx * spn + vy * cpn, w_new)
            self.wall_loss = np.where(hit & act, self.wall_loss + (before - np.hypot(vx, vy)), self.wall_loss)

        # ---- surface / ramp / air state machine ----
        surf_new = W.surface_at(x_new, y_new)
        k_now = W.ramp_at(x_new, y_new)
        takeoff = (~air) & (self.prev_k > 0) & (k_now == 0)
        air_new = air | takeoff
        vz = np.where(takeoff, self.prev_k * np.hypot(u_new, w_new), vz)
        z_new = np.where(takeoff, 0.01, z_new)
        pe = np.where(takeoff, np.arctan(self.prev_k), pe)
        land = air_new & (~takeoff) & (z_new <= 0) & (vz < 0) & (surf_new != VOID)
        f = np.clip(1 - P.landing_loss_v * np.abs(vz) - P.landing_loss_pitch * np.minimum(1, np.abs(pe) / 0.35), 0.3, 1.0)
        u_new = np.where(land, u_new * f, u_new)
        w_new = np.where(land, w_new * 0.8 * f, w_new)
        air_new = air_new & ~land
        vz = np.where(land, 0.0, vz); z_new = np.where(land, 0.0, z_new); pe = np.where(land, 0.0, pe)
        fell_now = ((~air_new) & (surf_new == VOID)) | (air_new & (z_new < -1.0))   # below floor level with no floor under it: committed to the fall
        k_next = np.where(air_new | land, 0.0, k_now)

        # ---- gates (ordered) ----
        G = len(W.gates)
        gi = np.minimum(self.gates_passed, G - 1)
        q = W.gates[gi]
        rx, ry = x_new - self.x, y_new - self.y
        sx_, sy_ = q[:, 2] - q[:, 0], q[:, 3] - q[:, 1]
        den = rx * sy_ - ry * sx_
        qx, qy = q[:, 0] - self.x, q[:, 1] - self.y
        with np.errstate(divide="ignore", invalid="ignore"):
            tp = (qx * sy_ - qy * sx_) / den
            up = (qx * ry - qy * rx) / den
        crossed = act & (self.gates_passed < G) & (np.abs(den) > 1e-12) & (tp >= 0) & (tp <= 1) & (up >= 0) & (up <= 1) & (~fell_now)
        gp_new = self.gates_passed + crossed
        rows_c = np.nonzero(crossed)[0]
        if rows_c.size:
            self.gate_t[rows_c, gi[rows_c]] = (self.t + tp * dt)[rows_c]
        done_now = crossed & (gp_new >= G)

        # ---- commit only for active cars ----
        def c(old, new):
            return np.where(act, new, old)
        self.t_finish = np.where(done_now, self.t + tp * dt, self.t_finish)
        self.airtime = self.airtime + np.where(act & air_new, dt, 0.0)
        self.x, self.y, self.psi = c(self.x, x_new), c(self.y, y_new), c(self.psi, psi_new)
        self.u, self.w, self.r = c(self.u, u_new), c(self.w, w_new), c(self.r, r_new)
        self.z, self.vz, self.pe, self.prev_k = c(self.z, z_new), c(self.vz, vz), c(self.pe, pe), c(self.prev_k, k_next)
        self.air = c(self.air, air_new)
        self.gates_passed = np.where(act, gp_new, self.gates_passed)
        self.hits = self.hits + (hit & act)
        self.finished = self.finished | (done_now & act)
        self.fell = self.fell | (fell_now & act & ~done_now)
        self.t = np.where(act, self.t + dt, self.t)
        self.timeout = self.timeout | ((self.t >= self.t_max) & self.active)

    # ----- helpers -----
    def next_gate_distance(self):
        W = self.world
        G = len(W.gates)
        gi = np.minimum(self.gates_passed, G - 1)
        q = W.gates[gi]
        mx, my = (q[:, 0] + q[:, 2]) / 2, (q[:, 1] + q[:, 3]) / 2
        return np.hypot(mx - self.x, my - self.y) + 100.0 * np.maximum(G - self.gates_passed - 1, 0)


def top_speed_over_distance(p: VehicleParams, dist: float, v0: float = 0.0, dt=0.02) -> float:
    """Max speed reachable on road when flooring it for `dist` metres from v0 (used by the jump audit)."""
    u, s = v0, 0.0
    while s < dist:
        a = p.a0 * max(0.0, 1 - (abs(u) / p.vmax) ** 1.5) - p.kdrag * u * u
        u += a * dt
        s += u * dt
        if a < 1e-4:
            break
    return u
