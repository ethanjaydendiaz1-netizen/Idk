"""Trackmania Nations Forever backend: TMInterface 2.x + Linesight's `Python_Link.as` AngelScript plugin.

Protocol source (read, not guessed): github.com/pb4git/linesight, files trackmania_rl/tmi_interaction/Python_Link.as and
tminterface2.py (commit f6e7822, Sep 2026). Facts this module relies on, all taken from that source:
  * The PLUGIN listens (Net::Socket.Listen on 127.0.0.1, port = TMInterface variable `custom_port`); Python CONNECTS as client.
    -> the engine must run on the same Windows machine as the game, or through `velocity relay` (see docs/REAL_GAME.md).
  * Messages are int32 type codes (1..23, enum order below) followed by little-endian int32/uint32/float/uint8 payloads.
  * Each tick where RaceTime % on_step_period == 0 the plugin sends SC_RUN_STEP_SYNC + int32 race_time (ms) and then BLOCKS the
    game, executing our commands, until we send SC_RUN_STEP_SYNC back. The game therefore stands still while the policy
    computes: inference latency does not leak into the physics (unlike real-time TM2020 control).
  * Checkpoints: SC_CHECKPOINT_COUNT_CHANGED_SYNC + int32 current + int32 target; current == target means the race finished.
  * Inputs are BINARY: C_SET_INPUT_STATE + 4 x uint8 (left, right, accelerate, brake). No analog steering in this plugin.
  * State: C_GET_SIMULATION_STATE -> int32 length + raw bytes, parsed by `tminterface.structs.SimStateData` (pip package
    `tminterface`, GPL-3; installed by the user on the Windows side, never vendored here).
  * Resets: Linesight calls give_up() once, saves the state at race_time == 0 and afterwards rewinds to it (repeatable start).

STATUS: tested against `mock_linesight.py` (a Python re-implementation of the plugin's message handling driving the surrogate
simulator). It has NEVER been run against TMInterface or the real game. Nothing it produces is real-game evidence until a
logged run exists under runs/real/ and has been reviewed (see docs/REAL_GAME.md)."""
from __future__ import annotations
import json, math, os, socket, struct
from dataclasses import dataclass, asdict
from enum import IntEnum
import numpy as np
from ..interfaces import GameInterface, Capabilities, Controls, Telemetry
from .base import IntegrationUnavailable


class Msg(IntEnum):                      # identical order/values to Python_Link.as `enum MessageType`
    SC_RUN_STEP_SYNC = 1
    SC_CHECKPOINT_COUNT_CHANGED_SYNC = 2
    SC_LAP_COUNT_CHANGED_SYNC = 3
    SC_REQUESTED_FRAME_SYNC = 4
    SC_ON_CONNECT_SYNC = 5
    C_SET_SPEED = 6
    C_REWIND_TO_STATE = 7
    C_REWIND_TO_CURRENT_STATE = 8
    C_GET_SIMULATION_STATE = 9
    C_SET_INPUT_STATE = 10
    C_GIVE_UP = 11
    C_PREVENT_SIMULATION_FINISH = 12
    C_SHUTDOWN = 13
    C_EXECUTE_COMMAND = 14
    C_SET_TIMEOUT = 15
    C_RACE_FINISHED = 16
    C_REQUEST_FRAME = 17
    C_RESET_CAMERA = 18
    C_SET_ON_STEP_PERIOD = 19
    C_UNREQUEST_FRAME = 20
    C_TOGGLE_INTERFACE = 21
    C_IS_IN_MENUS = 22
    C_GET_INPUTS = 23


