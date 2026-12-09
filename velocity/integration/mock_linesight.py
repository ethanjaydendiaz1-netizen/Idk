"""A stand-in for Linesight's Python_Link.as plugin, written from that plugin's source, that drives the SURROGATE simulator.

Purpose: test the TMNF client (tmnf_linesight.py) end to end without the game: socket handling, sync/blocking semantics,
give-up/countdown/rewind resets, checkpoint and finish events, binary inputs, and the frame probe (the mock deliberately
uses a Y-up, MIRRORED coordinate frame with the forward axis in a rotation-matrix column, so the probe must discover it).
It is NOT TMInterface and NOT Trackmania: passing these tests says nothing about the real game.
State bytes are JSON (the real plugin sends the game's binary SimulationState; parse with `mock_state_parser`)."""
from __future__ import annotations
import json, socket, struct, threading
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams, _STATE_F, _STATE_I, _STATE_B
from .tmnf_linesight import Msg


def _rot(psi, mirror, forward_col=2):
    f = np.array([np.cos(psi), 0.0, -np.sin(psi) if mirror else np.sin(psi)])
    up = np.array([0.0, 1.0, 0.0])
    right = np.cross(up, f)
    cols = [right, up, f] if forward_col == 2 else [f, up, right]
    return np.stack(cols, 1)


def mock_state_parser(raw: bytes) -> dict:
    d = json.loads(raw.decode())
    return {"race_time": d["race_time"], "position": np.array(d["position"]), "velocity": np.array(d["velocity"]),
            "rotation": np.array(d["rotation"]), "angular_speed": np.zeros(3), "ground_contact": d["ground_contact"], "display_speed": None}


