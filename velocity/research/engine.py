"""ResearchEngine: the autonomous loop that generates, schedules, executes and evaluates experiments (spec 6, 4.4, 5.5, 5.7).

One cycle:
  evaluate champion -> analyse the run -> generate specs from EVERY source -> schedule by expected value (skipping disproven
  questions) -> execute (serial or parallel workers) -> promote through the vault only on verified improvement ->
  re-rank the policy pool -> back up -> persist everything.
State lives entirely in the ResearchStore, so the engine can be stopped and restarted at any point."""
from __future__ import annotations
import os
import numpy as np
from ..sim import tracks
from ..sim.vehicle import VehicleParams
from ..track.route import Route
from ..control.line_policy import LineParamSpace
from ..learning.evaluate import Scenarios, RouteEvaluator, optimize_route
from .store import ResearchStore, environment_fingerprint
from .vault import ChampionVault
from .ranking import PolicyPool, PolicyEntry, Competition
from .generator import ExperimentGenerator
from .scheduler import ExperimentScheduler
from .runner import ExperimentRunner, make_ctx
from .runlog import record_run
from .mistakes import analyze
from .loop import ImprovementLoop


class ResearchEngine:
    def __init__(self, root, track="tech", vp: VehicleParams | None = None, truth: dict | None = None, generations=10, popsize=10, S=10, workers=1):
        self.track, self.vp, self.truth = track, vp or VehicleParams(), truth
        self.world = tracks.get(track)
        self.route = Route.intended(self.world)
        self.space = LineParamSpace(self.route)
        self.cfg = {"generations": generations, "popsize": popsize, "S": S, "workers": workers}
        self.store = ResearchStore(root, config={"track": track, "vehicle": self.vp.__dict__, **self.cfg, "environment": environment_fingerprint()})
        self.vault = ChampionVault(self.store.path("vault"))
        self.pool = PolicyPool(self.store, track)
        self.comp = Competition(self.world, self.route, self.vp, self.space, self.pool, store=self.store, S=S)

    # ---- state
    def champion(self):
        return self.vault.current(self.track)

    def bootstrap(self, generations=None, seed=0):
        """First champion from a plain search, validated with enough runs; also seeds the pool. Idempotent after restart."""
        if self.champion():
            return {"bootstrapped": False, "reason": "champion already exists"}
        g = generations or self.cfg["generations"] * 2
        z, f, hist, _, _ = optimize_route(self.world, self.route, self.vp, Scenarios.make(3, seed=seed + 1), generations=g, popsize=self.cfg["popsize"], seed=seed, space=self.space)
        res = RouteEvaluator(self.world, self.route, self.vp, self.space, Scenarios.make(max(self.cfg["S"], 12), seed=1000)).detailed(z)
        out = self.vault.try_promote(self.track, "bootstrap", z, res.time[0], self.route.name, splits=res.splits[0], history=hist,
                                     config={"vehicle": self.vp.__dict__, "space_K": self.space.K, **self.cfg, "scenario_seed": 1000})
        if out["promoted"] and "bootstrap" not in self.pool.entries:
            self.pool.add(PolicyEntry.single("bootstrap", z, self.route.length, origin="search"))
        return out

    def _ctx(self):
        ch = self.champion()
        pol = {k: v.__dict__ for k, v in self.pool.entries.items()}
        return make_ctx(self.track, self.vp, ch["z"], pol, self.truth, self.cfg["generations"], self.cfg["popsize"], self.cfg["S"], base_name=f"v{ch['version']}:{ch['name']}")

    def save_run_log(self, seed=500):
        """Persist the current champion's nominal run (downsampled) once per version: this is the data the dashboard plots."""
        ch = self.champion()
        rel = f"logs/{self.track}_champion_v{ch['version']}.json"
        if os.path.exists(self.store.path(rel)):
            return rel
        lg = record_run(self.world, self.route, self.space, np.array(ch["z"]), self.vp, Scenarios.make(1, seed=seed))
        k = 3
        self.store.save_json(rel, {"version": ch["version"], "name": ch["name"], "time": lg["time"], "dt": 0.02 * k,
                                   **{key: [round(float(v), 3) for v in lg[key][::k]] for key in ("t", "x", "y", "s", "speed", "steer", "brake", "gas")},
                                   "air": [bool(v) for v in lg["air"][::k]]})
        return rel

    # ---- one autonomous cycle
    def cycle(self, budget_k_rollouts=3.0, extra_specs=None, hypotheses=None, engine=None, seed=500, backup=True):
        ch = self.champion()
        if ch is None:
            raise RuntimeError("no champion: call bootstrap() first")
        z = np.array(ch["z"])
        scen = Scenarios.make(1, seed=seed)
        log = record_run(self.world, self.route, self.space, z, self.vp, scen)
        lap = log["time"]
        gen = ExperimentGenerator(lap, self.cfg["generations"], self.cfg["popsize"], self.cfg["S"])
        ref = ImprovementLoop(self.world, self.vp, self.store.kb, self.vault, self.route)._ref_speed()
        specs = gen.from_weak_sections(log, ref)
        if len(self.pool.entries) >= 2:
            self.comp.evaluate()
            specs += gen.from_policy_disagreement(self.comp, "bootstrap" if "bootstrap" in self.pool.entries else self.pool.names()[0])
        specs += gen.from_unusual_behavior(log)
        if hypotheses:
            specs += gen.from_alternative_trajectories(list(hypotheses.values()))
        specs += list(extra_specs or [])
        recs, _ = self.store.all_experiments()
        att = {}
        for r in recs:
            hid = r.get("spec", {}).get("params", {}).get("hypothesis_id")
            if hid and r.get("status") == "completed":
                att[hid] = att.get(hid, 0) + 1
        specs += gen.from_failed_shortcuts(self.store.kb, att)
        sched = ExperimentScheduler(recs)
        todo, skipped, spent = sched.plan(specs, budget_k_rollouts, lap)
        runner = ExperimentRunner(self.store, self._ctx(), engine=engine, hypotheses=hypotheses)
        done = []
        pure = [s for s in todo if s.kind in runner.PURE]
        impure = [s for s in todo if s.kind not in runner.PURE]
        if self.cfg["workers"] > 1 and pure:
            done += runner.run_parallel(pure, self.cfg["workers"])
        else:
            done += [runner.run(s) for s in pure]
        done += [runner.run(s) for s in impure]
        # promotion: only candidates whose own experiment produced a verified faster z, re-validated by the vault on fresh scenarios
        promos = []
        for rec in done:
            r = rec["result"]
            if rec["status"] == "completed" and r.get("verdict") == "A_faster" and r.get("z"):
                zc = np.array(r["z"])
                held = Scenarios.make(12, seed=seed + 4001)
                ev = RouteEvaluator(self.world, self.route, self.vp, self.space, held)
                rc, rb = ev.detailed(zc), ev.detailed(np.array(self._ctx()["base_z"]))
                out = self.vault.try_promote(self.track, f"{rec['spec']['kind']}-{rec['id']}", zc, rc.time[0], self.route.name, baseline_times=rb.time[0], splits=rc.splits[0],
                                             history=r.get("hist"), knowledge_ids=[], config={"experiment": rec["id"], **rec["config"]}, extra={"source_experiment": rec["id"]})
                promos.append({"experiment": rec["id"], **{k: out[k] for k in ("promoted", "decision", "reason")}})
                if out["promoted"]:
                    name = f"champion_v{out['version']}"
                    if name not in self.pool.entries:
                        self.pool.add(PolicyEntry.single(name, zc, self.route.length, origin="search", parents=[ch["name"]]))
        self.save_run_log()
        if len(self.pool.entries) >= 1:
            self.comp.evaluate(); self.comp.rank()
        bk = self.store.backup("cycle") if backup else None
        return {"lap_time": lap, "generated": len(specs), "scheduled": [(s.kind, s.source, round(s.score, 3)) for s in todo],
                "skipped": [(s.kind, s.source, why) for s, why in skipped], "completed": [(r["spec"]["kind"], r["status"], r["result"].get("verdict")) for r in done],
                "promotions": promos, "champion_version": self.champion()["version"], "backup": bk, "budget_used_k": spent}
