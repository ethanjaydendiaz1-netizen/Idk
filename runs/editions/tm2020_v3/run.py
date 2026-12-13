"""FOLLOW-UP to tm2020_v2 (which lost to the old default, likely from too few generations): 300 generations instead of
150, confirmed on a NEW fresh set (700085-700148) so the v2 confirmation tracks are not reused.

TM2020 edition, new recipe (simulator only): the TM2020 edition's own settings (analog, 25 ms x hold 2 = 50 ms
decisions, one-decision delay on 80% of scenarios, reverse 8, recover, exact rotation, cosine) with the recipe that won
for TMNF: population 384 + wall friction 0.10-0.90 + contact_w 4. 150 generations, 2 seeds.

Pre-registered procedure (the same as for TMNF policy_v2):
  1. train seeds 0 and 1;
  2. pick the seed with the lower mean lap on the 21-track test set (700000-700020) under TM2020 nominal conditions;
  3. CONFIRM that seed on 64 fresh tracks (700085-700148 here) against the current TM2020 default
     (runs/editions/tm2020/policy.json), conditions: TM2020 nominal, TM2020 latency DR (delay_p 0.8 + full DR),
     harsh walls (wall_fric 0.9). It replaces the default only if it is not significantly slower anywhere, is
     significantly faster somewhere, and fails no track the default finishes in more than one condition.
Usage: python runs/editions/tm2020_v2/run.py"""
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
SPEC = PolicySpec(hidden=(64, 64), action_mode="analog", decision_dt=0.05)
TEST, FRESH = list(range(700_000, 700_021)), list(range(700_085, 700_149))
CONDS = {"tm2020_nominal": {"vp": VP}, "tm2020_latency_dr": {"vp": VP, "dr": DRConfig(delay_p=0.8)},
         "harsh_wall": {"vp": replace(VP, wall_fric=0.9)}}


def cfg_for(seed):
    return TrainConfig(spec=SPEC, generations=300, popsize=384, tracks_per_gen=4, scenarios=2, contact_w=4.0, dt=0.025, hold=2,
                       workers=2, seed=seed, vehicle=VP, recover=True, schedule="cosine",
                       dr=DRConfig(delay_p=0.8, wall_fric=(0.10, 0.90)))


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
    v = evaluate_policy(th, SPEC, keys, S=8, seed=5151, recover=True, contact_w=4.0, dt=0.025, hold=2, **CONDS[cond])
    return name, cond, {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}


if __name__ == "__main__":
    with ProcessPoolExecutor(2) as ex:
        thetas = dict(zip((0, 1), ex.map(train, (0, 1))))
    print("trained", flush=True)
    sel = {}
    with ProcessPoolExecutor(2) as ex:
        for name, cond, r in ex.map(ev, [(s, thetas[s], TEST, "tm2020_nominal") for s in (0, 1)]):
            m = np.array(r["medians"]); sel[name] = {"mean_finished": float(np.mean(m[np.isfinite(m)])), "finished": int(np.isfinite(m).sum()), **r}
    pick = min((0, 1), key=lambda s: (-sel[s]["finished"], sel[s]["mean_finished"]))
    print("selection on test set:", {s: (sel[s]["finished"], round(sel[s]["mean_finished"], 3)) for s in sel}, "-> seed", pick, flush=True)
    old = load_any_policy("runs/editions/tm2020/policy.json")
    jobs = [(n, th, FRESH, c) for n, th in (("candidate", thetas[pick]), ("old_default", np.asarray(old["theta"]))) for c in CONDS]
    res = {}
    with ProcessPoolExecutor(4) as ex:
        for name, cond, r in ex.map(ev, jobs):
            res.setdefault(name, {})[cond] = r
    summary, ok_any, bad = {}, False, 0
    for c in CONDS:
        ci = paired_ci(res["candidate"][c]["medians"], res["old_default"][c]["medians"])
        summary[c] = ci
        if ci["ci95"][0] > 0: bad += 10                      # significantly slower somewhere: reject
        if ci["ci95"][1] < 0: ok_any = True
        if ci["a_dnf_only"] > ci["b_dnf_only"]: bad += 1
        print(f"candidate - old {c}: {ci['mean_diff_s']:+.2f} [{ci['ci95'][0]:+.2f}, {ci['ci95'][1]:+.2f}] n={ci['n']} "
              f"DNF only cand/old {ci['a_dnf_only']}/{ci['b_dnf_only']}", flush=True)
    promote = ok_any and bad <= 1
    out = {"selection": {str(k): {kk: v for kk, v in d.items() if kk in ("finished", "mean_finished")} for k, d in sel.items()}, "picked_seed": pick,
           "confirmation": summary, "raw": res, "promote": promote, "environment": "sim"}
    json.dump(out, open(os.path.join(OUT, "results.json"), "w"), default=float, indent=1)
    if promote:
        save_policy2("runs/editions/tm2020/policy_v3.json", thetas[pick], SPEC, {
            "config": cfg_for(pick).to_dict(), "environment": "sim", "status": "tested-in-sim (NOT verified on the real game)",
            "selected_by": "seed picked on the 21-track test set; confirmed on 64 fresh tracks vs runs/editions/tm2020/policy.json",
            "confirmation": {c: {k: summary[c][k] for k in ("n", "mean_diff_s", "ci95", "a_dnf_only", "b_dnf_only")} for c in summary},
            "replaces": "runs/editions/tm2020/policy.json (kept unchanged)"})
    print("PROMOTE" if promote else "KEEP OLD DEFAULT", flush=True)
