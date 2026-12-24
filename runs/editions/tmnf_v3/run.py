"""TMNF edition, 300 generations (simulator only). The TM2020 result showed that 300 generations beat 150 for this
recipe, so the same is tried for TMNF: digital, 20 ms, reverse 8, recover, exact rotation, cosine, population 384,
wall friction 0.10-0.90, contact_w 4 (= TMNF policy_v2's recipe, which had 150 generations). 2 seeds.

Pre-registered procedure:
  1. train seeds 0 and 1 (training seeds 10, 11, so they differ from policy_v2's runs);
  2. pick the seed that finishes more of the 21 test tracks (700000-700020), then the lower mean lap (nominal);
  3. CONFIRM it on 64 NEW fresh tracks (700149-700212) against the current default runs/editions/tmnf/policy_v2.json,
     conditions nominal / harsh walls (0.9) / latency (every action one decision late).
     Promote only if: significantly faster somewhere, significantly slower nowhere, and it does not fail more tracks
     that the default finishes than the other way round (at most one condition may break this).
Usage: python runs/editions/tmnf_v3/run.py"""
import json, os, sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
import numpy as np
OUT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.abspath(os.path.join(OUT, "..", "..", "..")))
from velocity.learning.nn2 import PolicySpec, load_any_policy, save_policy2
from velocity.learning.nn_train2 import TrainConfig, DRConfig, train_es2, evaluate_policy
from velocity.learning.nn_bench import paired_ci
from velocity.sim.vehicle import VehicleParams

VP = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
SPEC = PolicySpec(action_mode="digital")
TEST, FRESH = list(range(700_000, 700_021)), list(range(700_149, 700_213))
CONDS = {"nominal": {"vp": VP}, "harsh_wall": {"vp": replace(VP, wall_fric=0.9)},
         "latency": {"vp": VP, "dr": DRConfig(delay_p=1.0, vehicle={}, mu_scale=(1, 1), wall_fric=(0.1, 0.1), obs_noise=0.0,
                                               hw_scale=(1, 1), bias_frac=0.0)}}


def cfg_for(seed):
    return TrainConfig(spec=SPEC, generations=300, popsize=384, tracks_per_gen=4, scenarios=2, contact_w=4.0, workers=2,
                       seed=10 + seed, vehicle=VP, recover=True, schedule="cosine", dr=DRConfig(wall_fric=(0.10, 0.90)))


def train(seed):
    path = os.path.join(OUT, f"s{seed}_theta.npy")
    if not os.path.exists(path):
        log = open(os.path.join(OUT, f"s{seed}.log"), "a")
        th, hist = train_es2(cfg_for(seed), checkpoint=os.path.join(OUT, f"s{seed}.ckpt.json"), log=lambda s: (log.write(s + "\n"), log.flush()))
        np.save(path, th)
        json.dump(hist, open(os.path.join(OUT, f"s{seed}_history.json"), "w"), default=float)
    return np.load(path)


def ev(job):
    name, th, keys, cond = job
    v = evaluate_policy(th, SPEC, keys, S=8, seed=6262, recover=True, contact_w=4.0, **CONDS[cond])
    return name, cond, {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}


if __name__ == "__main__":
    with ProcessPoolExecutor(2) as ex:
        thetas = dict(zip((0, 1), ex.map(train, (0, 1))))
    print("trained", flush=True)
    sel = {}
    with ProcessPoolExecutor(2) as ex:
        for name, cond, r in ex.map(ev, [(s, thetas[s], TEST, "nominal") for s in (0, 1)]):
            m = np.array(r["medians"]); sel[name] = {"mean_finished": float(np.mean(m[np.isfinite(m)])), "finished": int(np.isfinite(m).sum())}
    pick = min((0, 1), key=lambda s: (-sel[s]["finished"], sel[s]["mean_finished"]))
    print("selection on test set:", sel, "-> seed", pick, flush=True)
    old = load_any_policy("runs/editions/tmnf/policy_v2.json")
    jobs = [(n, th, FRESH, c) for n, th in (("candidate", thetas[pick]), ("old_default", np.asarray(old["theta"]))) for c in CONDS]
    res = {}
    with ProcessPoolExecutor(4) as ex:
        for name, cond, r in ex.map(ev, jobs):
            res.setdefault(name, {})[cond] = r
    summary, faster, slower, dnf_worse = {}, False, False, 0
    for c in CONDS:
        ci = paired_ci(res["candidate"][c]["medians"], res["old_default"][c]["medians"])
        summary[c] = ci
        slower |= ci["ci95"][0] > 0
        faster |= ci["ci95"][1] < 0
        dnf_worse += ci["a_dnf_only"] > ci["b_dnf_only"]
        print(f"candidate - old {c}: {ci['mean_diff_s']:+.2f} [{ci['ci95'][0]:+.2f}, {ci['ci95'][1]:+.2f}] n={ci['n']} "
              f"DNF only cand/old {ci['a_dnf_only']}/{ci['b_dnf_only']}", flush=True)
    promote = faster and not slower and dnf_worse <= 1
    json.dump({"selection": {str(k): v for k, v in sel.items()}, "picked_seed": pick, "confirmation": summary, "raw": res,
               "promote": promote, "environment": "sim"}, open(os.path.join(OUT, "results.json"), "w"), default=float, indent=1)
    if promote:
        save_policy2("runs/editions/tmnf/policy_v3.json", thetas[pick], SPEC, {
            "config": cfg_for(pick).to_dict(), "environment": "sim", "status": "tested-in-sim (NOT verified on the real game)",
            "selected_by": "seed picked on the 21-track test set; confirmed on 64 fresh tracks (700149-700212) vs policy_v2.json",
            "confirmation": {c: {k: summary[c][k] for k in ("n", "mean_diff_s", "ci95", "a_dnf_only", "b_dnf_only")} for c in summary},
            "replaces": "runs/editions/tmnf/policy_v2.json (kept unchanged)"})
    print("PROMOTE" if promote else "KEEP OLD DEFAULT", flush=True)
