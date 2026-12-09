"""A/B: adaptive exploration (hard-track replay, 1 of 4 tracks per generation) vs baseline, equal budget, 2 seeds each.
Simulator only. Evaluated on 12 held-out tracks x 8 scenarios, nominal and harsh-wall conditions."""
import json, os, sys
import numpy as np
from concurrent.futures import ProcessPoolExecutor
from velocity.learning.nn2 import PolicySpec
from velocity.learning.nn_train2 import TrainConfig, DRConfig, train_es2, evaluate_policy, SEED_RANGES
from velocity.sim.vehicle import VehicleParams
from dataclasses import replace

OUT = os.path.dirname(os.path.abspath(__file__))
GENS = int(sys.argv[1]) if len(sys.argv) > 1 else 100


def one(args):
    arm, seed = args
    spec = PolicySpec(action_mode="digital")
    vp = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
    cfg = TrainConfig(spec=spec, generations=GENS, popsize=48, tracks_per_gen=4, workers=1, seed=seed, vehicle=vp, recover=True,
                      schedule="cosine", hard_replay=1 if arm == "hard_replay" else 0)
    log = open(os.path.join(OUT, f"{arm}_s{seed}.log"), "a")
    th, hist = train_es2(cfg, checkpoint=os.path.join(OUT, f"{arm}_s{seed}.ckpt.json"), log=lambda s: (log.write(s + "\n"), log.flush()))
    test = [SEED_RANGES["test"][0] + i for i in range(12)]
    res = {}
    for cond, kw in (("nominal", {}), ("harsh_wall", {"vp": replace(vp, wall_fric=0.9)})):
        v = evaluate_policy(th, spec, test, S=8, seed=4242, recover=True, vp=kw.get("vp", vp))
        res[cond] = {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}
    out = {"arm": arm, "seed": seed, "generations": GENS, "eval": res, "failures": [h.get("failures") for h in hist]}
    json.dump(out, open(os.path.join(OUT, f"{arm}_s{seed}.json"), "w"), default=float)
    np.save(os.path.join(OUT, f"{arm}_s{seed}_theta.npy"), th)
    return out


if __name__ == "__main__":
    jobs = [(a, s) for a in ("baseline", "hard_replay") for s in (0, 1)]
    with ProcessPoolExecutor(4) as ex:
        for o in ex.map(one, jobs):
            print(o["arm"], o["seed"], {c: (np.mean(o["eval"][c]["finish"]), np.nanmean([m for m in o["eval"][c]["medians"] if np.isfinite(m)]))
                                        for c in o["eval"]}, flush=True)
