"""A stand-in for tmrl's Openplanet 'TMRL grab data' plugin (written from its main.as) that drives the SURROGATE simulator in
(scaled) real time, plus a mock virtual gamepad. Purpose: exercise TM2020Game end to end without the game: socket stream of
'<11f' frames, newest-frame semantics, real-time pacing, B-button restart, countdown, finish flag, Y-up mirrored frame.
It is NOT Trackmania: passing these tests says nothing about the real game."""
from __future__ import annotations
import socket, threading, time
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from .tm2020_grabdata import pack_frame, BUTTON_B


class ScaledClock:
    """Shared clock that runs `scale` times faster than wall time (tests). Both mock and client must use the same one."""

    def __init__(self, scale=1.0):
        self.scale, self.p0 = float(scale), time.perf_counter()

    def now(self):
        return (time.perf_counter() - self.p0) * self.scale

    def sleep(self, s):
        if s > 0:
            time.sleep(s / self.scale)


class MockPad:
    def __init__(self):
        self.stick, self.gas, self.brake, self.taps, self.lock = 0.0, 0.0, 0.0, [], threading.Lock()

    def apply(self, stick_x, gas, brake):
        with self.lock:
            self.stick, self.gas, self.brake = float(stick_x), float(gas), float(brake)

    def tap(self, button, hold_s=0.1, clock=None):
        with self.lock:
            self.taps.append(button)


class MockGrabDataPlugin(threading.Thread):
    def __init__(self, world, pad: MockPad, clock: ScaledClock, vp: VehicleParams | None = None, mirror=True,
                 countdown_s=1.5, dt=0.01, fps=60.0):
        super().__init__(daemon=True)
        self.world, self.pad, self.clock, self.mirror, self.countdown_s, self.dt, self.fps = world, pad, clock, mirror, countdown_s, dt, fps
        self.sim = BatchSim(world, vp or VehicleParams(), 1, dt, 1e9)
        self.srv = socket.socket(); self.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.srv.bind(("127.0.0.1", 0)); self.srv.listen(1)
        self.port = self.srv.getsockname()[1]
        self.stop, self.error, self.n_resets, self.frames = False, None, 0, 0
        self.t_start, self.sim_t, self.finish_time = None, 0.0, None

    def _restart(self):
        self.sim.reset()
        self.n_resets += 1
        self.t_start = self.clock.now() + self.countdown_s
        self.sim_t, self.finish_time = 0.0, None

    def _frame(self):
        s = self.sim
        x, y, h = float(s.x[0]), float(s.y[0]), float(s.z[0])
        fin = bool(s.finished[0])
        return {"speed": float(np.hypot(s.u[0], s.w[0])), "distance": 0.0, "x": x, "y": h, "z": -y if self.mirror else y,
                "input_steer": self.pad.stick, "input_gas": self.pad.gas, "input_brake": float(self.pad.brake > 0.5),
                "finish": float(fin), "gear": 1.0, "rpm": 0.0}

    def run(self):
        try:
            self.srv.settimeout(30); c, _ = self.srv.accept()
            c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            self._restart()
            while not self.stop:
                with self.pad.lock:
                    taps, self.pad.taps = self.pad.taps, []
                    stick, gas, brake = self.pad.stick, self.pad.gas, self.pad.brake
                if BUTTON_B in taps:
                    self._restart()
                now = self.clock.now()
                while self.t_start + self.sim_t + self.dt <= now and not bool(self.sim.finished[0]):
                    self.sim.step(np.array([-stick]), np.array([gas]), np.array([brake]))   # pad: +x = right; sim: +steer = left
                    self.sim_t += self.dt
                    if bool(self.sim.finished[0]):
                        self.finish_time = self.sim_t
                c.sendall(pack_frame(self._frame()))
                self.frames += 1
                self.clock.sleep(1.0 / self.fps)
        except Exception as e:
            if not self.stop:
                self.error = e
        finally:
            self.srv.close()