class LinesightTMIClient:
    """Wire protocol only (mirrors tminterface2.TMInterface). Little-endian explicitly ("<"): Windows/x86 is little-endian."""

    def __init__(self, port: int, host: str = "127.0.0.1", timeout_s: float = 10.0):
        self.port, self.host, self.timeout_s, self.sock = port, host, timeout_s, None

    def connect(self, retry_s: float = 0.0):
        import time
        t0 = time.time()
        while True:
            try:
                self.sock = socket.create_connection((self.host, self.port), timeout=self.timeout_s)
                break
            except OSError as e:
                if time.time() - t0 >= retry_s:
                    raise IntegrationUnavailable(f"No TMInterface Python_Link plugin listening at {self.host}:{self.port} ({e}). "
                                                 "Start TMNF through TMLoader/TMInterface with the plugin loaded and `set custom_port` (docs/REAL_GAME.md).") from e
                time.sleep(0.5)
        self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.sock.settimeout(self.timeout_s)

    def close(self, shutdown=True):
        if self.sock is not None:
            try:
                if shutdown:
                    self.sock.sendall(struct.pack("<i", Msg.C_SHUTDOWN))
                self.sock.close()
            except OSError:
                pass
            self.sock = None

    # ---- primitives
    def _send(self, fmt, *vals):
        self.sock.sendall(struct.pack("<" + fmt, *vals))

    def _recv_exact(self, n):
        buf = bytearray()
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise ConnectionError("TMInterface plugin closed the connection")
            buf += chunk
        return bytes(buf)

    def read_int32(self):
        return struct.unpack("<i", self._recv_exact(4))[0]

    def respond(self, msg):
        self._send("i", int(msg))

    # ---- commands (names as in tminterface2.py)
    def set_speed(self, v):            self._send("if", Msg.C_SET_SPEED, float(v))
    def rewind_to_current_state(self): self._send("i", Msg.C_REWIND_TO_CURRENT_STATE)
    def give_up(self):                 self._send("i", Msg.C_GIVE_UP)
    def prevent_simulation_finish(self): self._send("i", Msg.C_PREVENT_SIMULATION_FINISH)
    def set_timeout(self, ms):         self._send("iI", Msg.C_SET_TIMEOUT, int(ms))
    def set_on_step_period(self, ms):  self._send("ii", Msg.C_SET_ON_STEP_PERIOD, int(ms))
    def reset_camera(self):            self._send("i", Msg.C_RESET_CAMERA)
    def toggle_interface(self, on):    self._send("ii", Msg.C_TOGGLE_INTERFACE, int(bool(on)))

    def rewind_to_state(self, raw: bytes):
        self._send("ii", Msg.C_REWIND_TO_STATE, len(raw)); self.sock.sendall(raw)

    def get_simulation_state(self) -> bytes:
        self._send("i", Msg.C_GET_SIMULATION_STATE)
        return self._recv_exact(self.read_int32())

    def set_input_state(self, left: bool, right: bool, accelerate: bool, brake: bool):
        self._send("iBBBB", Msg.C_SET_INPUT_STATE, int(left), int(right), int(accelerate), int(brake))

    def execute_command(self, cmd: str):
        b = cmd.encode(); self._send("ii", Msg.C_EXECUTE_COMMAND, len(b)); self.sock.sendall(b)

    def race_finished(self) -> bool:
        self._send("i", Msg.C_RACE_FINISHED); return self.read_int32() > 0

    def is_in_menus(self) -> bool:
        self._send("i", Msg.C_IS_IN_MENUS); return self.read_int32() > 0


# ---------------------------------------------------------------- state parsing
def tminterface_state_parser(raw: bytes) -> dict:
    """Raw SimulationState bytes -> plain dict, using the `tminterface` package exactly as Linesight does.
    UNVERIFIED against a real game in this project."""
    try:
        from tminterface.structs import SimStateData, CheckpointData   # type: ignore
    except Exception as e:
        raise IntegrationUnavailable("pip install tminterface (on the machine that talks to the game) to parse TMNF states") from e
    s = SimStateData(raw)
    s.cp_data.resize(CheckpointData.cp_states_field, s.cp_data.cp_states_length)
    s.cp_data.resize(CheckpointData.cp_times_field, s.cp_data.cp_times_length)
    dyn = s.dyna.current_state
    try:
        contacts = [bool(s.simulation_wheels[i].real_time_state.has_ground_contact) for i in range(4)]
    except Exception:
        contacts = None
    return {"race_time": int(s.race_time), "position": np.array(dyn.position, float), "velocity": np.array(dyn.linear_speed, float),
            "rotation": np.array(dyn.rotation.to_numpy(), float), "angular_speed": np.array(dyn.angular_speed, float), "ground_contact": contacts,
            "display_speed": getattr(s, "display_speed", None)}


