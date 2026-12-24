"""Learning-efficiency experiment: how many laps in the TARGET environment (stand-in for the real game) does each way of
adapting a simulator-trained policy need, and how good is the result?

The target is predictive.GapSim: hidden parameter shifts plus effects no simulator parameter can express. This measures
the METHOD; it is not a measurement of Trackmania. Arms (all start from the same policy, same fine-tuning settings):

  zero_shot     no adaptation                                              target laps: 0
  predictive    collect laps -> fit residual -> fine-tune in corrected sim, repeated `rounds` times
                                                                           target laps: rounds x laps_per_round
  model_free    fine-tune by driving the target itself (how agents that learn in the game work)
                                                                           target laps: every training + validation lap
  nominal_ft    same fine-tuning in the UNcorrected simulator (control: is any gain just extra training?)
                                                                           target laps: 0
  oracle_params same fine-tuning in the simulator with the hidden PARAMETER shifts given exactly (upper bound for what
                parameter calibration alone could reach; the unmodelled effects stay unmodelled)  target laps: 0 (not achievable in practice)

Evaluation: held-out test tracks (seed range 700000+), nominal conditions, in the target. Per-track paired comparison of
median lap times with research.stats.
"""
from __future__ import annotations
import json, os, time
from dataclasses import replace
import numpy as np
from .nn2 import load_any_policy
from .nn_train2 import TrainConfig, DRConfig, train_es2, evaluate_policy, rollout_batch, track_for, keys_for, SEED_RANGES
from .evaluate import Scenarios
from .predictive import ReplayBuffer, ResidualModel, Gap
from ..sim.vehicle import VehicleParams

HARD_GAP = {"a0": 0.92, "lat_g": 0.86, "kdrag": 1.15, "understeer_k": 2.5, "dip_a": 2.5, "dip_u": 48.0, "dip_w": 7.0, "slip_loss": 0.15}


def laps_per_generation(cfg: TrainConfig) -> int:
    return cfg.popsize * cfg.tracks_per_gen * cfg.scenarios


def run(policy_path, out, gap=None, generations=30, rounds=2, laps_per_round=8, test_tracks=8, S=8, workers=2, seed=0,
        arms=("zero_shot", "predictive", "nominal_ft", "oracle_params", "model_free"), log=print):
    os.makedirs(out, exist_ok=True)
    gap = dict(HARD_GAP if gap is None else gap)
    target = {"kind": "gap", "gap": gap}
    P = load_any_policy(policy_path)
    theta0, spec, meta = P["theta"], P["spec"], P["meta"]
    c0 = meta.get("config", {})
    vp = VehicleParams()
    if c0.get("vehicle"):
        vp = replace(vp, **{k: v for k, v in c0["vehicle"].items() if hasattr(vp, k)})
    recover = bool(c0.get("recover", False))
    dt, hold = float(c0.get("dt", 0.02)), int(c0.get("hold", 1))
    test = keys_for([SEED_RANGES["test"][0] + i for i in range(test_tracks)], "v2")

    def base_cfg(**kw):
        return TrainConfig(spec=spec, generations=generations, popsize=48, tracks_per_gen=4, scenarios=2, workers=workers, seed=seed,
                           sigma=0.02, lr=0.005, dt=dt, hold=hold, vehicle=vp, recover=recover, schedule="cosine",
                           dr=DRConfig(delay_p=float(c0.get("dr", {}).get("delay_p", 0.5))), **kw)

    def evaluate(theta, name, laps, extra=None):
        v = evaluate_policy(theta, spec, test, S=S, seed=4242, dt=dt, hold=hold, vp=vp, recover=recover, sim_mod=target)
        row = {"arm": name, "target_laps": int(laps), "medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v],
               "times": [x["times"] for x in v], "hits": [x["hits"] for x in v]}
        row.update(extra or {})
        fin = np.mean(row["finish"]); med = np.mean([m for m in row["medians"] if np.isfinite(m)]) if any(np.isfinite(row["medians"])) else float("inf")
        log(f"[{name}] target laps {laps}: finish {fin:.0%}, mean of track medians {med:.2f}s")
        json.dump(row, open(os.path.join(out, f"{name}.json"), "w", encoding="utf-8"), default=float)
        return row

    rows, t0 = [], time.time()
    if "zero_shot" in arms:
        rows.append(evaluate(theta0, "zero_shot", 0))

    if "predictive" in arms:
        th, rb, laps, models = theta0.copy(), ReplayBuffer(dt), 0, []
        rng = np.random.default_rng(seed + 11)
        for k in range(rounds):
            n_tr = max(1, laps_per_round // 4)
            for key in keys_for(rng.integers(*SEED_RANGES["train"], n_tr), "v2"):
                r = rollout_batch(np.atleast_2d(th), key, spec, Scenarios.make(4, seed=int(rng.integers(1 << 30))), None, vp=vp, dt=dt, hold=hold,
                                  recover=recover, sim_mod=target, record="transitions")
                rb.add_trace(r["trace"], track_for(key)[0])
                laps += 4
            m = ResidualModel().fit(vp, rb)
            models.append({"round": k, "transitions": len(rb), "r2": m.r2})
            log(f"[predictive] round {k}: {laps} target laps, {len(rb)} transitions, residual R2 {np.round(m.r2, 3).tolist()}")
            cfg = base_cfg(sim_mod={"kind": "residual", "model": m.to_dict()})
            cfg.generations = max(1, generations // rounds)
            th, _ = train_es2(cfg, theta0=th, log=lambda s: None)
        rows.append(evaluate(th, "predictive", laps, {"models": models}))

    if "nominal_ft" in arms:
        th, _ = train_es2(base_cfg(), theta0=theta0, log=lambda s: None)
        rows.append(evaluate(th, "nominal_ft", 0))

    if "oracle_params" in arms:
        g = Gap(**gap)
        vpo = replace(vp, a0=vp.a0 * g.a0, lat_g=vp.lat_g * g.lat_g, kdrag=vp.kdrag * g.kdrag)
        cfg = base_cfg(); cfg.vehicle = vpo
        th, _ = train_es2(cfg, theta0=theta0, log=lambda s: None)
        rows.append(evaluate(th, "oracle_params", 0))

    if "model_free" in arms:
        cfg = base_cfg(sim_mod=target)
        th, hist = train_es2(cfg, theta0=theta0, log=lambda s: None)
        n_val = len(hist)
        laps = cfg.generations * laps_per_generation(cfg) + n_val * len(cfg.val_seeds) * 4
        rows.append(evaluate(th, "model_free", laps))

    summary = {"policy": policy_path, "gap": gap, "generations": generations, "rounds": rounds, "laps_per_round": laps_per_round,
               "test_tracks": [str(k) for k in test], "S": S, "wall_s": time.time() - t0, "environment": "sim (hidden-gap stand-in, NOT the real game)",
               "arms": [{k: r[k] for k in ("arm", "target_laps", "medians", "finish")} for r in rows]}
    base = next((r for r in rows if r["arm"] == "zero_shot"), None)
    if base is not None:
        from .nn_bench import paired_ci
        for r in rows:
            if r is base:
                continue
            r_s = next(x for x in summary["arms"] if x["arm"] == r["arm"])
            r_s["vs_zero_shot"] = paired_ci(r["medians"], base["medians"])          # negative mean_diff_s = faster than zero-shot
    json.dump(summary, open(os.path.join(out, "summary.json"), "w", encoding="utf-8"), indent=1, default=float)
    return summary
