"""Fine-tune recipe C with the two settings that helped in efficiency round 3 (simulator only):
population 192 and wide wall-friction randomisation (0.10-0.90). Starts FROM recipe C's weights, 100 generations,
lr/sigma halved (fine-tune), cosine schedule, 2 seeds. Judged against recipe C itself on the 21 held-out test tracks x 8
scenarios (nominal / harsh walls / latency) with paired bootstrap CIs. Usage: python runs/experiments/finetune_C/run.py"""
import json, os, sys
import numpy as np
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..")))
from velocity.learning.nn2 import load_any_policy
from velocity.learning.nn_train2 import TrainConfig, DRConfig, train_es2
from velocity.sim.vehicle import VehicleParams
import importlib.util
_spec = importlib.util.spec_from_file_location("eff2_run", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "efficiency2", "run.py"))
_eff2 = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_eff2)
evaluate = _eff2.evaluate  # same held-out evaluation as efficiency round 3

OUT = os.path.dirname(os.path.abspath(__file__))
C = load_any_policy("runs/nn2/digitalC_s0/policy.json")
GENS = 100


def one(seed):
    vp = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
    cfg = TrainConfig(spec=C["spec"], generations=GENS, popsize=192, sigma=0.025, lr=0.01, tracks_per_gen=4, scenarios=2, contact_w=4.0,
                      workers=1, seed=100 + seed, vehicle=vp, recover=True, schedule="cosine", dr=DRConfig(wall_fric=(0.10, 0.90)))
    tag = f"ft_s{seed}"
    log = open(os.path.join(OUT, tag + ".log"), "a")
    th, hist = train_es2(cfg, theta0=C["theta"], checkpoint=os.path.join(OUT, tag + ".ckpt.json"), log=lambda s: (log.write(s + "\n"), log.flush()))
    out = {"seed": seed, "eval": evaluate(th, cfg.spec, vp)}
    json.dump(out, open(os.path.join(OUT, tag + ".json"), "w"), default=float)
    np.save(os.path.join(OUT, tag + "_theta.npy"), th)
    return tag


if __name__ == "__main__":
    vp = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
    if not os.path.exists(os.path.join(OUT, "C.json")):
        json.dump({"eval": evaluate(np.asarray(C["theta"]), C["spec"], vp)}, open(os.path.join(OUT, "C.json"), "w"), default=float)
    jobs = [s for s in (0, 1) if not os.path.exists(os.path.join(OUT, f"ft_s{s}.json"))]
    with ProcessPoolExecutor(2) as ex:
        for tag in ex.map(one, jobs):
            print("done", tag, flush=True)