class MockLinesightPlugin(threading.Thread):
    def __init__(self, world, vp: VehicleParams | None = None, mirror=True, forward_col=2, countdown_ms=1600, tick_ms=10, start_race_time=4200):
        super().__init__(daemon=True)
        self.world, self.vp, self.mirror, self.forward_col = world, vp or VehicleParams(), mirror, forward_col
        self.countdown_ms, self.tick_ms = countdown_ms, tick_ms
        self.srv = socket.socket(); self.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.srv.bind(("127.0.0.1", 0)); self.srv.listen(1)
        self.port = self.srv.getsockname()[1]
        self.period, self.inputs, self.commands, self.prevented, self.stop = 10, (False, False, False, False), [], False, False
        self.sim = BatchSim(world, self.vp, 1, tick_ms / 1000.0, 1e9)
        self.race_time = start_race_time            # the player is already somewhere in a race when the client connects
        self.n_give_up = self.n_rewind = 0
        self.error = None

    # ---- byte helpers
    def _w(self, fmt, *v): self.c.sendall(struct.pack("<" + fmt, *v))
    def _r(self, fmt):
        n = struct.calcsize("<" + fmt); b = b""
        while len(b) < n:
            chunk = self.c.recv(n - len(b))
            if not chunk:
                raise ConnectionError("client gone")
            b += chunk
        return struct.unpack("<" + fmt, b)
    def _rb(self, n):
        b = b""
        while len(b) < n:
            b += self.c.recv(n - len(b))
        return b

    def _state_bytes(self):
        s = self.sim
        x, y, h = float(s.x[0]), float(s.y[0]), float(s.z[0])
        c, sn = np.cos(s.psi[0]), np.sin(s.psi[0])
        vx, vy = s.u[0] * c - s.w[0] * sn, s.u[0] * sn + s.w[0] * c
        g = lambda a, b, up: [a, up, -b if self.mirror else b]
        d = {"race_time": int(self.race_time), "position": g(x, y, h), "velocity": g(float(vx), float(vy), float(s.vz[0])),
             "rotation": _rot(float(s.psi[0]), self.mirror, self.forward_col).tolist(), "ground_contact": [not bool(s.air[0])] * 4,
             "snap": {k: np.asarray(v).tolist() for k, v in s.snapshot().items()}, "gate_t": s.gate_t.tolist()}
        return json.dumps(d).encode()

    def _restore(self, raw):
        d = json.loads(raw.decode())
        for k, v in d["snap"].items():
            dt = float if k in _STATE_F else (int if k in _STATE_I else bool)
            setattr(self.sim, k, np.array(v, dtype=dt))
        self.sim.gate_t = np.array(d["gate_t"], float)
        self.race_time = d["race_time"]

    # ---- plugin logic (mirrors HandleMessage / WaitForResponse / OnRunStep / OnCheckpointCountChanged)
    def _handle_msg(self):
        m, = self._r("i")
        if m in (Msg.SC_RUN_STEP_SYNC, Msg.SC_CHECKPOINT_COUNT_CHANGED_SYNC, Msg.SC_ON_CONNECT_SYNC, Msg.SC_LAP_COUNT_CHANGED_SYNC):
            return m
        if m == Msg.C_SET_SPEED: self._r("f")
        elif m == Msg.C_GIVE_UP:
            self.n_give_up += 1; self.sim.reset(); self.race_time = -self.countdown_ms - self.tick_ms; self.prevented = False
        elif m == Msg.C_PREVENT_SIMULATION_FINISH: self.prevented = True
        elif m == Msg.C_REWIND_TO_STATE:
            n, = self._r("i"); self._restore(self._rb(n)); self.n_rewind += 1
        elif m == Msg.C_REWIND_TO_CURRENT_STATE: pass
        elif m == Msg.C_GET_SIMULATION_STATE:
            b = self._state_bytes(); self._w("i", len(b)); self.c.sendall(b)
        elif m == Msg.C_SET_INPUT_STATE: self.inputs = tuple(bool(v) for v in self._r("BBBB"))
        elif m == Msg.C_SHUTDOWN: self.stop = True; return m
        elif m == Msg.C_EXECUTE_COMMAND:
            n, = self._r("i"); self.commands.append(self._rb(n).decode())
        elif m == Msg.C_SET_TIMEOUT: self._r("I")
        elif m == Msg.C_RACE_FINISHED: self._w("i", int(bool(self.sim.finished[0])))
        elif m == Msg.C_SET_ON_STEP_PERIOD: self.period, = self._r("i")
        elif m in (Msg.C_RESET_CAMERA, Msg.C_UNREQUEST_FRAME): pass
        elif m == Msg.C_TOGGLE_INTERFACE: self._r("i")
        elif m == Msg.C_IS_IN_MENUS: self._w("i", 0)
        else:
            raise RuntimeError(f"mock plugin: unsupported message {m}")
        return m

    def _wait_for(self, msg):
        while not self.stop:
            if self._handle_msg() == msg:
                return

    def run(self):
        try:
            self.srv.settimeout(30); self.c, _ = self.srv.accept(); self.c.settimeout(30)
            self.c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)        # as the plugin: newSock.NoDelay = true
            self._w("i", Msg.SC_ON_CONNECT_SYNC); self._wait_for(Msg.SC_ON_CONNECT_SYNC)
            G = len(self.world.gates)
            while not self.stop:
                if self.race_time % self.period == 0:
                    self._w("ii", Msg.SC_RUN_STEP_SYNC, int(self.race_time)); self._wait_for(Msg.SC_RUN_STEP_SYNC)
                if self.stop:
                    break
                if self.race_time >= 0:
                    l, r, a, b = self.inputs
                    before = int(self.sim.gates_passed[0])
                    self.sim.step(np.array([float(l) - float(r)]), np.array([float(a)]), np.array([float(b)]))
                    after = int(self.sim.gates_passed[0])
                    if after != before:
                        self.race_time += self.tick_ms
                        self._w("iii", Msg.SC_CHECKPOINT_COUNT_CHANGED_SYNC, after, G); self._wait_for(Msg.SC_CHECKPOINT_COUNT_CHANGED_SYNC)
                        continue
                self.race_time += self.tick_ms
        except Exception as e:                       # surfaced to tests
            if not self.stop:
                self.error = e
        finally:
            try:
                self.c.close()
            except Exception:
                pass
            self.srv.close()