@dataclass
class GameFrame:
    """How game coordinates (Y-up) map to the engine's ground plane. NOT assumed: `probe_frame` measures it and saves it.
    ground = (X, Z) or (X, -Z) (mirror); heading = angle of the car's forward axis (`forward` names a rotation-matrix column/row)."""
    mirror: bool = False
    forward: str = "col2"           # col0|col1|col2|row0|row1|row2, optionally prefixed with '-'
    probed: bool = False
    evidence: dict | None = None

    def ground(self, v3):
        v3 = np.asarray(v3, float)
        return np.array([v3[0], -v3[2] if self.mirror else v3[2]])

    def forward_vec(self, R):
        R = np.asarray(R, float)
        sgn, name = (-1.0, self.forward[1:]) if self.forward.startswith("-") else (1.0, self.forward)
        v = R[:, int(name[3])] if name.startswith("col") else R[int(name[3]), :]
        return sgn * v

    def heading(self, R):
        f = self.ground(self.forward_vec(R))
        return float(math.atan2(f[1], f[0]))

    def save(self, path):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        json.dump(asdict(self), open(path, "w", encoding="utf-8"), indent=1)

    @classmethod
    def load(cls, path):
        return cls(**json.load(open(path)))


def state_to_telemetry(st: dict, frame: GameFrame, gates: int, finished: bool, failed: bool, t_finish=None) -> Telemetry:
    p, v = frame.ground(st["position"]), frame.ground(st["velocity"])
    contacts = st.get("ground_contact")
    air = None if contacts is None else (not any(contacts))
    return Telemetry(t=st["race_time"] / 1000.0, pos=np.array([p[0], p[1], float(st["position"][1])]), vel=np.array([v[0], v[1], float(st["velocity"][1])]),
                     heading=frame.heading(st["rotation"]), yaw_rate=None, airborne=air, surface=None, gates_passed=gates, finished=finished, failed=failed,
                     wall_contact=None, extra={"t_finish": t_finish, "race_time_ms": st["race_time"], "raw_pos": np.asarray(st["position"]).tolist(),
                                               "raw_rot": np.asarray(st["rotation"]).tolist(), "raw_vel": np.asarray(st["velocity"]).tolist()})


