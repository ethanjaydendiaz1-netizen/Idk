"""Experiment execution: reproducible, transactional, parallel-capable (spec 6.3, 6.4, 7.3).

`execute()` is a PURE top-level function (no store, no globals): the same (spec, seeds, ctx) always yields the same result, it can run
in a worker process, and it can be re-run later to verify an old experiment. Persistence happens in the parent process only:
knowledge-base changes are applied inside one SQLite transaction, so an experiment that fails half-way leaves the knowledge base
and champion untouched (the failure itself is recorded as an 'errored' experiment record)."""
from __future__ import annotations
import hashlib, multiprocessing as mp, os, time, traceback
from concurrent.futures import ProcessPoolExecutor
from contextlib import contextmanager
from dataclasses import asdict
import numpy as np
from ..sim import tracks
from ..sim.vehicle import VehicleParams
from ..track.route import Route
from ..control.line_policy import LineParamSpace
from ..learning.evaluate import RouteEvaluator, Scenarios, optimize_masked
from .stats import compare
from .store import environment_fingerprint
from .ranking import PolicyEntry, PolicyPool, Competition
from .transfer import evaluate_transfer
from .runlog import record_run
from dataclasses import asdict as _asdict


def make_ctx(track, vp: VehicleParams, base_z, policies=None, truth=None, generations=12, popsize=10, S=10, aw=0.15, base_name="champion"):
    return {"track": track, "vp": _asdict(vp), "base_z": [float(x) for x in base_z], "base_name": base_name, "policies": policies or {}, "truth": truth,
            "cfg": {"generations": generations, "popsize": popsize, "S": S, "aw": aw, "train": 3}}


def derive_seeds(family: str, attempt: int) -> dict:
    h = int(hashlib.sha1(f"{family}:{attempt}".encode()).hexdigest()[:8], 16) % 100000
    return {"cma": h, "train": h + 7, "eval": h + 31, "attempt": attempt}


def _build(ctx):
    world = tracks.get(ctx["track"]); vp = VehicleParams(**ctx["vp"]); route = Route.intended(world)
    return world, vp, route, LineParamSpace(route)


# ------------------------------------------------------------------------- pure executors
def _section_reopt(spec, seeds, ctx):
    world, vp, route, space = _build(ctx); cfg = ctx["cfg"]
    s0, s1 = spec["params"]["section"]; margin = spec["params"].get("margin", 30.0)
    kpos = route.s[np.minimum(np.linspace(0, route.M - 1, space.K).astype(int), route.M - 1)]
    free = np.zeros(space.D, bool)
    free[: space.K] = (kpos >= s0 - margin) & (kpos <= s1 + margin)
    free[space.K:] = True
    base = np.array(ctx["base_z"])
    train, ev_s = Scenarios.make(cfg["train"], seed=seeds["train"]), Scenarios.make(cfg["S"], seed=seeds["eval"])
    gens = spec["params"].get("generations", cfg["generations"])
    zc, f, hist, _ = optimize_masked(world, route, vp, train, base, free, gens, cfg["popsize"], seed=seeds["cma"], airtime_weight=cfg["aw"], space=space)
    ev = RouteEvaluator(world, route, vp, space, ev_s, airtime_weight=cfg["aw"])
    t_c, t_b = ev.detailed(zc).time[0], ev.detailed(base).time[0]
    c = compare(t_c, t_b, min_n=min(8, cfg["S"]))
    return {"verdict": c.verdict, "gain_s": c.median_gain, "p": c.p_value, "times_candidate": [float(x) for x in t_c],
            "times_baseline": [float(x) for x in t_b], "z": [float(x) for x in zc], "hist": hist,
            "rollouts": gens * cfg["popsize"] * cfg["train"] + 2 * cfg["S"],
            "kb": [{"kind": "driving", "title": f"Re-optimise line s={s0:.0f}-{s1:.0f}", "claim": f"Re-optimising the line/speed parameters near s={s0:.0f}-{s1:.0f} reduces lap time.",
                    "supports": c.verdict == "A_faster", "summary": c.reason, "metrics": {"gain_s": c.median_gain, "p": c.p_value, "cause": spec["params"].get("cause")}}]}


