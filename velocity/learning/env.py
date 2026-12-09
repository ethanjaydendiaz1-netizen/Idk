"""Gymnasium-style single-car environment over the surrogate simulator, for PPO/SAC/TD3 experiments.

It follows the Gymnasium API (reset/step, 5-tuple) without importing gymnasium, so the engine has no
hard dependency on it. `to_gymnasium()` wraps it if gymnasium is installed."""
from __future__ import annotations
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..sim.world import World
from ..track.route import Route
from ..perception import ObservationBuilder, StateEstimator, VehicleState, OBS_DIM
from .reward import RewardShaper, RewardConfig


def gate_arclengths(world: World, route: Route):
    mid = np.stack([(world.gates[:, 0] + world.gates[:, 2]) / 2, (world.gates[:, 1] + world.gates[:, 3]) / 2], 1)
    return route.progress(mid[:, 0], mid[:, 1])


class VelocityEnv:
    action_dim, obs_dim = 2, OBS_DIM

    def __init__(self, world: World, route: Route | None = None, vp: VehicleParams | None = None, dt=0.02,
                 t_max=90.0, ref_time=40.0, reward: RewardConfig | None = None, seed=0):
        self.world, self.route, self.vp = world, route or Route.intended(world), vp or VehicleParams()
        self.dt, self.t_max = dt, t_max
        self.obs_builder = ObservationBuilder(world, self.route)
        self.shaper = RewardShaper(self.route, gate_arclengths(world, self.route), reward, ref_time)
        self.rng = np.random.default_rng(seed)
        self.sim = None

    def _state(self):
        s = self.sim
        return VehicleState(s.t[0], s.x[0], s.y[0], s.z[0], s.psi[0], s.u[0], s.w[0], s.r[0], 0.0, 0.0, bool(s.air[0]), 1,
                            int(s.gates_passed[0]), bool(s.finished[0]))

    def reset(self, seed=None):
        if seed is not None:
            self.rng = np.random.default_rng(seed)
        self.sim = BatchSim(self.world, self.vp, 1, self.dt, self.t_max)
        x0, y0, h0 = self.world.start
        dp = self.rng.uniform(-0.8, 0.8)
        self.sim.reset(x=x0 - np.sin(h0) * dp, y=y0 + np.cos(h0) * dp, psi=h0 + self.rng.uniform(-0.03, 0.03))
        self.shaper.reset()
        self._hint = 0
        obs, self._hint = self.obs_builder.build(self._state(), None)
        return obs, {}

    def step(self, action):
        a = np.clip(np.asarray(action, float), -1, 1)
        gas, brake = max(a[1], 0.0), max(-a[1], 0.0)
        s = self.sim
        s.step(np.array([a[0]]), np.array([gas]), np.array([brake]))
        st = self._state()
        obs, self._hint = self.obs_builder.build(st, self._hint)
        rew = self.shaper.step(self.route.s[self._hint], st.gates, int(s.hits[0]), float(s.wall_loss[0]), st.air,
                               bool(s.fell[0]), bool(s.finished[0]), float(s.t[0]), self.dt)
        terminated = bool(s.finished[0] or s.fell[0])
        truncated = bool(s.timeout[0])
        return obs, rew, terminated, truncated, {"time": float(s.t_finish[0]) if s.finished[0] else None}

    def to_gymnasium(self):  # pragma: no cover
        import gymnasium as gym
        outer = self

        class _Env(gym.Env):
            observation_space = gym.spaces.Box(-10, 10, (OBS_DIM,), np.float32)
            action_space = gym.spaces.Box(-1, 1, (2,), np.float32)
            def reset(self, *, seed=None, options=None):
                return outer.reset(seed)
            def step(self, a):
                return outer.step(a)
        return _Env()