class TMNFGame(GameInterface):
    """GameInterface over Linesight's plugin. One `step` = one decision period (`action_period_ms`, default 20 ms = 2 game ticks).
    Controls are thresholded to keys (|steer| > 0.5 -> left/right, gas > 0.5 -> accelerate, brake > 0.5 -> brake); the keys
    actually sent are reported in telemetry.extra['keys'] and logged, so nothing is hidden."""
    capabilities = Capabilities(
        name="TMNF via TMInterface 2.x + Linesight Python_Link.as (UNVERIFIED)",
        telemetry=["position", "velocity", "rotation", "race time (ms)", "wheel ground contact", "checkpoint count"],
        controls=["binary keys: left, right, accelerate, brake (plugin has no analog steering)"], deterministic=True, repeatable_reset=True,
        replay_or_ghost_access=False, checkpoint_events=True, verified=False,
        notes="Game is paused inside OnRunStep while the engine decides. TAS tooling: offline only, never submit to human leaderboards.")

    def __init__(self, client: LinesightTMIClient, frame: GameFrame | None = None, parser=None, action_period_ms: int = 20,
                 map_path: str | None = None, max_race_ms: int = 180_000, fall_height: float | None = None, environment: str = "real",
                 steer_sign: float = 1.0, setup_commands=("set autorewind false", "set unfocused_fps_limit false", "set skip_map_load_screens true")):
        if action_period_ms % 10:
            raise ValueError("action_period_ms must be a multiple of the 10 ms game tick")
        self.c, self.frame, self.parse = client, frame or GameFrame(), parser or tminterface_state_parser
        self.period, self.map_path, self.max_race_ms, self.fall_height = action_period_ms, map_path, max_race_ms, fall_height
        self.environment, self.steer_sign, self.setup_commands = environment, steer_sign, tuple(setup_commands)
        self.start_state, self.pending, self.connected = None, None, False
        self.gates, self.target, self.finished, self.t_finish, self.cp_times = 0, None, False, None, []
        self.last_keys = {"left": False, "right": False, "accelerate": False, "brake": False}

    # ---- message pump
    def _handle_connect(self):
        self.c.set_on_step_period(self.period)
        for cmd in self.setup_commands:
            self.c.execute_command(cmd)
        if self.map_path:
            self.c.execute_command(f"map {self.map_path}")
        self.c.respond(Msg.SC_ON_CONNECT_SYNC)

    def _next_event(self):
        """Read messages until a run-step sync (returned as ('step', race_time)) or a finish; answers everything else."""
        while True:
            m = self.c.read_int32()
            if m == Msg.SC_RUN_STEP_SYNC:
                return "step", self.c.read_int32()
            if m == Msg.SC_CHECKPOINT_COUNT_CHANGED_SYNC:
                cur, tgt = self.c.read_int32(), self.c.read_int32()
                st = self.parse(self.c.get_simulation_state())
                self.gates, self.target = cur, tgt
                if self.start_state is not None and cur > 0:
                    self.cp_times.append(st["race_time"])
                if cur == tgt and cur > 0 and not self.finished and self.start_state is not None:
                    self.finished, self.t_finish = True, st["race_time"] / 1000.0
                    self.c.prevent_simulation_finish()                    # as Linesight: keep the race alive so rewinds keep working
                    self.c.respond(m)
                    return "finish", st
                self.c.respond(m)
            elif m == Msg.SC_LAP_COUNT_CHANGED_SYNC:
                self.c.read_int32(); self.c.read_int32(); self.c.respond(m)
            elif m == Msg.SC_ON_CONNECT_SYNC:
                self._handle_connect()
            elif m == Msg.SC_REQUESTED_FRAME_SYNC:
                raise IntegrationUnavailable("plugin sent a frame we never requested (protocol desync)")
            elif m == Msg.C_SHUTDOWN:
                raise ConnectionError("plugin requested shutdown")
            else:
                raise IntegrationUnavailable(f"unknown message type {m} (protocol desync)")

    def _telemetry(self, st, failed=False):
        tel = state_to_telemetry(st, self.frame, self.gates, self.finished, failed, self.t_finish)
        tel.extra["keys"] = dict(self.last_keys)
        tel.extra["cp_times_ms"] = list(self.cp_times)
        return tel

    # ---- GameInterface
    def reset(self, seed=None) -> Telemetry:
        if not self.connected:
            self.c.connect(retry_s=30.0)
            self.connected = True
        if self.pending is not None:               # release a step the previous episode left blocked
            self.c.set_input_state(False, False, False, False)
            self.c.respond(Msg.SC_RUN_STEP_SYNC); self.pending = None
        self.finished, self.t_finish, self.gates, self.cp_times = False, None, 0, []
        self.last_keys = {"left": False, "right": False, "accelerate": False, "brake": False}
        gave_up, seen_negative = False, False
        while True:
            kind, val = self._next_event()
            if kind != "step":
                continue
            t = val
            if self.start_state is None:
                if not gave_up:
                    self.c.give_up(); gave_up = True
                    self.c.respond(Msg.SC_RUN_STEP_SYNC); continue
                seen_negative |= t < 0
                if t == 0 and seen_negative:
                    self.start_state = self.c.get_simulation_state()
                    self.pending = t
                    self.finished, self.gates, self.cp_times = False, 0, []
                    return self._telemetry(self.parse(self.start_state))
                self.c.set_input_state(False, False, False, False)
                self.c.respond(Msg.SC_RUN_STEP_SYNC)
            else:
                self.c.rewind_to_state(self.start_state)
                self.pending = 0
                self.finished, self.gates, self.cp_times = False, 0, []
                st = self.parse(self.c.get_simulation_state())
                st["race_time"] = 0
                return self._telemetry(st)

    # ---- exact save / rewind (TMInterface): used by the in-game bruteforce (velocity/optimise/game_bruteforce.py)
    def save_state(self):
        """Exact game state at the current (blocked) step plus this adapter's bookkeeping."""
        if self.pending is None:
            raise RuntimeError("save_state() needs the game blocked in a step (call reset() first)")
        return {"raw": self.c.get_simulation_state(), "gates": self.gates, "target": self.target, "cp_times": list(self.cp_times),
                "finished": self.finished, "t_finish": self.t_finish}

    def load_state(self, snap) -> Telemetry:
        """Rewind the game to a state from save_state() and continue from there (the next step() runs from it)."""
        if self.pending is None:
            raise RuntimeError("load_state() needs the game blocked in a step (call reset() first)")
        self.c.rewind_to_state(snap["raw"])
        self.gates, self.target, self.cp_times = snap["gates"], snap["target"], list(snap["cp_times"])
        self.finished, self.t_finish = snap["finished"], snap["t_finish"]
        return self._telemetry(self.parse(snap["raw"]))

    def keys_for(self, c: Controls):
        s = c.steer * self.steer_sign
        return {"left": s > 0.5, "right": s < -0.5, "accelerate": c.gas > 0.5 and c.brake <= 0.5, "brake": c.brake > 0.5}

    def step(self, controls: Controls) -> Telemetry:
        if self.pending is None:
            raise RuntimeError("step() before reset()")
        k = self.keys_for(controls)
        self.last_keys = k
        self.c.set_input_state(k["left"], k["right"], k["accelerate"], k["brake"])
        return self._advance()

    def step_passive(self) -> Telemetry:
        """Advance one period WITHOUT setting inputs (a human drives, or TMInterface replays loaded inputs): reference laps."""
        if self.pending is None:
            raise RuntimeError("step_passive() before reset()")
        self.last_keys = {"left": None, "right": None, "accelerate": None, "brake": None}
        return self._advance()

    def _advance(self) -> Telemetry:
        self.c.respond(Msg.SC_RUN_STEP_SYNC); self.pending = None
        kind, val = self._next_event()
        if kind == "finish":
            # the finish happened inside the period; wait for the following step so the episode ends in a blocked, rewindable state
            kind2, t2 = self._next_event()
            self.pending = t2 if kind2 == "step" else None
            return self._telemetry(val)
        self.pending = val
        st = self.parse(self.c.get_simulation_state())
        failed = st["race_time"] > self.max_race_ms or (self.fall_height is not None and float(st["position"][1]) < self.fall_height)
        return self._telemetry(st, failed=failed)

    def close(self):
        if self.pending is not None and self.c.sock is not None:
            try:
                self.c.set_input_state(False, False, False, False); self.c.respond(Msg.SC_RUN_STEP_SYNC)
            except OSError:
                pass
        self.c.close()


