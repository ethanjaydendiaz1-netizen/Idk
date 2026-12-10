"""Bigger populations for stronger PCs (simulator only). Same harness, settings and held-out evaluation as efficiency
round 3 (runs/experiments/efficiency2), so the arms compare directly with its pop96 / pop384 / widewall runs:
  pop768      population 768 (the 'workstation16' tier): does growing past 384 keep helping at equal generations?
  pop384ww    population 384 + wall friction 0.10-0.90: do the two winners of round 3 add up?
2 seeds, 150 generations, chunks=1 and 1 worker per job (identical training maths to round 3).
Usage: python runs/experiments/bigpop/run.py [GENS]"""
import importlib.util, json, os, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np

OUT = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(OUT, "..", "..", ".."))
sys.path.insert(0, ROOT)
_spec = importlib.util.spec_from_file_location("eff2_run", os.path.join(OUT, "..", "efficiency2", "run.py"))
eff2 = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(eff2)
from velocity.learning.nn_train2 import DRConfig, train_es2

GENS = int(sys.argv[1]) if len(sys.argv) > 1 else 150
eff2.GENS = GENS
eff2.ARMS.update({"pop768": {"popsize": 768}, "pop384ww": {"popsize": 384, "dr": DRConfig(wall_fric=(0.10, 0.90))}})
NEW = ("pop768", "pop384ww")


def one(job):
    arm, seed = job
    cfg, vp = eff2.make_cfg(arm, seed)
    tag = f"{arm}_s{seed}"
    log = open(os.path.join(OUT, tag + ".log"), "a")
    th, hist = train_es2(cfg, checkpoint=os.path.join(OUT, tag + ".ckpt.json"), log=lambda s: (log.write(s + "\n"), log.flush()))
    lpg = cfg.popsize * cfg.tracks_per_gen * cfg.scenarios
    curve = [{"gen": h["gen"], "laps": h["gen"] * lpg, "val_score": h["val_score"], "wall_s": h["wall_s"],
              "val_median": float(np.mean([x["median"] for x in h["val"] if np.isfinite(x["median"])] or [np.nan])),
              "val_finish": float(np.mean([x["finish_rate"] for x in h["val"]]))} for h in hist]
    out = {"arm": arm, "seed": seed, "generations": GENS, "laps_total": GENS * lpg, "curve": curve, "eval": eff2.evaluate(th, cfg.spec, vp)}
    json.dump(out, open(os.path.join(OUT, tag + ".json"), "w"), default=float)
    np.save(os.path.join(OUT, tag + "_theta.npy"), th)
    return tag


if __name__ == "__main__":
    jobs = [(a, s) for a in NEW for s in (0, 1) if not os.path.exists(os.path.join(OUT, f"{a}_s{s}.json"))]
    with ProcessPoolExecutor(4) as ex:
        for tag in ex.map(one, jobs):
            print("done", tag, flush=True)
