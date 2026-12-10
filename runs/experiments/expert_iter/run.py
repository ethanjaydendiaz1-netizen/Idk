"""Expert iteration A/B (simulator): does distilling bruteforce-improved laps into the policy make it faster on UNSEEN tracks?
Start: recipe C. Each round: label 48 fresh training tracks (policy lap -> bruteforce -> replay observations), fit by
behaviour cloning with an L2 anchor to the round's start weights. Arms: anchor 0.3 and anchor 3.0, 3 rounds each.
Evaluation: 21 held-out test tracks x 8 scenarios, nominal / harsh walls / latency, paired against recipe C."""
import json, os, sys
import numpy as np
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from velocity.learning.nn2 import load_any_policy
from velocity.learning import distill
from velocity.learning.nn_train2 import evaluate_policy, DRConfig, SEED_RANGES
from velocity.learning.nn_bench import paired_ci
from velocity.sim.vehicle import VehicleParams

OUT = os.path.dirname(os.path.abspath(__file__))
WORKERS = int(sys.argv[1]) if len(sys.argv) > 1 else 2
ROUNDS, TRACKS = 3, 48
VP = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
P = load_any_policy("runs/nn2/digitalC_s0/policy.json")
SPEC = P["spec"]


def label(args):
    th, key, seed = args
    return distill.expert_labels(th, SPEC, key, VP, iters=10, K=24, seed=seed)


def evaluate(th):
    test = [SEED_RANGES["test"][0] + i for i in range(21)]
    lat = DRConfig(delay_p=1.0, vehicle={}, mu_scale=(1, 1), wall_fric=(0.1, 0.1), obs_noise=0.0, hw_scale=(1, 1), bias_frac=0.0)
    res = {}
    for cond, kw in (("nominal", {"vp": VP}), ("harsh_wall", {"vp": replace(VP, wall_fric=0.9)}), ("latency", {"vp": VP, "dr": lat})):
        v = evaluate_policy(th, SPEC, test, S=8, seed=4242, recover=True, contact_w=4.0, **kw)
        res[cond] = {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}
    return res


def main():
    base = evaluate(P["theta"])
    report = {"baseline_recipe_C": base, "arms": {}}
    rng = np.random.default_rng(0)
    rounds_keys = [[int(k) for k in rng.integers(*SEED_RANGES["train"], TRACKS)] for _ in range(ROUNDS)]
    with ProcessPoolExecutor(WORKERS) as ex:
        for anchor in (0.3, 3.0):
            th = P["theta"].copy()
            arm = {"anchor": anchor, "rounds": []}
            for rd in range(ROUNDS):
                labs = [x for x in ex.map(label, [(th, k, rd) for k in rounds_keys[rd]]) if x is not None]
                X = np.concatenate([x[0] for x in labs]); Y = np.concatenate([x[1] for x in labs])
                gain = float(np.mean([x[2] - x[3] for x in labs]))
                agree0 = distill.label_agreement(th, SPEC, X, Y)
                th = distill.fit_bc(th, SPEC, X, Y, epochs=20, lr=1e-3, anchor=anchor, seed=rd)
                agree1 = distill.label_agreement(th, SPEC, X, Y)
                ev = evaluate(th)
                cis = {c: paired_ci(ev[c]["medians"], base[c]["medians"]) for c in ev}
                row = {"round": rd + 1, "labelled_tracks": len(labs), "samples": int(len(X)), "mean_bruteforce_gain_s": gain,
                       "agreement_before": agree0, "agreement_after": agree1, "eval": ev, "vs_C": cis}
                arm["rounds"].append(row)
                print(f"anchor {anchor} round {rd + 1}: {len(labs)} tracks, bruteforce gain {gain:.3f}s, agreement {agree0:.3f}->{agree1:.3f}; "
                      + "; ".join(f"{c} {cis[c].get('mean_diff_s', float('nan')):+.3f} {cis[c].get('ci95')}" for c in cis), flush=True)
                np.save(os.path.join(OUT, f"anchor{anchor}_round{rd + 1}_theta.npy"), th)
                report["arms"][str(anchor)] = arm
                json.dump(report, open(os.path.join(OUT, "results.json"), "w"), default=float, indent=1)


if __name__ == "__main__":
    main()
