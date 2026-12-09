"""Trackmania 2020 backend: tmrl's Openplanet plugin "TMRL grab data" (v0.3) for telemetry + a virtual Xbox 360 pad for inputs.

Written from SOURCE, not guessed (read in this project from the plugin's main.as and the tmrl 0.7.1 Python client):

  * The plugin LISTENS on 127.0.0.1:9000; the Python side connects as a TCP client.
  * Once per rendered game frame it writes 11 little-endian float32 values ('<11f'), in this order:
        Speed, Distance, Position.x, Position.y, Position.z, InputSteer, InputGasPedal, InputIsBraking (0/1),
        Finish (1 when the UI sequence is 'Finish'), EngineCurGear, EngineRpm
    Position is Y-up. There is NO race clock, NO orientation and NO checkpoint counter in the stream.
  * tmrl keeps only the newest complete frame and runs in REAL TIME (the game is never paused), sends gas on the right
    trigger, brake on the left trigger, steering on the left stick X axis (positive = right in tmrl's keyboard mapping),
    and restarts the run by tapping the B button (0x2000).

Consequences, stated honestly:
  * Lap time here is WALL-CLOCK time from the assumed 'GO' (reset + countdown_s) to the first frame with Finish=1. It is
    an estimate (frame period + countdown uncertainty). The game's own time (replay / end screen) is the official number;
    write it into the run log by hand when you have it.
  * Heading and velocity are finite differences of positions; heading is unknown at standstill (initial_heading is used).
  * Speed units are not documented in the stream; it is logged raw and not used for control.
  * No determinism, no rewind, no pause: results are noisier than TMNF/TMInterface, and repeated laps are needed.

Rules: offline / local only. TrackmaniaRL's newer plugin is built for TM2020 'School Mode' (no online play, no official
leaderboard times); whichever plugin you use, engine runs are tool-assisted and are never submitted to leaderboards.

STATUS: NOT VERIFIED against the real game in this project. Tested only against MockGrabDataPlugin (below / mock module).
"""
from __future__ import annotations
import math, socket, struct, threading, time
from dataclasses import dataclass
import numpy as np
from ..interfaces import GameInterface, Capabilities, Controls, Telemetry
from .base import IntegrationUnavailable
from .tmnf_linesight import GameFrame

FIELDS = ("speed", "distance", "x", "y", "z", "input_steer", "input_gas", "input_brake", "finish", "gear", "rpm")
FRAME_FMT = "<11f"
FRAME_BYTES = struct.calcsize(FRAME_FMT)          # 44
DEFAULT_PORT = 9000
BUTTON_B = 0x2000                                 # tmrl's reset button


def parse_frame(raw: bytes) -> dict:
    if len(raw) != FRAME_BYTES:
        raise ValueError(f"expected {FRAME_BYTES} bytes, got {len(raw)}")
    return dict(zip(FIELDS, struct.unpack(FRAME_FMT, raw)))


def pack_frame(d: dict) -> bytes:
    return struct.pack(FRAME_FMT, *(float(d[k]) for k in FIELDS))


class RealClock:
    def now(self): return time.perf_counter()
    def sleep(self, s):
        if s > 0:
            time.sleep(s)


class GrabDataClient:
    """Keeps the newest complete frame (as tmrl does), with a sequence number and the clock time it arrived."""

    def __init__(self, host="127.0.0.1", port=DEFAULT_PORT, clock=None, timeout_s=10.0):
        self.host, self.port, self.clock, self.timeout_s = host, port, clock or RealClock(), timeout_s
        self._lock, self._frame, self._seq, self._t, self._thread, self.sock, self.error = threading.Lock(), None, 0, None, None, None, None
        self._stop = False

    def connect(self, retry_s=0.0):
        t_end = time.time() + retry_s
        while True:
            try:
                self.sock = socket.create_connection((self.host, self.port), timeout=2.0)
                break
            except OSError as e:
                if time.time() >= t_end:
                    raise IntegrationUnavailable(f"no 'TMRL grab data' plugin at {self.host}:{self.port} ({e}). Start TM2020 with "
                                                 "Openplanet and the plugin loaded, and be in a map.") from e
                time.sleep(0.5)
        self.sock.settimeout(None)
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _run(self):
        buf = b""
        try:
            while not self._stop:
                chunk = self.sock.recv(4096)
                if not chunk:
                    raise ConnectionError("plugin closed the connection")
                buf += chunk
                n = len(buf) // FRAME_BYTES
                if n == 0:
                    continue
                last = buf[(n - 1) * FRAME_BYTES:n * FRAME_BYTES]
                buf = buf[n * FRAME_BYTES:]
                fr, t = parse_frame(last), self.clock.now()
                with self._lock:
                    self._frame, self._t = fr, t
                    self._seq += n
        except Exception as e:                    # surfaced by latest()
            if not self._stop:
                self.error = e

    def latest(self, after_seq=-1):
        """Newest frame with seq > after_seq, waiting for it (up to timeout_s of wall time). Returns (frame, seq, t_arrival)."""
        t_end = time.time() + self.timeout_s
        while True:
            with self._lock:
                if self._frame is not None and self._seq > after_seq:
                    return dict(self._frame), self._seq, self._t
            if self.error is not None:
                raise IntegrationUnavailable(f"telemetry stream failed: {self.error}")
            if time.time() > t_end:
                raise IntegrationUnavailable(f"the plugin sent no frame for {self.timeout_s}s (game paused, menu, or not in a map?)")
            time.sleep(0.001)

    def close(self):
        self._stop = True
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass


