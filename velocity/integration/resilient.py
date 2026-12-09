"""Error handling for real backends (spec 7.3): disconnections, failed resets, missing telemetry, invalid observations.
Failures are turned into explicit `failed` telemetry (so the experiment is recorded as failed) instead of crashing the engine or
silently feeding garbage to the controller. Stale-observation substitution is bounded and always marked."""
from __future__ import annotations
import time
import numpy as np
from ..interfaces import GameInterface, Controls, Telemetry, Capabilities


class GameLost(RuntimeError):
    pass


def validate(t) -> str | None:
    """Return a reason if the telemetry is unusable, else None."""
    if t is None:
        return "missing telemetry"
    try:
        pos = np.asarray(t.pos, float)
        if pos.shape != (3,) or not np.isfinite(pos).all():
            return "invalid position"
        if t.vel is not None and not np.isfinite(np.asarray(t.vel, float)).all():
            return "invalid velocity"
        if t.heading is not None and not np.isfinite(float(t.heading)):
            return "invalid heading"
        if not np.isfinite(float(t.t)):
            return "invalid time"
    except Exception:
        return "malformed telemetry"
    return None


class ResilientGame(GameInterface):
    def __init__(self, inner: GameInterface | None = None, factory=None, max_retries=3, backoff=0.05, max_stale=5, sleep=time.sleep):
        assert inner is not None or factory is not None
        self.factory, self.inner = factory, inner or factory()
        self.max_retries, self.backoff, self.max_stale, self._sleep = max_retries, backoff, max_stale, sleep
        self.capabilities = self.inner.capabilities
        self.stats = {"reset_retries": 0, "step_errors": 0, "stale_substitutions": 0, "invalid_observations": 0, "reconnects": 0}
        self._last, self._stale, self._dead = None, 0, False

    def _reconnect(self):
        if self.factory is None:
            return False
        try:
            self.inner.close()
        except Exception:
            pass
        self.inner = self.factory(); self.stats["reconnects"] += 1
        return True

    def reset(self, seed=None) -> Telemetry:
        last_err = None
        for attempt in range(self.max_retries + 1):
            try:
                t = self.inner.reset(seed)
                why = validate(t)
                if why is None:
                    self._last, self._stale, self._dead = t, 0, False
                    return t
                last_err = why
            except Exception as e:
                last_err = repr(e)
            self.stats["reset_retries"] += 1
            self._sleep(self.backoff * (2 ** attempt))
            self._reconnect()
        raise GameLost(f"reset failed after {self.max_retries + 1} attempts: {last_err}")

    def _failed(self, reason):
        base = self._last
        pos = np.zeros(3) if base is None else base.pos
        return Telemetry(t=0.0 if base is None else base.t, pos=pos, failed=True, extra={"failure": reason, "stale_ticks": self._stale})

    def step(self, c: Controls) -> Telemetry:
        if self._dead:
            raise GameLost("game is disconnected; call reset() to start a new run")
        try:
            t = self.inner.step(c)
        except Exception as e:                 # disconnection mid-run: the run is lost, the engine is not
            self.stats["step_errors"] += 1
            self._dead = True
            return self._failed(f"disconnected: {e!r}")
        why = validate(t)
        if why is None:
            self._last, self._stale = t, 0
            return t
        self.stats["invalid_observations"] += 1
        self._stale += 1
        if self._stale > self.max_stale or self._last is None:
            self._dead = True
            return self._failed(f"{why} for {self._stale} consecutive ticks")
        self.stats["stale_substitutions"] += 1
        s = self._last
        return Telemetry(t=s.t, pos=s.pos, vel=s.vel, heading=s.heading, yaw_rate=s.yaw_rate, airborne=s.airborne, surface=s.surface,
                         gates_passed=s.gates_passed, finished=False, extra={"stale": self._stale, "reason": why})

    def close(self):
        try:
            self.inner.close()
        except Exception:
            pass
