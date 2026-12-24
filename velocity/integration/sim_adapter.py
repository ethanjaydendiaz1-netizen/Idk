from __future__ import annotations
import numpy as np
from ..interfaces import GameInterface, Capabilities, Controls, Telemetry, TICK
from ..sim.vehicle import BatchSim, VehicleParams
from ..sim.world import World


class SimGame(GameInterface):
    """The surrogate simulator behind the same interface a real game adapter implements."""
    capabilities = Capabilities(
        name="Surrogate simulator (velocity.sim)", telemetry=["pos", "vel", "heading", "yaw_rate", "airborne", "surface", "gates", "finish"],
        controls=["steer", "gas", "brake"], deterministic=True, repeatable_reset=True, replay_or_ghost_access=False,
        checkpoint_events=True, verified=True,
        notes="NOT Trackmania physics. For pipeline development and regression tests only; findings are environment='sim'.")

    def __init__(self, world: World, params: VehicleParams | None = None, dt: float = TICK, t_max: float = 120.0):
        self.world, self.params, self.dt, self.t_max = world, params or VehicleParams(), dt, t_max
        self.sim: BatchSim | None = None

    def _tel(self) -> Telemetry:
        s = self.sim
        c, si = np.cos(s.psi[0]), np.sin(s.psi[0])
        vx, vy = s.u[0] * c - s.w[0] * si, s.u[0] * si + s.w[0] * c
        return Telemetry(float(s.t[0]), np.array([s.x[0], s.y[0], s.z[0]]), np.array([vx, vy, s.vz[0]]), float(s.psi[0]),
                         float(s.r[0]), bool(s.air[0]), int(self.world.surface_at(s.x, s.y)[0]), int(s.gates_passed[0]),
                         bool(s.finished[0]), bool(s.fell[0] or s.timeout[0]), bool(s.hits[0] > 0),
                         {"t_finish": float(s.t_finish[0])})

    def reset(self, seed: int | None = None) -> Telemetry:
        self.sim = BatchSim(self.world, self.params, 1, self.dt, self.t_max)
        return self._tel()

    def step(self, c: Controls) -> Telemetry:
        self.sim.step(np.array([c.steer]), np.array([c.gas]), np.array([c.brake]))
        return self._tel()

    def save_state(self):
        return self.sim.snapshot()

    def load_state(self, snap) -> Telemetry:
        self.sim = BatchSim.from_snapshot(self.world, self.params, snap, repeat=1, dt=self.dt, t_max=self.t_max)
        return self._tel()
