"""Champion registry: the best-known policy cannot be replaced without a verified improvement.
Every promoted version is kept (champion_v001.json, ...); the 'current' pointer is the only mutable thing."""
from __future__ import annotations
import json, os, time
import numpy as np
from .stats import compare


class ChampionRegistry:
    def __init__(self, root: str):
        self.root = root
        os.makedirs(root, exist_ok=True)

    def _versions(self, track):
        return sorted(f for f in os.listdir(self.root) if f.startswith(f"{track}__champion_v") and f.endswith(".json"))

    def current(self, track):
        v = self._versions(track)
        if not v:
            return None
        with open(os.path.join(self.root, v[-1])) as f:
            return json.load(f)

    def try_promote(self, track, name, z, times, route_name, extra=None, baseline_times=None, **cmp_kw):
        """Promote only if the candidate is statistically and practically faster than the current champion
        under identical conditions (times are per-scenario completion times; inf = DNF)."""
        cur = self.current(track)
        if cur is None:
            ok, reason, p = np.isfinite(times).mean() >= 0.8, "first champion (needs >=80% finish rate)", None
        else:
            # baseline_times must come from re-running the champion under the SAME scenarios as the candidate
            c = compare(times, cur["times"] if baseline_times is None else baseline_times, **cmp_kw)
            ok, reason, p = c.verdict == "A_faster", c.reason, c.p_value
        if not ok:
            return {"promoted": False, "reason": reason}
        n = len(self._versions(track)) + 1
        rec = {"track": track, "version": n, "name": name, "z": list(map(float, z)), "times": [float(t) for t in times],
               "route": route_name, "ts": time.time(), "p_vs_previous": p, "extra": extra or {}}
        with open(os.path.join(self.root, f"{track}__champion_v{n:03d}.json"), "x", encoding="utf-8") as f:   # 'x': never overwrite
            json.dump(rec, f, indent=1)
        return {"promoted": True, "version": n, "reason": reason}

    def history(self, track):
        out = []
        for v in self._versions(track):
            with open(os.path.join(self.root, v)) as f:
                r = json.load(f); out.append((r["version"], r["name"], float(np.median(r["times"]))))
        return out
