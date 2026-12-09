"""TM2020 edition vs recipe C, both driven under TM2020-like conditions in the SIMULATOR:
50 ms decisions (25 ms x hold 2), domain randomisation with one-decision delay on 80% of scenarios.
Recipe C was trained at 20 ms digital; this measures what the edition-specific training buys. Simulator only."""
import json, os
import numpy as np
from dataclasses import replace
from velocity.learning.nn2 import load_any_policy
from velocity.learning.nn_train2 import evaluate_policy, DRConfig, SEED_RANGES
from velocity.learning.nn_bench import paired_ci
from velocity.sim.vehicle import VehicleParams

OUT = os.path.dirname(os.path.abspath(__file__))
vp = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
test = [SEED_RANGES["test"][0] + i for i in range(16)]
res = {}
for name, path in (("recipe_C", "runs/nn2/digitalC_s0/policy.json"), ("tm2020_edition", "runs/editions/tm2020/policy.json")):
    p = load_any_policy(path)
    for cond, dr in (("tm2020_nominal", None), ("tm2020_latency_dr", DRConfig(delay_p=0.8))):
        v = evaluate_policy(p["theta"], p["spec"], test, S=8, seed=4242, dr=dr, dt=0.025, hold=2, vp=vp, recover=True)
        res.setdefault(cond, {})[name] = {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}
        print(name, cond, "finish", np.mean([x["finish_rate"] for x in v]), flush=True)
summary = {}
for cond, d in res.items():
    ci = paired_ci(d["tm2020_edition"]["medians"], d["recipe_C"]["medians"])
    summary[cond] = {"edition_minus_C": ci, **{k: {"finish_rate": float(np.mean(v["finish"])),
                     "tracks_finished": int(np.sum(np.isfinite(v["medians"])))} for k, v in d.items()}}
    print(cond, json.dumps(summary[cond], default=float), flush=True)
json.dump({"raw": res, "summary": summary, "note": "simulator only; 16 held-out tracks x 8 scenarios"},
          open(os.path.join(OUT, "eval_tm2020.json"), "w"), default=float, indent=1)
