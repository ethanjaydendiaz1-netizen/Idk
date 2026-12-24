"""One pre-registered training round (simulator only). Used by the 24-hour campaign (runs/campaign/queue.sh).

  1. Train the new seeds (resumable checkpoints). Optionally add already-trained candidates (--reuse).
  2. SELECT among all candidates: most of the 21 test tracks (700000-700020) finished, then the lowest mean lap,
     under the edition's nominal conditions.
  3. CONFIRM the selected one on 64 FRESH tracks (--fresh-lo .. +63; every round gets its own new range) against the
     edition's CURRENT default policy (read from velocity/editions.py when this step runs), under 3 conditions.
  4. PROMOTE only if: significantly faster in at least one condition, significantly slower in none, and it does not fail
     more tracks that the default finishes than the other way round (one condition may break this).
     Promotion saves the new policy file and points the edition's default at it. The old file is never touched.
Usage: python runs/campaign/round.py --name NAME --edition tmnf|tm2020 --seeds 0,1 --fresh-lo 700213 [options]"""
import argparse, json, os, re, sys, time
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
import numpy as np
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
sys.path.insert(0, ROOT)
os.chdir(ROOT)
from velocity.learning.nn2 import PolicySpec, load_any_policy, save_policy2
from velocity.learning.nn_train2 import TrainConfig, DRConfig, train_es2, evaluate_policy
from velocity.learning.nn_bench import paired_ci
from velocity.sim.vehicle import VehicleParams

VP = replace(VehicleParams(), reverse_a=8.0, exact_rotation=True)
TEST = list(range(700_000, 700_021))
ED = {
    "tmnf": dict(mode="digital", decision=0.02, dt=0.02, hold=1, train_dr=lambda: DRConfig(wall_fric=(0.10, 0.90)),
                 conds=lambda: {"nominal": {"vp": VP}, "harsh_wall": {"vp": replace(VP, wall_fric=0.9)},
                                "latency": {"vp": VP, "dr": DRConfig(delay_p=1.0, vehicle={}, mu_scale=(1, 1), wall_fric=(0.1, 0.1),
                                                                     obs_noise=0.0, hw_scale=(1, 1), bias_frac=0.0)}}),
    "tm2020": dict(mode="analog", decision=0.05, dt=0.025, hold=2, train_dr=lambda: DRConfig(delay_p=0.8, wall_fric=(0.10, 0.90)),
                   conds=lambda: {"tm2020_nominal": {"vp": VP}, "tm2020_latency_dr": {"vp": VP, "dr": DRConfig(delay_p=0.8)},
                                  "harsh_wall": {"vp": replace(VP, wall_fric=0.9)}}),
}


def args():
    p = argparse.ArgumentParser()
    p.add_argument("--name", required=True); p.add_argument("--edition", choices=list(ED), required=True)
    p.add_argument("--seeds", default="0,1"); p.add_argument("--seed-offset", type=int, default=0, help="TrainConfig.seed = offset + seed")
    p.add_argument("--gens", type=int, default=300); p.add_argument("--pop", type=int, default=384); p.add_argument("--hidden", default="64,64")
    p.add_argument("--lr", type=float, default=0.02); p.add_argument("--sigma", type=float, default=0.05)
    p.add_argument("--reuse", default="", help="comma list of already-trained theta .npy files (same spec) to include in selection")
    p.add_argument("--fresh-lo", type=int, required=True); p.add_argument("--promote-to", required=True)
    return p.parse_args()


A = args()
E = ED[A.edition]
SPEC = PolicySpec(hidden=tuple(int(h) for h in A.hidden.split(",")), action_mode=E["mode"], decision_dt=E["decision"])
OUT = os.path.join(ROOT, "runs", "campaign", A.name)
os.makedirs(OUT, exist_ok=True)
FRESH = list(range(A.fresh_lo, A.fresh_lo + 64))
CONDS = E["conds"]()
SEEDS = [int(s) for s in A.seeds.split(",") if s != ""]


def cfg_for(seed, workers):
    return TrainConfig(spec=SPEC, generations=A.gens, popsize=A.pop, tracks_per_gen=4, scenarios=2, contact_w=4.0, dt=E["dt"], hold=E["hold"],
                       workers=workers, seed=A.seed_offset + seed, vehicle=VP, recover=True, schedule="cosine", dr=E["train_dr"](),
                       lr=A.lr, sigma=A.sigma)


def train(job):
    seed, workers = job
    path = os.path.join(OUT, f"s{seed}_theta.npy")
    if not os.path.exists(path):
        log = open(os.path.join(OUT, f"s{seed}.log"), "a", encoding="utf-8")
        th, hist = train_es2(cfg_for(seed, workers), checkpoint=os.path.join(OUT, f"s{seed}.ckpt.json"),
                             log=lambda s: (log.write(s + "\n"), log.flush()))
        np.save(path, th)
        json.dump(hist, open(os.path.join(OUT, f"s{seed}_history.json"), "w", encoding="utf-8"), default=float)
    return path


def ev(job):
    name, th, keys, cond = job
    v = evaluate_policy(th, SPEC if th.size == SPEC.n_params else load_any_policy(name)["spec"], keys, S=8, seed=7373, recover=True,
                        contact_w=4.0, dt=E["dt"], hold=E["hold"], **CONDS[cond])
    return name, cond, {"medians": [x["median"] for x in v], "finish": [x["finish_rate"] for x in v]}


def current_default():
    src = open(os.path.join(ROOT, "velocity", "editions.py"), encoding="utf-8").read()
    m = re.search(rf'"{A.edition}": Edition\(.*?policy="([^"]+)"', src, re.S)
    return m.group(1)