def _transplant(spec, seeds, ctx):
    world, vp, route, space = _build(ctx); cfg = ctx["cfg"]
    comp = Competition(world, route, vp, space, PolicyPool(), S=cfg["S"])
    P = {k: PolicyEntry(**v) for k, v in ctx["policies"].items()}
    p = spec["params"]
    out = evaluate_transfer(comp, P[p["recipient"]], P[p["donor"]], p["section"][0], p["section"][1], held_seed=seeds["eval"], S=cfg["S"])
    helps = out["verdict"] == "helps"
    return {"verdict": out["verdict"], "gain_s": out["gain_s"], "p": out["p"], "times_candidate": out["times_candidate"], "times_baseline": out["times_recipient"],
            "z": None, "hist": [], "rollouts": 2 * cfg["S"],
            "kb": [{"kind": "policy", "title": f"Transfer {p['donor']}->{p['recipient']} on s=[{p['section'][0]:.0f},{p['section'][1]:.0f})",
                    "claim": f"Using {p['donor']}'s controller on this section improves {p['recipient']}.", "supports": helps,
                    "summary": f"{out['verdict']}: {out['gain_s']:+.3f}s (p={out['p']:.3f})", "metrics": {k: out[k] for k in ('gain_s', 'p', 'verdict')}}]}


def _anomaly_probe(spec, seeds, ctx):
    world, vp, route, space = _build(ctx); p = spec["params"]; n = 8
    scen = Scenarios.make(n, seed=seeds["eval"]); z = np.array(ctx["base_z"]); hits = 0
    for i in range(n):
        lg = record_run(world, route, space, z, vp, scen, index=i)
        m = (lg["s"] >= p["s0"]) & (lg["s"] <= p["s1"])
        if m.any():
            if p["predicate"] == "slide":
                hits += int(np.abs(lg["w"][m]).max() > p["thr"])
            else:
                sp_ = lg["speed"][m]; k = 10
                hits += int(len(sp_) > k and (sp_[:-k] - sp_[k:]).max() > p["thr"])
    frac = hits / n
    return {"verdict": "reproducible" if frac >= 0.75 else "not_reproducible", "gain_s": 0.0, "p": None, "times_candidate": [], "times_baseline": [],
            "z": None, "hist": [], "rollouts": n, "reproduced_fraction": frac,
            "kb": [{"kind": "physics", "title": f"Anomaly '{p['predicate']}' at s={p['s0']:.0f}-{p['s1']:.0f}", "claim": f"The {p['predicate']} anomaly in this window is reproducible, not noise.",
                    "supports": frac >= 0.75, "summary": f"reproduced in {hits}/{n} scenarios", "metrics": {"fraction": frac}}]}


def _calibration(spec, seeds, ctx):
    if not ctx.get("truth"):
        return {"verdict": "skipped", "reason": "no real backend or hidden-truth simulator available for calibration protocols", "gain_s": 0.0, "p": None,
                "times_candidate": [], "times_baseline": [], "z": None, "hist": [], "rollouts": 0, "kb": []}
    from ..integration.sim_adapter import SimGame
    from ..physics.calibration import run_protocols, fit, open_world
    vp = VehicleParams(**ctx["vp"])
    names = tuple(VehicleParams.CALIBRATABLE) if spec["params"]["names"] == "all" else tuple(spec["params"]["names"])
    logs = run_protocols(SimGame(open_world(), VehicleParams(**ctx["truth"]), dt=0.01, t_max=30))
    cal = fit(logs, vp, names=names, generations=30, seed=seeds["cma"])
    ok = cal.loss_after < 0.5 * cal.loss_before
    return {"verdict": "fitted" if ok else "no_change", "gain_s": 0.0, "p": None, "times_candidate": [], "times_baseline": [], "z": None, "hist": [],
            "rollouts": len(logs), "loss_before": cal.loss_before, "loss_after": cal.loss_after, "fitted": {n: getattr(cal.params, n) for n in names},
            "kb": [{"kind": "physics", "title": f"Calibrate {','.join(names)}", "claim": f"Parameters {list(names)} can be identified from the standard protocols.",
                    "supports": ok, "summary": f"loss {cal.loss_before:.4f} -> {cal.loss_after:.4f}", "metrics": {"sensitivity": cal.sensitivity}}]}


EXECUTORS = {"section_reopt": _section_reopt, "transplant": _transplant, "anomaly_probe": _anomaly_probe, "calibration": _calibration}


def execute(spec: dict, seeds: dict, ctx: dict) -> dict:
    return EXECUTORS[spec["kind"]](spec, seeds, ctx)