class VGamepadPad:
    """Virtual Xbox 360 pad through vgamepad (Windows; needs the ViGEmBus driver). Same calls as tmrl's control_gamepad."""

    def __init__(self):
        try:
            import vgamepad as vg  # type: ignore
        except Exception as e:
            raise IntegrationUnavailable("pip install vgamepad (Windows; installs the ViGEmBus driver) to send inputs to TM2020") from e
        self.p = vg.VX360Gamepad()

    def apply(self, stick_x: float, gas: float, brake: float):
        self.p.right_trigger_float(value_float=float(np.clip(gas, 0, 1)))
        self.p.left_trigger_float(value_float=float(np.clip(brake, 0, 1)))
        self.p.left_joystick_float(float(np.clip(stick_x, -1, 1)), 0.0)
        self.p.update()

    def tap(self, button: int, hold_s: float = 0.1, clock=None):
        clock = clock or RealClock()
        self.p.reset(); self.p.press_button(button=button); self.p.update()
        clock.sleep(hold_s)
        self.p.release_button(button=button); self.p.update()


@dataclass
class _Prev:
    t: float
    p: np.ndarray


class TM2020Game(GameInterface):
    """GameInterface over the TMRL grab-data stream. One `step` = one decision period of WALL time (`period_s`, default 50 ms,
    i.e. a 20 Hz policy). Overruns (the policy or the PC was too slow) are counted in telemetry.extra['overruns'] and logged."""
    capabilities = Capabilities(
        name="TM2020 via Openplanet 'TMRL grab data' plugin + vgamepad (UNVERIFIED)",
        telemetry=["position (Y-up)", "speed (raw, units undocumented)", "distance", "inputs echo", "finish flag", "gear", "rpm"],
        controls=["virtual Xbox 360 pad: analog steer (left stick X), gas (RT), brake (LT); restart = B"],
        deterministic=False, repeatable_reset=True, replay_or_ghost_access=False, checkpoint_events=False, verified=False,
        notes="Real time, no pause, no race clock in the stream: lap time is wall-clock from the assumed GO and must be checked "
              "against the in-game time. Offline/local only; never submit engine runs to leaderboards.")

    def __init__(self, client: GrabDataClient, pad=None, frame: GameFrame | None = None, period_s: float = 0.05,
                 countdown_s: float = 1.6, settle_s: float = 0.3, max_race_s: float = 180.0, fall_height: float | None = None,
                 steer_sign: float = -1.0, initial_heading: float | None = None, reset_button: int = BUTTON_B,
                 environment: str = "real", clock=None, go_detect: str = "motion", go_move_m: float = 0.05):
        self.c, self._pad, self.frame = client, pad, frame or GameFrame()
        self.period_s, self.countdown_s, self.settle_s = period_s, countdown_s, settle_s
        self.max_race_s, self.fall_height, self.steer_sign = max_race_s, fall_height, steer_sign
        self.initial_heading, self.reset_button, self.environment = initial_heading, reset_button, environment
        self.clock = clock or client.clock
        self.go_detect, self.go_move_m, self.go_source = go_detect, go_move_m, None
        self.passive = False             # True: a human drives (reset/step_passive never touch the virtual pad)
        self.period = int(round(period_s * 1000))     # ms, for run headers
        self.connected, self.t_go, self.seq, self.prev, self.heading = False, None, -1, None, None
        self.finished, self.t_finish, self.overruns, self.deadline, self.last_cmd = False, None, 0, None, (0.0, 0.0, 0.0)

    @property
    def pad(self):
        if self._pad is None:
            self._pad = VGamepadPad()
        return self._pad

    def _ground(self, fr):
        g = self.frame.ground([fr["x"], fr["y"], fr["z"]])
        return np.array([g[0], g[1], fr["y"]])

    def _telemetry(self, fr, t_arr, failed=False):
        p = self._ground(fr)
        t = t_arr - self.t_go
        vel = None
        if self.prev is not None and t_arr - self.prev.t > 1e-4:
            vel = (p - self.prev.p) / (t_arr - self.prev.t)
            if math.hypot(vel[0], vel[1]) > 2.0:
                self.heading = math.atan2(vel[1], vel[0])
        self.prev = _Prev(t_arr, p)
        return Telemetry(t=t, pos=p, vel=vel, heading=self.heading, airborne=None, gates_passed=None, finished=self.finished,
                         failed=failed, extra={"t_finish": self.t_finish, "t_source": "wall clock since GO (estimate)", "go_source": self.go_source,
                                               "raw": fr, "seq": self.seq, "overruns": self.overruns,
                                               "keys": ({"steer": None, "accelerate": None, "brake": None} if self.last_cmd[0] is None else
                                                        {"steer": self.last_cmd[0], "accelerate": self.last_cmd[1] > 0.5, "brake": self.last_cmd[2] > 0.5})})

    def reset(self, seed=None) -> Telemetry:
        """Restart (B), then find GO. go_detect='motion' (default): hold full gas through the countdown; GO is the arrival time
        of the last frame before the car first moves (no countdown-length assumption). Falls back to tap + countdown_s if the
        car has not moved after countdown_s + 3 s. go_detect='countdown': no gas during the countdown, GO = tap + countdown_s."""
        if not self.connected:
            self.c.connect(retry_s=30.0)
            self.connected = True
        if self.passive:
            return self._reset_passive()
        self.pad.apply(0.0, 0.0, 0.0)
        t_tap = self.clock.now()
        self.pad.tap(self.reset_button, 0.1, self.clock)
        self.clock.sleep(self.settle_s)
        fr, self.seq, t = self.c.latest(self.seq)
        t_end = self.clock.now() + 5.0
        while fr["finish"] > 0.5 and self.clock.now() < t_end:        # previous run's finish screen still showing
            fr, self.seq, t = self.c.latest(self.seq)
        self.finished, self.t_finish, self.overruns, self.prev, self.heading = False, None, 0, None, self.initial_heading
        self.go_source = "tap + countdown_s (assumed)"
        self.t_go = t_tap + self.countdown_s
        if self.go_detect == "motion":
            self.pad.apply(0.0, 1.0, 0.0)
            self.last_cmd = (0.0, 1.0, 0.0)
            p0, t_prev = np.array([fr["x"], fr["y"], fr["z"]]), t
            t_end = t_tap + self.countdown_s + 3.0
            while self.clock.now() < t_end:
                fr, self.seq, t = self.c.latest(self.seq)
                if np.linalg.norm(np.array([fr["x"], fr["y"], fr["z"]]) - p0) > self.go_move_m:
                    self.t_go, self.go_source = t_prev, "first motion under held gas"
                    break
                t_prev = t
        else:
            self.last_cmd = (0.0, 0.0, 0.0)
            self.clock.sleep(max(0.0, self.t_go - self.clock.now()))
            fr, self.seq, t = self.c.latest(self.seq)
        self.prev = _Prev(t, self._ground(fr)) if self.go_detect == "motion" else None
        tel = self._telemetry(fr, t)
        tel.extra["go_source"] = self.go_source
        self.deadline = self.clock.now()
        return tel

    def _reset_passive(self, wait_s=180.0):
        """A human drives (record a reference lap): the virtual pad is never touched. Waits for a run that is not on the finish
        screen and for the car's first motion; GO = the last frame before it moved."""
        self.finished, self.t_finish, self.overruns, self.prev, self.heading = False, None, 0, None, self.initial_heading
        self.last_cmd, self.go_source = (None, None, None), "first motion (human driving)"
        fr, self.seq, t = self.c.latest(self.seq)
        t_end = self.clock.now() + wait_s
        while fr["finish"] > 0.5 and self.clock.now() < t_end:
            fr, self.seq, t = self.c.latest(self.seq)
        p0, t_prev = np.array([fr["x"], fr["y"], fr["z"]]), t
        while self.clock.now() < t_end:
            fr, self.seq, t = self.c.latest(self.seq)
            p = np.array([fr["x"], fr["y"], fr["z"]])
            if np.linalg.norm(p - p0) > 3.0:          # a respawn/restart teleports: re-anchor instead of starting
                p0 = p
            elif np.linalg.norm(p - p0) > self.go_move_m:
                break
            t_prev = t
        else:
            raise IntegrationUnavailable("the car did not start moving: restart the run in the game and drive")
        self.t_go = t_prev
        self.prev = _Prev(t, self._ground(fr))
        tel = self._telemetry(fr, t)
        self.deadline = self.clock.now()
        return tel

    def step_passive(self) -> Telemetry:
        """Advance one period without sending inputs (a human drives)."""
        if self.t_go is None:
            raise RuntimeError("step_passive() before reset()")
        self.deadline += self.period_s
        wait = self.deadline - self.clock.now()
        if wait < 0:
            self.overruns += 1
            self.deadline = self.clock.now()
        self.clock.sleep(wait)
        fr, self.seq, t = self.c.latest(self.seq)
        if fr["finish"] > 0.5 and not self.finished:
            self.finished, self.t_finish = True, t - self.t_go
        failed = (t - self.t_go) > self.max_race_s or (self.fall_height is not None and fr["y"] < self.fall_height)
        return self._telemetry(fr, t, failed=failed and not self.finished)

    def step(self, controls: Controls) -> Telemetry:
        if self.t_go is None:
            raise RuntimeError("step() before reset()")
        stick = float(np.clip(controls.steer * self.steer_sign, -1, 1))
        self.last_cmd = (float(controls.steer), float(controls.gas), float(controls.brake))
        self.pad.apply(stick, controls.gas, controls.brake)
        self.deadline += self.period_s
        wait = self.deadline - self.clock.now()
        if wait < 0:
            self.overruns += 1
            self.deadline = self.clock.now()
        self.clock.sleep(wait)
        fr, self.seq, t = self.c.latest(self.seq)
        if fr["finish"] > 0.5 and not self.finished:
            self.finished, self.t_finish = True, t - self.t_go
        failed = (t - self.t_go) > self.max_race_s or (self.fall_height is not None and fr["y"] < self.fall_height)
        return self._telemetry(fr, t, failed=failed and not self.finished)

    def close(self):
        try:
            if self._pad is not None:
                self._pad.apply(0.0, 0.0, 0.0)
        finally:
            self.c.close()


