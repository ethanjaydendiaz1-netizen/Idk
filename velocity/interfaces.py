"""Stable contracts between subsystems. The AI engine only depends on these types."""
from __future__ import annotations
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
import numpy as np

TICK = 0.01  # Trackmania physics tick: 100 Hz (community-documented, verify per game version)


@dataclass(frozen=True)
class Controls:
    steer: float = 0.0  # [-1, 1]
    gas: float = 0.0    # [0, 1]
    brake: float = 0.0  # [0, 1]


@dataclass
class Telemetry:
    """Raw per-tick observation as a backend reports it. Missing fields stay None."""
    t: float
    pos: np.ndarray                 # (3,) x, y, z  (y-up games: adapter maps to x, y(ground), z(up))
    vel: np.ndarray | None = None   # (3,)
    heading: float | None = None    # yaw, rad
    yaw_rate: float | None = None
    airborne: bool | None = None
    surface: int | None = None
    gates_passed: int | None = None
    finished: bool = False
    failed: bool = False            # fell/respawned/timed out
    wall_contact: bool | None = None
    extra: dict = field(default_factory=dict)


@dataclass
class Capabilities:
    """What a backend can honestly do. Used by the integration report (phase 1.1)."""
    name: str
    telemetry: list[str]
    controls: list[str]
    deterministic: bool | None
    repeatable_reset: bool
    replay_or_ghost_access: bool
    checkpoint_events: bool
    verified: bool                  # True only if actually exercised against the real thing
    notes: str = ""


class GameInterface(ABC):
    """Anything that can be driven one tick at a time."""
    capabilities: Capabilities

    @abstractmethod
    def reset(self, seed: int | None = None) -> Telemetry: ...

    @abstractmethod
    def step(self, controls: Controls) -> Telemetry: ...

    def close(self) -> None:  # pragma: no cover
        pass