def _worker(args):
    spec, seeds, ctx = args
    t0, c0 = time.perf_counter(), time.process_time()
    try:
        return {"ok": True, "result": execute(spec, seeds, ctx), "wall": time.perf_counter() - t0, "cpu": time.process_time() - c0}
    except Exception as e:
        return {"ok": False, "error": repr(e), "trace": traceback.format_exc(limit=3), "wall": time.perf_counter() - t0, "cpu": time.process_time() - c0}


# ------------------------------------------------------------------------- runner
class ExperimentRunner:
    PURE = tuple(EXECUTORS)

    def __init__(self, store, ctx: dict, engine=None, hypotheses=None):
        self.store, self.ctx, self.engine, self.hyps = store, ctx, engine, hypotheses or {}
        self.n_instances = 1

    def _attempt(self, spec):
        recs, _ = self.store.all_experiments()
        return sum(1 for r in recs if r.get("spec", {}).get("family") == spec.family and r.get("status") in ("completed", "errored"))

    def _record(self, spec, seeds, status, res, wall, cpu, policy_version):
        res = dict(res or {})
        kbev = res.pop("kb", [])
        rec = {"id": f"exp-{hashlib.sha1(f'{spec.family}{seeds}{time.time()}'.encode()).hexdigest()[:10]}", "status": status, "spec": spec.to_dict(), "seeds": seeds,
               "policy_version": policy_version, "track": self.ctx["track"], "config": {"vehicle": self.ctx["vp"], **self.ctx["cfg"]}, "base_z": self.ctx["base_z"],
               "env_version": environment_fingerprint(), "category": "offline_simulation",
               "assistance": ["engine-generated inputs", "CMA-ES search"], "duration_s": wall, "cpu_s": cpu, "created": time.time(), "result": res, "n_kb_events": len(kbev)}
        return rec, kbev

    def _write_kb(self, spec, rec, events):
        kb = self.store.kb
        for ev in events:
            eid = kb.add(ev["kind"], ev["title"], ev["claim"], "sim", self.ctx["track"], {"experiment": rec["id"], "family": spec.family})
            kb.add_evidence(eid, rec["id"], ev["supports"], ev["summary"], ev.get("metrics"))
            if not ev["supports"] and ev["kind"] == "driving":
                kb.record_failure(f"No verified gain: {ev['title']}", ev["summary"], rec["id"], self.ctx["track"])

    def run(self, spec) -> dict:
        attempt = self._attempt(spec)
        seeds = derive_seeds(spec.family, attempt)
        t0, c0 = time.perf_counter(), time.process_time()
        status, res = "completed", {}
        events: list = []
        self.store.save_json("logs/active.json", {"objective": spec.objective, "kind": spec.kind, "family": spec.family, "started": time.time(), "pid": os.getpid()})
        try:
            with self.store.kb.transaction():
                if spec.kind == "hypothesis":
                    res = self._hypothesis(spec, seeds)
                else:
                    res = execute(spec.to_dict(), seeds, self.ctx)
                rec, events = self._record(spec, seeds, status, res, time.perf_counter() - t0, time.process_time() - c0, self.ctx.get("base_name"))
                self._write_kb(spec, rec, events)
        except Exception as e:                    # KB transaction already rolled back: nothing half-written
            status = "errored"
            res = {"error": repr(e), "trace": traceback.format_exc(limit=4), "verdict": "error"}
            rec, events = self._record(spec, seeds, status, res, time.perf_counter() - t0, time.process_time() - c0, self.ctx.get("base_name"))
        self.store.log_experiment(rec)
        self.store.log_compute(rec["id"], rec["result"].get("rollouts", 0), rec["duration_s"], rec["cpu_s"], kind=spec.kind, status=status)
        try:
            os.remove(self.store.path("logs", "active.json"))
        except OSError:
            pass
        return rec

    def run_parallel(self, specs, workers=2) -> list:
        """Independent simulation workers (separate processes, no shared state). Only pure experiment kinds; persistence is single-writer."""
        pure = [s for s in specs if s.kind in self.PURE]
        jobs, metas = [], []
        for s in pure:
            seeds = derive_seeds(s.family, self._attempt(s))
            jobs.append((s.to_dict(), seeds, self.ctx)); metas.append((s, seeds))
        with ProcessPoolExecutor(max_workers=workers, mp_context=mp.get_context("spawn")) as ex:      # same start method on Linux, macOS and Windows
            outs = list(ex.map(_worker, jobs))
        recs = []
        for (s, seeds), o in zip(metas, outs):
            status = "completed" if o["ok"] else "errored"
            res = o["result"] if o["ok"] else {"error": o["error"], "trace": o.get("trace"), "verdict": "error"}
            rec, events = self._record(s, seeds, status, res, o["wall"], o["cpu"], self.ctx.get("base_name"))
            try:
                with self.store.kb.transaction():
                    if status == "completed":
                        self._write_kb(s, rec, events)
            except Exception as e:
                rec["status"] = "errored"; rec["result"] = {"error": repr(e), "verdict": "error"}
            self.store.log_experiment(rec)
            self.store.log_compute(rec["id"], rec["result"].get("rollouts", 0), rec["duration_s"], rec["cpu_s"], kind=s.kind, status=rec["status"], parallel=True)
            recs.append(rec)
        return recs

    def _hypothesis(self, spec, seeds):
        h = self.hyps[spec.params["hypothesis_id"]]
        world, vp, route, space = _build(self.ctx); cfg = self.ctx["cfg"]
        base = np.array(self.ctx["base_z"])
        ev = RouteEvaluator(world, route, vp, space, Scenarios.make(cfg["S"], seed=seeds["eval"]), airtime_weight=cfg["aw"])
        r0 = ev.detailed(base)
        baseline = {"times": r0.time[0], "air": float(r0.air.mean())}
        gens = spec.params.get("generations", cfg["generations"])
        r = self.engine.test(h, baseline, generations=gens, popsize=cfg["popsize"], seed=seeds["cma"],
                             confirm_seeds=(seeds["eval"] + 1, seeds["eval"] + 2, seeds["eval"] + 3), S_confirm=cfg["S"])
        return {"verdict": r["verdict"], "gain_s": r["gain_s"], "p": r["p"], "times_candidate": r["times"], "times_baseline": [float(x) for x in baseline["times"]],
                "z": [float(x) for x in r["z"]], "hist": r["hist"], "rollouts": gens * cfg["popsize"] * 3 + 3 * cfg["S"] + cfg["S"], "flags": r["flags"],
                "airtime_policy": r["airtime_policy"], "kb": []}

    def verify(self, exp_id: str) -> dict:
        """Independently repeat a stored experiment from its recorded spec, seeds, configuration and starting policy."""
        recs, _ = self.store.all_experiments()
        rec = next((r for r in recs if r.get("id") == exp_id), None)
        if rec is None:
            return {"verified": False, "reason": "unknown experiment"}
        if rec["spec"]["kind"] not in self.PURE:
            return {"verified": False, "reason": f"kind '{rec['spec']['kind']}' is not re-executable in pure mode"}
        ctx = {"track": rec["track"], "vp": rec["config"]["vehicle"], "base_z": rec["base_z"], "policies": self.ctx.get("policies", {}), "truth": self.ctx.get("truth"),
               "cfg": {k: rec["config"][k] for k in ("generations", "popsize", "S", "aw", "train")}}
        again = execute(rec["spec"], rec["seeds"], ctx)
        a, b = np.array(rec["result"].get("times_candidate", []), float), np.array(again.get("times_candidate", []), float)
        same = a.shape == b.shape and (a.size == 0 or bool(np.array_equal(a, b)))
        out = {"verifies": exp_id, "identical": same, "max_abs_diff": float(np.max(np.abs(a - b))) if a.size and a.shape == b.shape else None,
               "env_original": rec["env_version"], "env_now": environment_fingerprint(), "ts": time.time(), "status": "verification"}
        self.store.log_experiment(out)
        return out


# ------------------------------------------------------------------------- real-game safety
class InstanceBusy(RuntimeError):
    pass


class GameInstancePool:
    """Each experiment must hold an exclusive, independent game instance. One shared instance can never run two experiments."""

    def __init__(self, instances):
        self._free, self._all = list(instances), list(instances)

    @property
    def max_parallel(self):
        return len(self._all)

    @contextmanager
    def acquire(self):
        if not self._free:
            raise InstanceBusy("no free independent game instance; refusing to share one instance between experiments")
        inst = self._free.pop()
        try:
            yield inst
        finally:
            self._free.append(inst)
