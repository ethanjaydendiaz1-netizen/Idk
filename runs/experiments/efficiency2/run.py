"""Learning-efficiency round 2 (simulator only). Recipe-C settings from scratch, 2 seeds per arm, cosine schedule.
Arms: population size (96 / 192 / 384), guided ES (k=8, pop 96), wide wall-friction randomisation (pop 96).
Every arm records validation curves against LAPS USED (generations x population x tracks x scenarios), so arms can be
compared both at equal generations and at equal lap budgets. Final policies are evaluated on 21 held-out test tracks
x 8 scenarios under nominal, harsh-wall and latency conditions. Usage: python runs/experiments/efficiency2/run.py [GENS]"""
import json, os, sys
import numpy as np
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from velocity.learning.nn2 import PolicySpec
from velocity.learning.nn_train2 import TrainConfig, DRConfig, train_es2, evaluate_policy, SEED_RANGES
from velocity.sim.vehicle import VehicleParams

OUT = os.path.dirname(os.path.abspath(__file__))
GENS = int(sys.argv[1]) if len(sys.argv) > 1 else 150
ARMS = {
    "pop96": {},
    "pop192": {"popsize": 192},
    "pop384": {"popsize": 384},
    "guided8": {"guided_k": 8},
    "widewall": {"dr": DRConfig(wall_fric=(0.10, 0.90))},
}
COST = {"pop384": 4, "pop192": 2}


def make_cfg(arm, seed):
    vp = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
    base = dict(spec=PolicySpec(action_mode="digital"), generations=GENS, popsize=96, tracks_per_gen=4, scenarios=2, contact_w=4.0,
                workers=1, seed=seed, vehicle=vp, recover=True, schedule="cosine")
    base.update(ARMS[arm])
    return TrainConfig(**base), vp


def evaluate(th, spec, vp):
    test = [SEED_RANGES["test"][0] + i for i in range(21)]
    res = {}
    for cond, kw in (("nominal", {"vp": vp}), ("harsh_wall", {"vp": replace(vp, wall_fric=0.9)}),
                     ("latency", {"vp": vp, "dr": DRConfig(delay_p=1.0, vehicle={}, mu_scale=(1, 1), wall_fric=(0.1, 0.1), obs_noise=0.0,
                                                          hw_scale=(1, 1), bias_frac=0.0)})):
        v = evaluate_policy(th, spec, test, S=8, seed=4242, recover=True, contact_w=4.0, **kw)
        res[cond] = {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}
    return res


def one(job):
    arm, seed = job
    cfg, vp = make_cfg(arm, seed)
    tag = f"{arm}_s{seed}"
    log = open(os.path.join(OUT, tag + ".log"), "a")
    th, hist = train_es2(cfg, checkpoint=os.path.join(OUT, tag + ".ckpt.json"), log=lambda s: (log.write(s + "\n"), log.flush()))
    laps_per_gen = cfg.popsize * cfg.tracks_per_gen * cfg.scenarios
    curve = [{"gen": h["gen"], "laps": h["gen"] * laps_per_gen, "val_score": h["val_score"], "wall_s": h["wall_s"],
              "val_median": float(np.mean([x["median"] for x in h["val"] if np.isfinite(x["median"])] or [np.nan])),
              "val_finish": float(np.mean([x["finish_rate"] for x in h["val"]]))} for h in hist]
    out = {"arm": arm, "seed": seed, "generations": GENS, "laps_total": GENS * laps_per_gen, "curve": curve, "eval": evaluate(th, cfg.spec, vp)}
    json.dump(out, open(os.path.join(OUT, tag + ".json"), "w"), default=float)
    np.save(os.path.join(OUT, tag + "_theta.npy"), th)
    return tag


if __name__ == "__main__":
    jobs = sorted([(a, s) for a in ARMS for s in (0, 1)], key=lambda j: -COST.get(j[0], 1))
    jobs = [j for j in jobs if not os.path.exists(os.path.join(OUT, f"{j[0]}_s{j[1]}.json"))]
    with ProcessPoolExecutor(4) as ex:
        for tag in ex.map(one, jobs):
            print("done", tag, flush=True)
