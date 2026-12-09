"""Honest benchmark for learned policies (surrogate simulator only).

Protocol:
  * TEST tracks are procedural v2 seeds from SEED_RANGES['test'] (never used for training or model selection) + optional built-ins.
  * Every method runs the SAME scenarios (start jitter) under the SAME conditions:
      nominal      the default simulator
      perturbed    vehicle parameters and grip scaled per run (calibration error stand-in); planners keep nominal parameters
      strict_wall  wall friction 0.5 instead of the lenient 0.1: shows how much time came from scraping walls
      harsh_wall   wall friction 0.9 and 30% bounce (pessimistic)
      latency      every action arrives one decision (20 ms) late
  * Baselines: hand-built line follower untuned, and CMA-ES-TUNED ON EACH TEST TRACK with a real budget (privileged: it optimises
    on the test track itself; the better of tuned/untuned is chosen on separate training scenarios), plus the old v1 network.
    `*_keys` rows quantise the line follower's output to TMNF keys (what it would have to do on the Linesight route).
  * Per-track median completion time; DNF = inf. Paired differences vs each baseline with a bootstrap 95% CI over tracks.
Nothing here is real-game evidence."""
from __future__ import annotations
import json, os, time
from dataclasses import replace
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..control.line_policy import LinePolicy, LineParamSpace
from .evaluate import Scenarios, RouteEvaluator, optimize_route
from .nn2 import quantise, to_controls2
from .nn_train2 import rollout_batch, track_for, SEED_RANGES, DR_VEHICLE

CONDITIONS = ("nominal", "perturbed", "strict_wall", "harsh_wall", "latency")


def make_condition(name, S, seed=4242):
    rng = np.random.default_rng(seed)
    c = {"vp": {}, "mu_scale": np.ones(S), "wall_fric": None, "delay": np.zeros(S, bool), "fdr": None}
    if name == "perturbed":
        c["vp"] = {k: rng.uniform(lo, hi, S) for k, (lo, hi) in DR_VEHICLE.items()}
        c["mu_scale"] = rng.uniform(0.9, 1.1, S)
    elif name == "strict_wall":
        c["wall_fric"] = np.full(S, 0.5)
    elif name == "harsh_wall":
        c["wall_fric"], c["wall_e"] = np.full(S, 0.9), np.full(S, 0.3)
    elif name == "latency":
        c["delay"] = np.ones(S, bool)
    elif name != "nominal":
        raise ValueError(name)
    return c


def line_rollout(key, z, scen, cond, vp=None, digital=False, dt=0.02, t_max=90.0):
    """Line follower (planned with NOMINAL parameters) driven under a condition. Returns times (S,), hits (S,)."""
    vp = vp or VehicleParams()
    w, r, _ = track_for(key)
    S = len(scen)
    sp = LineParamSpace(r)
    pol = LinePolicy(w, r, vp, sp).prepare(np.atleast_2d(z), repeat=S)
    ov = {k: getattr(vp, k) * v for k, v in cond["vp"].items()}
    if cond["wall_fric"] is not None:
        ov["wall_fric"] = cond["wall_fric"]
    if cond.get("wall_e") is not None:
        ov["wall_e"] = cond["wall_e"]
    sim = BatchSim(w, replace(vp, **ov), S, dt, t_max)
    if not np.all(cond["mu_scale"] == 1):
        sim.mu_scale = cond["mu_scale"]
    x0, y0, h0 = w.start
    sim.reset(x=x0 - np.sin(h0) * scen.dpos, y=y0 + np.cos(h0) * scen.dpos, psi=h0 + scen.dpsi, u=scen.du)
    prev = np.zeros((S, 2))
    while sim.active.any():
        s, g, b = pol.act(sim)
        cmd = np.stack([s, g - b], 1)
        if digital:
            cmd = quantise(cmd, "digital")
        applied = np.where(cond["delay"][:, None], prev, cmd)
        prev = cmd
        sim.step(*to_controls2(applied))
    return np.where(sim.finished, sim.t_finish, np.inf), sim.hits.copy()


def tuned_line_params(key, generations=40, popsize=14, seed=5):
    """Privileged baseline: CMA-ES on the test track itself (3 training scenarios). Returns the better of tuned/untuned on THOSE scenarios."""
    w, r, _ = track_for(key)
    vp = VehicleParams()
    sp = LineParamSpace(r)
    train = Scenarios.make(3, seed=seed)
    z0 = sp.default(g_scale=0.8)
    zt, *_ = optimize_route(w, r, vp, train, z0=z0, generations=generations, popsize=popsize, space=sp)
    ev = RouteEvaluator(w, r, vp, sp, train)
    f = ev(np.stack([z0, zt]))
    return (zt if f[1] <= f[0] else z0), {"tuned_fit": float(f[1]), "untuned_fit": float(f[0]), "picked": "tuned" if f[1] <= f[0] else "untuned"}


def _median(t):
    t = np.asarray(t, float)
    return float(np.median(t)) if np.isfinite(t).mean() >= 0.5 else float("inf")


