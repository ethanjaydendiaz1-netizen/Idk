"""Two engine editions over one shared core: TrackMania Nations Forever and Trackmania 2020.

The games differ in ways that matter for learning, so each edition has its own defaults:

| | TMNF edition | TM2020 edition |
|---|---|---|
| connection | TMInterface 2.x + Linesight plugin | Openplanet 'TMRL grab data' plugin + virtual Xbox pad |
| time | game PAUSES while the engine decides; exact race time | REAL TIME: no pause; frames and inputs arrive late |
| actions | 4 keys (left/right/accelerate/brake) | analog stick + triggers |
| decision period | 20 ms (50 Hz) | 50 ms (20 Hz, tmrl's default step), sim dt 25 ms x hold 2 |
| latency randomisation | one-decision delay on 50% of scenarios | on 80% of scenarios (real-time jitter) |
| determinism / rewind | yes (enables open-loop segment optimisation in the game) | no (closed-loop policy only) |

Vehicle physics is NOT tuned per game: neither car has been measured. Both start from the same uncalibrated surrogate and
must be calibrated with `real-calibrate` in their own game. Changes are additive: plain `velocity` behaves as before.

Use: `velocity-tmnf <command>` / `velocity-tm2020 <command>`, or `velocity --edition tm2020 <command>`.
A standalone copy for one game: `velocity edition-export tm2020 <folder>` (the copy defaults to that edition).
"""
from __future__ import annotations
import os
from dataclasses import dataclass, asdict, field


@dataclass(frozen=True)
class Edition:
    key: str
    title: str
    game: str                     # backend for real-* commands
    port: int
    action_mode: str
    decision_dt: float
    sim_dt: float
    hold: int
    delay_p: float
    period_ms: int                # real-* decision period
    reverse: float = 8.0          # reverse-gear acceleration hypothesis (brake at standstill reverses in both games)
    recover: bool = True
    exact_rotation: bool = True
    deterministic: bool = False
    notes: str = ""
    policy: str = ""              # default trained policy of this edition (empty until trained)

    def learn2_defaults(self) -> dict:
        return {"mode": self.action_mode, "decision_dt": self.decision_dt, "sim_dt": self.sim_dt, "hold": self.hold,
                "delay_p": self.delay_p, "reverse": self.reverse, "recover": self.recover, "exact_rotation": self.exact_rotation}

    def to_dict(self):
        return asdict(self)


EDITIONS = {
    "tmnf": Edition("tmnf", "Project Velocity - TrackMania Nations Forever edition", "tmnf", 8478, "digital", 0.02, 0.02, 1, 0.5, 20,
                    deterministic=True, notes="TMInterface pauses the game each step: exact times, rewind, open-loop optimisation possible.",
                    policy="runs/editions/tmnf/policy_v2.json"),   # v2: pop 384 + wide walls, sim-confirmed; v1 kept as policy.json
    "tm2020": Edition("tm2020", "Project Velocity - Trackmania 2020 edition", "tm2020", 9000, "analog", 0.05, 0.025, 2, 0.8, 50,
                      deterministic=False, notes="Real time through Openplanet + vgamepad: wall-clock lap estimates, latency, no rewind.",
                      policy="runs/editions/tm2020/policy_v3.json"),   # v3: pop 384 + wide walls, 300 gens, sim-confirmed; v1 kept as policy.json
}

_DEFAULT_FILE = os.path.join(os.path.dirname(__file__), "EDITION")


def default_edition() -> str | None:
    """VELOCITY_EDITION environment variable, else the EDITION file an exported copy carries, else None (classic CLI)."""
    e = os.environ.get("VELOCITY_EDITION")
    if not e and os.path.exists(_DEFAULT_FILE):
        e = open(_DEFAULT_FILE).read().strip()
    if e and e not in EDITIONS:
        raise ValueError(f"unknown edition {e!r}; choose from {sorted(EDITIONS)}")
    return e or None


def get(key: str) -> Edition:
    return EDITIONS[key]


def export(key: str, dest: str, src_root: str | None = None) -> str:
    """Standalone copy of the engine for one game: code, tests, docs, pyproject, plus that edition's trained policy if present.
    The copy's CLI defaults to the edition. Returns the destination path."""
    import shutil, json
    ed = EDITIONS[key]
    root = src_root or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if os.path.exists(dest) and os.listdir(dest):
        raise FileExistsError(f"{dest} exists and is not empty")
    os.makedirs(dest, exist_ok=True)
    ign = shutil.ignore_patterns("__pycache__", "*.pyc", ".pytest_cache", "EDITION")
    for d in ("velocity", "tests", "docs", "scripts"):
        if os.path.isdir(os.path.join(root, d)):
            shutil.copytree(os.path.join(root, d), os.path.join(dest, d), ignore=ign)
    for f in ("pyproject.toml", "README.md", "STATUS.md", ".gitignore"):
        if os.path.exists(os.path.join(root, f)):
            shutil.copy2(os.path.join(root, f), os.path.join(dest, f))
    open(os.path.join(dest, "velocity", "EDITION"), "w", encoding="utf-8").write(key + "\n")
    if ed.policy and os.path.exists(os.path.join(root, ed.policy)):
        os.makedirs(os.path.dirname(os.path.join(dest, ed.policy)), exist_ok=True)
        shutil.copy2(os.path.join(root, ed.policy), os.path.join(dest, ed.policy))
    json.dump(ed.to_dict(), open(os.path.join(dest, "EDITION.json"), "w", encoding="utf-8"), indent=1)
    return dest


def main_tmnf(argv=None):
    os.environ["VELOCITY_EDITION"] = "tmnf"
    from .cli import main
    main(argv)


def main_tm2020(argv=None):
    os.environ["VELOCITY_EDITION"] = "tm2020"
    from .cli import main
    main(argv)
