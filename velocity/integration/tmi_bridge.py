"""TMInterface 2.x bridge: a JSON-lines TCP *server* that a user-supplied AngelScript plugin connects to.

The legacy pip `tminterface` client only works with TMInterface < 2.0.0, so for 2.x the control loop
lives in an AngelScript plugin. This module defines the wire protocol and the Python side; the plugin
must (a) send one telemetry JSON object per tick and (b) apply the controls JSON it receives.
STATUS: protocol side is unit-tested against a mock client; the AngelScript plugin is NOT included and
nothing here has been run against a real game.

  plugin -> engine : {"t": 1.23, "pos": [x,y,z], "vel": [vx,vy,vz], "heading": 0.1, "airborne": false,
                      "gates": 2, "finished": false}
  engine -> plugin : {"steer": -0.3, "gas": 1.0, "brake": 0.0}
"""
from __future__ import annotations
import json, socket
import numpy as np
from ..interfaces import GameInterface, Capabilities, Controls, Telemetry


def telemetry_from_json(d: dict) -> Telemetry:
    return Telemetry(t=float(d["t"]), pos=np.array(d["pos"], float), vel=None if d.get("vel") is None else np.array(d["vel"], float),
                     heading=d.get("heading"), yaw_rate=d.get("yaw_rate"), airborne=d.get("airborne"),
                     gates_passed=d.get("gates"), finished=bool(d.get("finished", False)), failed=bool(d.get("failed", False)))


class TMInterfaceBridge(GameInterface):
    capabilities = Capabilities(
        name="TMInterface 2.x AngelScript bridge (UNVERIFIED)", telemetry=["pos", "vel", "heading", "airborne", "gates", "finish (as exposed by plugin)"],
        controls=["steer/gas/brake as plugin input events"], deterministic=True, repeatable_reset=True, replay_or_ghost_access=True,
        checkpoint_events=True, verified=False,
        notes="TMNF/TMUF (and whichever other titles TMInterface supports - check its docs). TAS-class tooling: results are NOT eligible "
              "for human leaderboards. Plugin must be written/supplied by the user.")

    def __init__(self, host="127.0.0.1", port=8478):
        self.host, self.port = host, port
        self._srv = self._conn = self._file = None

    def listen(self, timeout=30.0):
        self._srv = socket.socket(); self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind((self.host, self.port)); self._srv.listen(1); self._srv.settimeout(timeout)
        self.port = self._srv.getsockname()[1]
        return self.port

    def accept(self):
        self._conn, _ = self._srv.accept()
        self._file = self._conn.makefile("rw")

    def reset(self, seed=None) -> Telemetry:
        return telemetry_from_json(json.loads(self._file.readline()))

    def step(self, c: Controls) -> Telemetry:
        self._file.write(json.dumps({"steer": c.steer, "gas": c.gas, "brake": c.brake}) + "\n"); self._file.flush()
        return telemetry_from_json(json.loads(self._file.readline()))

    def close(self):
        for o in (self._file, self._conn, self._srv):
            try:
                o and o.close()
            except Exception:
                pass