def point_default_to(path):
    p = os.path.join(ROOT, "velocity", "editions.py")
    src = open(p, encoding="utf-8").read()
    old = current_default()
    pat = rf'("{A.edition}": Edition\(.*?policy=")([^"]+)(")'
    new_src, n = re.subn(pat, lambda m: m.group(1) + path + m.group(3), src, count=1, flags=re.S)
    assert n == 1
    open(p, "w", encoding="utf-8").write(new_src)
    return old


if __name__ == "__main__":
    t0 = time.time()
    print(f"[{A.name}] {A.edition} hidden={SPEC.hidden} pop={A.pop} gens={A.gens} seeds={SEEDS} reuse={A.reuse or '-'} fresh={FRESH[0]}-{FRESH[-1]}", flush=True)
    workers = max(1, 4 // max(1, len(SEEDS)))
    with ProcessPoolExecutor(max(1, len(SEEDS))) as ex:
        paths = list(ex.map(train, [(s, workers) for s in SEEDS])) if SEEDS else []
    cands = {os.path.relpath(p, ROOT): np.load(p) for p in paths + [x for x in A.reuse.split(",") if x]}
    print(f"[{A.name}] trained in {(time.time() - t0) / 3600:.2f} h; candidates: {list(cands)}", flush=True)
    nominal = list(CONDS)[0]
    sel = {}
    with ProcessPoolExecutor(4) as ex:
        for name, _, r in ex.map(ev, [(n, th, TEST, nominal) for n, th in cands.items()]):
            m = np.array(r["medians"]); sel[name] = {"finished": int(np.isfinite(m).sum()), "mean_finished": float(np.mean(m[np.isfinite(m)]))}
    base_path = current_default()
    base = load_any_policy(base_path)
    same = [n for n, th in cands.items() if np.array_equal(np.ravel(th), np.ravel(base["theta"]))]
    for n in same:                                             # the default itself is not a candidate against itself
        sel[n]["is_current_default"] = True
    pool = [n for n in sel if n not in same]
    pick = min(pool, key=lambda n: (-sel[n]["finished"], sel[n]["mean_finished"])) if pool else None
    best_any = min(sel, key=lambda n: (-sel[n]["finished"], sel[n]["mean_finished"]))
    print(f"[{A.name}] selection on the test set: {json.dumps(sel)} -> {pick}", flush=True)
    if pick is None or best_any in same:
        why = "no candidate other than the current default" if pick is None else f"the current default ranks first on the test set ({best_any})"
        json.dump({"name": A.name, "selection": sel, "picked": None, "baseline": base_path, "promote": False, "reason": why,
                   "environment": "sim", "hours": (time.time() - t0) / 3600}, open(os.path.join(OUT, "results.json"), "w", encoding="utf-8"), indent=1)
        print(f"[{A.name}] KEEP {base_path}: {why}", flush=True)
        sys.exit(0)
    jobs = [("candidate", cands[pick], FRESH, c) for c in CONDS] + [(base_path, np.asarray(base["theta"]), FRESH, c) for c in CONDS]
    res = {}
    with ProcessPoolExecutor(4) as ex:
        for name, cond, r in ex.map(ev, jobs):
            res.setdefault("candidate" if name == "candidate" else "default", {})[cond] = r
    summary, faster, slower, worse = {}, False, False, 0
    for c in CONDS:
        ci = paired_ci(res["candidate"][c]["medians"], res["default"][c]["medians"])
        if "ci95" not in ci:                                   # no track finished by both: cannot be better
            fa = int(np.sum(np.isfinite(res["candidate"][c]["medians"]))); fb = int(np.sum(np.isfinite(res["default"][c]["medians"])))
            ci = {"n": 0, "mean_diff_s": float("nan"), "ci95": [float("nan"), float("nan")], "a_dnf_only": 64 - fa, "b_dnf_only": 64 - fb}
            slower = True
        summary[c] = ci
        slower |= ci["ci95"][0] > 0; faster |= ci["ci95"][1] < 0; worse += ci["a_dnf_only"] > ci["b_dnf_only"]
        print(f"[{A.name}] candidate - default ({base_path}) {c}: {ci['mean_diff_s']:+.2f} [{ci['ci95'][0]:+.2f}, {ci['ci95'][1]:+.2f}] "
              f"n={ci['n']} DNF only cand/default {ci['a_dnf_only']}/{ci['b_dnf_only']}", flush=True)
    promote = faster and not slower and worse <= 1
    out = {"name": A.name, "edition": A.edition, "args": vars(A), "selection": sel, "picked": pick, "baseline": base_path,
           "fresh_tracks": [FRESH[0], FRESH[-1]], "confirmation": summary, "raw": res, "promote": promote, "environment": "sim",
           "hours": (time.time() - t0) / 3600}
    json.dump(out, open(os.path.join(OUT, "results.json"), "w", encoding="utf-8"), default=float, indent=1)
    if promote:
        save_policy2(A.promote_to, cands[pick], SPEC, {
            "config": cfg_for(0, 1).to_dict(), "environment": "sim", "status": "tested-in-sim (NOT verified on the real game)",
            "selected_by": f"{pick}, picked on the 21-track test set; confirmed on 64 fresh tracks {FRESH[0]}-{FRESH[-1]} vs {base_path}",
            "confirmation": {c: {k: summary[c][k] for k in ("n", "mean_diff_s", "ci95", "a_dnf_only", "b_dnf_only")} for c in summary},
            "replaces": f"{base_path} (kept unchanged)", "campaign_round": A.name})
        old = point_default_to(os.path.relpath(A.promote_to, ROOT).replace(os.sep, "/"))
        print(f"[{A.name}] PROMOTE: {A.edition} default {old} -> {A.promote_to}", flush=True)
    else:
        print(f"[{A.name}] KEEP {base_path}", flush=True)