def probe_frame_tm2020(game: TM2020Game, straight_s=2.0, turn_s=1.2) -> GameFrame:
    """Find whether the game's (X, Z) ground plane is mirrored relative to the engine's right-handed (x, y) plane.
    Drives straight, then steers LEFT (engine convention steer>0) and watches the heading of the finite-difference velocity:
    in the engine frame a left turn must increase the heading. Assumes the XInput convention stick +x = right (steer_sign=-1)
    and reports the game's own InputSteer echo so a wrong assumption is visible. Needs >= ~120 m of free flat road."""
    game.frame = GameFrame(mirror=False, forward="velocity", probed=False)
    tel = game.reset()
    n1, n2 = int(straight_s / game.period_s), int(turn_s / game.period_s)
    for _ in range(n1):
        tel = game.step(Controls(0.0, 1.0, 0.0))
    h0, sp = tel.heading, (None if tel.vel is None else float(np.hypot(tel.vel[0], tel.vel[1])))
    echo = []
    for _ in range(n2):
        tel = game.step(Controls(1.0, 1.0, 0.0))
        echo.append(tel.extra["raw"]["input_steer"])
    h1 = tel.heading
    ev = {"speed_before_turn": sp, "heading_before": h0, "heading_after": h1, "input_steer_echo_mean": float(np.mean(echo)) if echo else None}
    if h0 is None or h1 is None or sp is None or sp < 5.0:
        game.frame.evidence = ev
        return game.frame
    dh = (h1 - h0 + math.pi) % (2 * math.pi) - math.pi
    ev["heading_change"] = dh
    ok = abs(dh) > 0.15
    return GameFrame(mirror=bool(dh < 0), forward="velocity", probed=ok, evidence=ev)
