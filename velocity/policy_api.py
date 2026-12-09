"""One interface for every driving policy (line follower, v1 NN, v2 NN), so any of them can be evaluated on any GameInterface,
ranked on identical scenarios, and stored in / promoted through the ChampionVault.

What this does NOT do yet (honest): the autonomous research engine (research/engine.py, generator, transfer) still only proposes
experiments over line-follower parameter vectors; NN policies enter the vault and rankings through this module, not through
automatically generated experiments."""
from __future__ import annotations
import hashlib, os
from types import SimpleNamespace
from typing import Protocol, runtime_checkable
import numpy as np
from .interfaces import Controls, GameInterface
from .perception import VehicleState
from .track.route import Route


@runtime_checkable
class DrivingPolicy(Protocol):
    name: str
    kind: str

    def reset(self) -> None: ...
    def act(self, st: VehicleState) -> Controls: ...
    def describe(self) -> dict: ...


class NNPolicy:
    """Wraps a stored v1 or v2 network (load_any_policy) as a DrivingPolicy."""

    def __init__(self, path: str, route: Route, mu=None, hold=1, name=None):
        from .learning.nn2 import load_any_policy, make_controller
        self.path, self.policy = path, load_any_policy(path)
        self.kind = f"nn_{self.policy['kind']}"
        self.name = name or os.path.basename(os.path.dirname(os.path.abspath(path))) or "nn"
        self.ctl = make_controller(self.policy, route, mu=mu, hold=hold)
        self.sha256 = hashlib.sha256(open(path, "rb").read()).hexdigest()

    @property
    def theta(self):
        return self.policy["theta"]

    def reset(self):
        self.ctl.reset()

    def act(self, st):
        return self.ctl.act(st)

    def describe(self):
        spec = self.policy["spec"]
        return {"kind": self.kind, "path": self.path, "policy_sha256": self.sha256, "spec": spec.to_dict() if spec is not None else None,
                "environment_trained": self.policy["meta"].get("environment", "sim")}


class LineFollowerPolicy:
    """Single-car wrapper over the batched LinePolicy (needs the simulator World for its grip map)."""

    def __init__(self, world, route: Route, z=None, vp=None, name="line_follower"):
        from .control.line_policy import LinePolicy, LineParamSpace
        from .sim.vehicle import VehicleParams
        self.world, self.route, self.name, self.kind = world, route, name, "line_follower"
        self.space = LineParamSpace(route)
        self.z = self.space.default(g_scale=0.8) if z is None else np.asarray(z, float)
        self.pol = LinePolicy(world, route, vp or VehicleParams(), self.space)
        self.reset()

    def reset(self):
        self.pol.prepare(self.z[None], repeat=1)

    def act(self, st):
        s = SimpleNamespace(x=np.array([st.x]), y=np.array([st.y]), psi=np.array([st.psi]), u=np.array([st.u]), air=np.array([bool(st.air)]))
        a, g, b = self.pol.act(s)
        return Controls(float(a[0]), float(g[0]), float(b[0]))

    def describe(self):
        return {"kind": self.kind, "z": self.z.tolist()}

    @property
    def theta(self):
        return self.z


def evaluate(policy: DrivingPolicy, make_game, runs=8, max_seconds=120.0):
    """Completion times of `runs` attempts on fresh games from `make_game(i)` (scenario i). inf = DNF."""
    from .learning.nn_policy import rollout_on_game
    out = []
    for i in range(runs):
        g = make_game(i)
        r = rollout_on_game(g, policy, max_seconds=max_seconds)
        out.append(r["time"] if r["finished"] else float("inf"))
        g.close()
    return np.array(out)


def rank(times_by_policy: dict) -> list:
    """Rank by finish rate, then median, then spread (never by training reward)."""
    rows = []
    for name, t in times_by_policy.items():
        t = np.asarray(t, float); f = t[np.isfinite(t)]
        rows.append({"name": name, "finish_rate": float(np.isfinite(t).mean()), "median": float(np.median(t)) if len(f) else float("inf"),
                     "iqr": float(np.subtract(*np.percentile(f, [75, 25]))) if len(f) else float("inf"), "n": len(t)})
    return sorted(rows, key=lambda r: (-r["finish_rate"], r["median"], r["iqr"]))


def promote(vault, track: str, policy: DrivingPolicy, times, environment: str = "sim", baseline_times=None, **kw):
    """Store any policy through ChampionVault.try_promote (same statistical protection as line-follower champions).
    The policy's parameters go in the weights file; its kind/spec/checksum and the environment go in the record."""
    from .research.store import environment_fingerprint
    desc = policy.describe()
    prov = {"fingerprint": environment_fingerprint(), "environment": environment,
            "category": "offline_simulation" if environment in ("sim", "mock") else "tool_assisted_research"}
    return vault.try_promote(track, policy.name, np.asarray(policy.theta, float), list(map(float, times)), route_name=track,
                             config={"policy": desc}, provenance=prov, baseline_times=baseline_times, **kw)