# ---------------------------------------------------------------- frame probe
def probe_frame(game: TMNFGame, accel_s=2.0, turn_s=1.0, log=print) -> GameFrame:
    """Measure the coordinate frame instead of assuming it: accelerate straight, then hold LEFT. The forward axis is the rotation
    matrix column/row best aligned with the velocity while driving straight; the plane is mirrored if holding LEFT turns the car
    clockwise in the unmirrored (X, Z) plane (the engine's convention is: steer > 0 = left = counter-clockwise).
    Requires a map with ~150 m of free flat road ahead of the start."""
    game.frame = GameFrame(mirror=False, forward="col2")
    tel = game.reset()
    rows = []
    n_acc, n_turn = int(accel_s * 1000 / game.period), int(turn_s * 1000 / game.period)
    for i in range(n_acc + n_turn):
        tel = game.step(Controls(steer=1.0 if i >= n_acc else 0.0, gas=1.0))
        rows.append((np.array(tel.extra["raw_vel"]), np.array(tel.extra["raw_rot"])))
    v_straight, R_straight = rows[n_acc - 1]
    gv = GameFrame(False).ground(v_straight)
    if np.hypot(*gv) < 3.0:
        raise RuntimeError(f"car did not move during the probe (ground speed {np.hypot(*gv):.1f} m/s): cannot identify the frame")
    best, best_cos = None, -2.0
    for name in [f"{p}{k}" for p in ("col", "row") for k in range(3)]:
        for sgn in ("", "-"):
            f = GameFrame(False, sgn + name).ground(GameFrame(False, sgn + name).forward_vec(R_straight))
            if np.hypot(*f) < 0.3:
                continue
            cos = float(f @ gv / (np.hypot(*f) * np.hypot(*gv)))
            if cos > best_cos:
                best, best_cos = sgn + name, cos
    ang = lambda v: math.atan2(GameFrame(False).ground(v)[1], GameFrame(False).ground(v)[0])
    dpsi = float((ang(rows[-1][0]) - ang(v_straight) + np.pi) % (2 * np.pi) - np.pi)
    mirror = dpsi < 0
    ev = {"forward_alignment_cos": best_cos, "heading_change_while_left_rad_unmirrored": dpsi, "speed_at_turn_mps": float(np.hypot(*gv)),
          "accel_s": accel_s, "turn_s": turn_s, "environment": game.environment}
    if best_cos < 0.95 or abs(dpsi) < 0.05:
        log(f"WARNING: weak probe evidence {ev}; frame NOT trusted")
        fr = GameFrame(mirror, best, probed=False, evidence=ev)
    else:
        fr = GameFrame(mirror, best, probed=True, evidence=ev)
    game.frame = fr
    log(f"frame: forward={fr.forward} mirror={fr.mirror} evidence={ev}")
    return fr