def paired_ci(a, b, boot=4000, seed=0):
    """Mean over tracks of (a - b) per-track medians, only where both finished; bootstrap 95% CI over tracks."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    ok = np.isfinite(a) & np.isfinite(b)
    d = a[ok] - b[ok]
    if len(d) == 0:
        return {"n": 0}
    rng = np.random.default_rng(seed)
    bs = rng.choice(d, (boot, len(d))).mean(1)
    lo, hi = np.percentile(bs, [2.5, 97.5])
    return {"n": int(len(d)), "mean_diff_s": float(d.mean()), "ci95": [float(lo), float(hi)], "a_faster_tracks": int((d < 0).sum()),
            "a_dnf_only": int((~np.isfinite(a) & np.isfinite(b)).sum()), "b_dnf_only": int((np.isfinite(a) & ~np.isfinite(b)).sum())}


def run_bench(policies: dict, keys, S=8, scen_seed=31337, tune_generations=40, conditions=CONDITIONS, v1_policies=None, log=print, vp=None):
    """policies: name -> loaded v2 policy dict (load_any_policy). Returns a JSON-able result.
    vp: the vehicle EVERY method is driven with (default VehicleParams(); e.g. reverse_a > 0 to model TMNF's brake-to-reverse).
    A policy trained with the stuck recovery in the loop (meta config 'recover') is benchmarked with it."""
    vp = vp or VehicleParams()
    scen = Scenarios.make(S, seed=scen_seed)
    res = {"tracks": [str(k) for k in keys], "S": S, "scen_seed": scen_seed, "conditions": list(conditions), "rows": {}, "baseline_info": {},
           "created": time.strftime("%Y-%m-%d %H:%M:%S"), "environment": "sim", "reverse_a": float(vp.reverse_a)}
    rows = res["rows"]
    t0 = time.time()
    for ki, key in enumerate(keys):
        w, r, _ = track_for(key)
        zt, info = tuned_line_params(key, generations=tune_generations)
        res["baseline_info"][str(key)] = info
        z0 = LineParamSpace(r).default(g_scale=0.8)
        for cname in conditions:
            cond = make_condition(cname, S, seed=4242 + ki)
            def put(name, times, hits):
                rows.setdefault(name, {}).setdefault(cname, {"median": [], "finish": [], "hits": []})
                d = rows[name][cname]
                d["median"].append(_median(times)); d["finish"].append(float(np.isfinite(times).mean())); d["hits"].append(float(np.mean(hits)))
            for pname, pol in policies.items():
                rc = bool(pol.get("meta", {}).get("config", {}).get("recover", False))
                out = rollout_batch(pol["theta"][None], key, pol["spec"], scen, cond, vp=vp, recover=rc)
                put(pname, out["time"][0], out["hits"][0])
            for lname, z in (("line_untuned", z0), ("line_tuned_on_test_track", zt)):
                put(lname, *line_rollout(key, z, scen, cond, vp=vp))
            put("line_tuned_on_test_track_keys", *line_rollout(key, zt, scen, cond, vp=vp, digital=True))
            if v1_policies and cname == "nominal":
                from .nn_train import NNEvaluator
                for vname, th in v1_policies.items():
                    o = NNEvaluator(w, r, vp, scen).run(th)
                    put(vname, o["time"][0], o["hits"][0])
        log(f"[{ki+1}/{len(keys)}] {w.name} done ({time.time()-t0:.0f}s)")
    summ = {}
    for name, cd in rows.items():
        for cname, d in cd.items():
            m = np.array(d["median"])
            summ.setdefault(name, {})[cname] = {"tracks_finished": int(np.isfinite(m).sum()), "mean_finish_rate": float(np.mean(d["finish"])),
                                                "mean_median_s_over_finished": float(np.mean(m[np.isfinite(m)])) if np.isfinite(m).any() else None,
                                                "mean_hits": float(np.mean(d["hits"]))}
    res["summary"] = summ
    comps = {}
    names = list(policies)
    for i, pname in enumerate(names + ["line_untuned"]):
        later = tuple(names[i + 1:]) if i < len(names) else ()        # each pair of learned policies once
        for base in later + ("line_untuned", "line_tuned_on_test_track", "line_tuned_on_test_track_keys") + tuple(v1_policies or ()):
            if base == pname:
                continue
            for cname in conditions:
                if cname in rows.get(base, {}) and cname in rows.get(pname, {}):
                    comps[f"{pname} vs {base} [{cname}]"] = paired_ci(rows[pname][cname]["median"], rows[base][cname]["median"])
    res["paired"] = comps
    return res


def render_markdown(res):
    out = ["# Neural-network benchmark (SURROGATE SIMULATOR ONLY: not Trackmania)", "",
           f"{len(res['tracks'])} held-out test tracks x {res['S']} scenarios; created {res['created']}; reverse gear (reverse_a) {res.get('reverse_a', 0.0)}. Per-track median completion time; "
           "'mean median' averages over tracks the method finished (>= 50% of runs). Lower is better.", ""]
    for cname in res["conditions"]:
        out += [f"## Condition: {cname}", "", "| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |", "|---|---|---|---|---|"]
        for name, cd in res["summary"].items():
            if cname in cd:
                s = cd[cname]
                mm = f"{s['mean_median_s_over_finished']:.2f}" if s["mean_median_s_over_finished"] is not None else "-"
                out.append(f"| {name} | {s['tracks_finished']}/{len(res['tracks'])} | {s['mean_finish_rate']:.0%} | {mm} | {s['mean_hits']:.1f} |")
        out.append("")
    out += ["## Paired differences (A - B, seconds; negative = A faster), bootstrap 95% CI over tracks both finished", "",
            "| comparison | n | mean diff | 95% CI | A faster on | A-only DNF | B-only DNF |", "|---|---|---|---|---|---|---|"]
    for k, v in res["paired"].items():
        if v.get("n"):
            out.append(f"| {k} | {v['n']} | {v['mean_diff_s']:+.2f} | [{v['ci95'][0]:+.2f}, {v['ci95'][1]:+.2f}] | {v['a_faster_tracks']} | {v['a_dnf_only']} | {v['b_dnf_only']} |")
    picked = [v["picked"] for v in res["baseline_info"].values()]
    out += ["", f"Tuned baseline: CMA-ES on each test track; tuned params picked on {picked.count('tuned')}/{len(picked)} tracks (else untuned was better on its training scenarios)."]
    return "\n".join(out)
