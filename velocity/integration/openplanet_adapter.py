"""TM2020 adapter skeleton (Openplanet telemetry plugin + virtual gamepad).

STATUS: NOT VERIFIED. It has never been run against Trackmania in this project. It exists so the
engine has a concrete, honest place to plug a real backend. The telemetry wire format of whichever
plugin you use must be mapped in `parse`; nothing here guesses it.
"""
from __future__ import annotations
import json, socket
import numpy as np
from ..interfaces import GameInterface, Capabilities, Controls, Telemetry
from .base import IntegrationUnavailable


class OpenplanetAdapter(GameInterface):
    capabilities = Capabilities(
        name="TM2020 via Openplanet plugin + virtual gamepad (UNVERIFIED)",
        telemetry=["whatever the chosen plugin streams (typically pos, vel, orientation, gear, rpm, checkpoint/finish)"],
        controls=["virtual gamepad axes/buttons (vgamepad) - not exact digital-key timing"], deterministic=None,
        repeatable_reset=False, replay_or_ghost_access=False, checkpoint_events=True, verified=False,
        notes="Real-time (wall-clock) stepping: cannot be run faster than the game and is subject to scheduling jitter. "
              "Use tmrl/TrackmaniaRL's rtgym-style pacing for training. Must run on the Windows host.")

    def __init__(self, host="127.0.0.1", port=9000, parse=None, gamepad=None):
        self.host, self.port, self.parse, self._pad, self._sock = host, port, parse, gamepad, None

    def reset(self, seed=None) -> Telemetry:
        try:
            self._sock = socket.create_connection((self.host, self.port), timeout=2.0)
        except OSError as e:
            raise IntegrationUnavailable(f"No telemetry source at {self.host}:{self.port} ({e}). Start Trackmania with the plugin first.") from e
        if self.parse is None:
            raise IntegrationUnavailable("Provide `parse(bytes)->Telemetry` matching your plugin's wire format.")
        return self._read()

    def _read(self) -> Telemetry:
        data = self._sock.recv(65536)
        return self.parse(data)

    def step(self, c: Controls) -> Telemetry:
        if self._pad is None:
            try:
                import vgamepad as vg  # type: ignore
                self._pad = vg.VX360Gamepad()
            except Exception as e:
                raise IntegrationUnavailable("vgamepad (Windows) is required to deliver controls.") from e
        self._pad.left_joystick_float(x_value_float=float(c.steer), y_value_float=0.0)
        self._pad.right_trigger_float(float(c.gas)); self._pad.left_trigger_float(float(c.brake)); self._pad.update()
        return self._read()
