"""Confirmation on FRESH tracks (simulator only). pop384ww seed 1 was picked after looking at the 21-track test set, so
that result is biased. Here the candidate (decided BEFORE this run: pop384ww_s1) and recipe C are compared on 64 tracks
neither has seen in training or selection (seeds 700021-700084), 8 scenarios, same three conditions.
pop384ww_s0 is included too, so the recipe (not one lucky seed) can be judged."""
import json, os, sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
import numpy as np
OUT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.abspath(os.path.join(OUT, "..", "..", "..")))
from velocity.learning.nn2 import load_any_policy
from velocity.learning.nn_train2 import evaluate_policy, DRConfig
from velocity.sim.vehicle import VehicleParams

TRACKS = list(range(700_021, 700_085))
C = load_any_policy("runs/nn2/digitalC_s0/policy.json")
POL = {"C": np.asarray(C["theta"]), "pop384ww_s1": np.load("runs/experiments/bigpop/pop384ww_s1_theta.npy"),
       "pop384ww_s0": np.load("runs/experiments/bigpop/pop384ww_s0_theta.npy")}
VP = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
CONDS = {"nominal": {"vp": VP}, "harsh_wall": {"vp": replace(VP, wall_fric=0.9)},
         "latency": {"vp": VP, "dr": DRConfig(delay_p=1.0, vehicle={}, mu_scale=(1, 1), wall_fric=(0.1, 0.1), obs_noise=0.0, hw_scale=(1, 1), bias_frac=0.0)}}


def one(job):
    name, cond = job
    v = evaluate_policy(POL[name], C["spec"], TRACKS, S=8, seed=5151, recover=True, contact_w=4.0, **CONDS[cond])
    return name, cond, {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}


if __name__ == "__main__":
    res = {}
    with ProcessPoolExecutor(4) as ex:
        for name, cond, r in ex.map(one, [(n, c) for n in POL for c in CONDS]):
            res.setdefault(name, {})[cond] = r
            print("done", name, cond, flush=True)
    json.dump({"tracks": TRACKS, "S": 8, "scen_seed": 5151, "results": res}, open(os.path.join(OUT, "results.json"), "w"), default=float)
