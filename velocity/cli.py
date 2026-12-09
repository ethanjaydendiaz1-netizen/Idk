"""velocity CLI. Every command works offline on the surrogate simulator; nothing here touches a game."""
from __future__ import annotations
import argparse, json, os, sys, time
import numpy as np


def _dirs(out):
    os.makedirs(out, exist_ok=True)
    return out


def cmd_report(a):
    from .integration.base import render_report
    txt = render_report()
    print(txt)


def cmd_tricks(a):
    from .tricks.catalog import as_markdown
    print(as_markdown())


def cmd_audit(a):
    from .sim import tracks
    from .discovery.audit import TrackAuditor
    w = tracks.get(a.track)
    r = TrackAuditor(w).run()
    print(f"track {a.track}: centreline cost {r.centerline_cost:.0f}, cheapest gate-valid ground path {r.ground_cost:.0f} (saving {r.ground_saving_m:.0f} audit-m)")
    for g in r.offcorridor_segments:
        print(f"  off-corridor section: ({g['entry'][0]:.0f},{g['entry'][1]:.0f}) -> ({g['exit'][0]:.0f},{g['exit'][1]:.0f}), {g['length']:.0f} m, skips {g['skipped_route_m']:.0f} m of route")
    for u in r.unguarded:
        print(f"  unguarded stretch: gate {u['from_gate']}->{u['to_gate']} {u['length']:.0f} m (median spacing {u['median_spacing']:.0f})")
    for f in r.open_flanks:
        print(f"  open gate flank: gate {f['gate']} at ({f['end'][0]:.0f},{f['end'][1]:.0f})")
    for j in r.jumps:
        print(f"  jump candidate: gap {j.gap:.0f} m, clear at {j.u_min:.1f}..{j.u_max:.1f} m/s, run-up reaches {j.attainable:.1f} m/s, min airtime {j.min_airtime:.2f}s, feasible={j.feasible}")
    if r.jump_cost is not None:
        print(f"  with jump edge: cost {r.jump_cost:.0f} (saving {r.jump_saving_m:.0f} audit-m vs ground)")


def cmd_baseline(a):
    from .sim import tracks
    from .sim.vehicle import VehicleParams
    from .track.route import Route
    from .control.line_policy import LineParamSpace
    from .learning.evaluate import RouteEvaluator, Scenarios
    w = tracks.get(a.track); r = Route.intended(w); sp = LineParamSpace(r)
    res = RouteEvaluator(w, r, VehicleParams(), sp, Scenarios.make(1)).detailed(sp.default(g_scale=0.7))
    print(json.dumps({"track": a.track, "completion_s": float(res.time[0, 0]), "avg_speed_ms": float(r.length / res.time[0, 0]), "wall_hits": int(res.hits[0, 0]),
                      "airtime_s": float(res.air[0, 0])}, indent=1))


def cmd_hunt(a):
    from .sim import tracks
    from .sim.vehicle import VehicleParams
    from .knowledge.kb import KnowledgeBase
    from .discovery.exploit_engine import ExploitEngine
    from .track.route import Route
    from .learning.evaluate import Scenarios, optimize_route, RouteEvaluator
    out = _dirs(a.out)
    w, vp = tracks.get(a.track), VehicleParams()
    kb = KnowledgeBase(os.path.join(out, f"{a.track}_kb.sqlite"))
    eng = ExploitEngine(w, vp, kb)
    rep = eng.audit(); hyps = eng.hypotheses(rep)
    base = Route.intended(w)
    print(f"[{a.track}] conventional route: optimising ({a.generations} gens)...")
    z, f, _, sp, _ = optimize_route(w, base, vp, Scenarios.make(3, seed=5), generations=a.generations, popsize=12)
    res = RouteEvaluator(w, base, vp, sp, Scenarios.make(8, seed=1)).detailed(z)
    baseline = {"times": res.time[0], "air": float(res.air.mean())}
    print(f"  conventional median {np.median(res.time):.3f}s, airtime {baseline['air']:.2f}s")
    summary = {"track": a.track, "baseline_median": float(np.median(res.time)), "hypotheses": []}
    for h in hyps:
        pred = eng.predict(h, base, Scenarios.make(1))
        r = eng.test(h, baseline, generations=a.generations, popsize=12)
        print(f"  {h.title}: model predicted {pred:+.2f}s | measured median {r['median_time']:.3f}s (gain {r['gain_s']:+.2f}s), finish {r['finish_rate']:.0%}, airtime {r['airtime']:.2f}s")
        print(f"    airtime policy: {r['airtime_policy']}\n    flags: {r['flags']}")
        summary["hypotheses"].append({"title": h.title, "kind": h.kind, "predicted_gain_s": pred, **{k: v for k, v in r.items() if k in ("median_time", "finish_rate", "airtime", "verdict", "gain_s", "flags", "airtime_policy")}})
    with open(os.path.join(out, f"{a.track}_hunt.json"), "w") as fh:
        json.dump(summary, fh, indent=1, default=str)
    with open(os.path.join(out, f"{a.track}_KNOWLEDGE.md"), "w") as fh:
        fh.write(kb.export_markdown())
    print(f"  wrote {out}/{a.track}_hunt.json and {a.track}_KNOWLEDGE.md  (environment=sim: not Trackmania findings)")


def cmd_airtime(a):
    from .sim import tracks
    from .sim.vehicle import VehicleParams
    from .discovery.exploit_engine import ExploitEngine
    from .discovery.airtime import study_jump
    from .knowledge.kb import KnowledgeBase
    from .learning.evaluate import Scenarios, optimize_route, RouteEvaluator
    w, vp = tracks.get("jump"), VehicleParams()
    eng = ExploitEngine(w, vp, KnowledgeBase()); rep = eng.audit(); h = eng.hypotheses(rep)[0]
    z, f, _, sp, ev = optimize_route(w, h.route, vp, Scenarios.make(3, seed=2), generations=a.generations, popsize=12)
    ev8 = RouteEvaluator(w, h.route, vp, sp, Scenarios.make(6, seed=3))
    rows = study_jump(ev8, z, sp, [46, 50, 55, 60, 70, 80])
    j = rep.jumps[0]
    print(f"gap {j.gap:.0f} m, clears at >= {j.u_min:.1f} m/s, theoretical minimum airtime {j.min_airtime:.2f}s")
    print("v_jump  airbrake  finish  median_time  airtime")
    for r in rows:
        print(f"{r['v_jump']:6.0f}  {str(r['airbrake']):8s}  {r['finish_rate']:5.0%}  {r['median_time']:10.3f}  {r['airtime']:7.2f}")


def cmd_compete(a):
    from .sim import tracks
    from .sim.vehicle import VehicleParams
    from .track.route import Route
    from .learning.presets import run_competition
    w = tracks.get(a.track); r = Route.intended(w)
    out = run_competition(w, r, VehicleParams(), generations=a.generations, popsize=12)
    print("policy                              finish  median   p90    hits  air")
    for n, t in sorted(out["table"].items(), key=lambda kv: kv[1]["median"]):
        print(f"{n:36s} {t['finish_rate']:5.0%}  {t['median']:7.3f} {t['p90']:7.3f} {t['hits']:5.1f} {t['air']:4.2f}")
    print("best on held-out scenarios:", out["best"])


def cmd_calibrate(a):
    from dataclasses import replace
    from .integration.sim_adapter import SimGame
    from .sim.vehicle import VehicleParams
    from .physics.calibration import run_protocols, fit, open_world
    truth = replace(VehicleParams(), a0=12.0, lat_g=24.0, brake=28.0, tire_c=10.0, tau_r=0.1)   # hidden 'real game'
    logs = run_protocols(SimGame(open_world(), truth, dt=0.01, t_max=30))
    cal = fit(logs, VehicleParams(), generations=a.generations)
    print(f"{len(logs)} protocol logs; multi-step prediction loss {cal.loss_before:.4f} -> {cal.loss_after:.4f}")
    for n in VehicleParams.CALIBRATABLE:
        print(f"  {n:10s} hidden {getattr(truth, n):9.4f}  fitted {getattr(cal.params, n):9.4f}  sensitivity {cal.sensitivity[n]:8.3f}")
    print("poorly identified (needs better experiments):", cal.poorly_identified)


def cmd_loop(a):
    import tempfile
    from .sim import tracks
    from .sim.vehicle import VehicleParams
    from .knowledge.kb import KnowledgeBase
    from .research.champions import ChampionRegistry
    from .research.loop import ImprovementLoop
    w = tracks.get(a.track)
    kb = KnowledgeBase(); reg = ChampionRegistry(tempfile.mkdtemp())
    lp = ImprovementLoop(w, VehicleParams(), kb, reg)
    print("bootstrap:", lp.bootstrap(generations=a.generations))
    for _ in range(a.cycles):
        print(json.dumps(lp.cycle(generations=a.generations), default=str))
    print("champion history:", reg.history(w.name))


def cmd_status(a):
    from .status import render_markdown
    print(render_markdown())


def cmd_bench(a):
    from .sim import tracks
    from .perf import benchmark_throughput
    r = benchmark_throughput(tracks.get("tech"))
    print("batch  car-steps/s   speedup vs batch 1")
    for x in r["rows"]:
        print(f"{x['batch']:5d}  {x['car_steps_per_s']:11.0f}   {x['speedup_vs_batch1']:8.1f}x")
    print(f"cpu cores: {r['cpu_count']}; gpu: {r['gpu']}")


def cmd_dashboard(a):
    from .dashboard import render, serve
    if a.serve:
        print(f"serving http://127.0.0.1:{a.port} (Ctrl-C to stop)"); serve(a.root, a.track, a.port); return
    out = os.path.join(a.root, "dashboard.html")
    with open(out, "w") as f:
        f.write(render(a.root, a.track))
    print("wrote", out)


def cmd_research(a):
    from .research.engine import ResearchEngine
    eng = ResearchEngine(a.root, a.track, generations=a.generations, popsize=10, S=10, workers=a.workers)
    print("bootstrap:", eng.bootstrap().get("decision", "exists"))
    for i in range(a.cycles):
        out = eng.cycle(budget_k_rollouts=a.budget, seed=500 + i)
        print(f"cycle {i+1}: lap {out['lap_time']:.2f}s | generated {out['generated']} | ran {len(out['completed'])} | skipped {len(out['skipped'])} | champion v{out['champion_version']}")
        for sk in out["skipped"]:
            print("   skipped:", sk)
        for pr in out["promotions"]:
            print("   promotion:", pr)
    print("compute:", eng.store.compute_totals())


def cmd_integrate(a):
    import numpy as np
    from .sim import tracks
    from .sim.vehicle import VehicleParams
    from .track.route import Route
    from .control.line_policy import LineParamSpace
    from .learning.presets import optimize_preset, PRESETS
    from .learning.evaluate import Scenarios
    from .research.ranking import PolicyPool, PolicyEntry, Competition
    from .research.transfer import integrate_strategy, dependency_matrix, transfer_matrix
    w, vp = tracks.get(a.track), VehicleParams(); r = Route.intended(w); sp = LineParamSpace(r); pool = PolicyPool()
    for n in ("conservative", "aggressive", "cornering"):
        res = optimize_preset(w, r, vp, Scenarios.make(3, seed=11), PRESETS[n], generations=a.generations, popsize=12)
        pool.add(PolicyEntry.single(n, res["z"], r.length, origin=f"preset:{n}"))
    comp = Competition(w, r, vp, sp, pool, S=10); comp.evaluate()
    print("ranking:"); [print("  ", x["rank"], x["name"], f"{x['median']:.3f}s std {x['std']:.3f}") for x in comp.rank(persist=False)]
    print("specialists:", [(s["policy"], s["section"], round(s["gain_s"], 2)) for s in comp.specialists()[:4]])
    out = integrate_strategy(comp, generations=a.generations, popsize=10)
    print(f"predicted sum of best sections {out['predicted_sum_of_best_sections']:.3f}s; actual stitched {out['actual_stitched_median']:.3f}s; dependency cost {out['dependency_cost_s']:+.3f}s")
    for row in out["rows"]:
        print(f"   {row['name']:26s} median {row['median']:.3f}s  vs best single: {row['vs_best_single']} ({row['gain_vs_best_single_s']:+.3f}s)")
    dm = dependency_matrix(comp, pool["aggressive"])
    print("section coupling (std of section-j time when only section-i is perturbed):")
    for i, row in enumerate(dm["coupling_std_s"]):
        print("   ", i, [round(x, 3) for x in row], f"downstream/own = {dm['downstream_ratio'][i]:.2f}")
    tm = transfer_matrix(comp, S=8)
    print("transfers:", {k: sum(1 for t in tm if t["verdict"] == k) for k in ("helps", "no_effect", "hurts")}, "of", len(tm), "tested")


def cmd_verify(a):
    from .research.store import ResearchStore
    from .research.runner import ExperimentRunner
    st = ResearchStore(a.root)
    recs, bad = st.all_experiments()
    rec = [r for r in recs if r.get("status") == "completed" and r["spec"]["kind"] != "hypothesis"]
    if not rec:
        print("no re-executable experiments"); return
    target = rec[-1] if a.exp_id == "latest" else next(r for r in rec if r["id"] == a.exp_id)
    out = ExperimentRunner(st, {"track": target["track"], "vp": target["config"]["vehicle"], "base_z": target["base_z"], "cfg": {}, "policies": {}}).verify(target["id"])
    print({k: out[k] for k in ("verifies", "identical", "max_abs_diff")})


def cmd_switch(a):
    import numpy as np
    from .sim import tracks
    from .sim.vehicle import VehicleParams
    from .track.route import Route
    from .control.line_policy import LineParamSpace
    from .control.switcher import drive_hybrid
    from .learning.evaluate import Scenarios, optimize_route
    w, vp = tracks.get("tech"), VehicleParams(); r = Route.intended(w); sp = LineParamSpace(r)
    z0 = sp.default(g_scale=0.85)
    zo, *_ = optimize_route(w, r, vp, Scenarios.make(3, seed=5), generations=a.generations, popsize=12, space=sp)
    rng = np.random.default_rng(3)
    print("disturbance (dy m, dpsi rad, u m/s) | untuned line | untuned+MPC | OPTIMISED line | OPTIMISED+MPC")
    for k in range(5):
        init = {"dy": float(rng.uniform(-7, 7)), "dpsi": float(rng.uniform(-0.7, 0.7)), "u": float(rng.uniform(0, 35))}
        row = [drive_hybrid(w, r, vp, z, sp, init, use_mpc=m)["time"] for z in (z0, zo) for m in (False, True)]
        print(f"({init['dy']:5.1f},{init['dpsi']:5.2f},{init['u']:4.1f}) | " + " | ".join(f"{t:8.2f}" for t in row))


def _tracks_for(spec):
    from .sim import tracks
    from .sim.procedural import random_track
    from .track.route import Route
    out = []
    for item in spec.split(","):
        item = item.strip()
        if item.startswith("random:"):
            a, b = item[7:].split("-")
            out += [random_track(i) for i in range(int(a), int(b) + 1)]
        else:
            out.append(tracks.get(item))
    return [(w, Route.intended(w)) for w in out]


def cmd_learn(a):
    from .sim.vehicle import VehicleParams
    from .learning.nn_train import train_es, save_policy
    os.makedirs(a.out, exist_ok=True)
    train, val = _tracks_for(a.train), _tracks_for(a.val) if a.val else None
    print(f"training a neural-network policy by evolution strategies on {[w.name for w, _ in train]} (resumes from {a.out}/checkpoint.json if present)")
    theta, hist = train_es(train, VehicleParams(), generations=a.generations, popsize=a.popsize, S=2, seed=a.seed, val_every=10, val_tracks=val,
                           checkpoint=os.path.join(a.out, "checkpoint.json"))
    save_policy(os.path.join(a.out, "policy.json"), theta, {"train": a.train, "val": a.val, "generations": a.generations, "seed": a.seed})
    print("saved", os.path.join(a.out, "policy.json"))


def cmd_learn_eval(a):
    import numpy as np
    from .sim.vehicle import VehicleParams
    from .control.line_policy import LineParamSpace
    from .learning.nn_train import load_policy, validate
    from .learning.evaluate import RouteEvaluator, Scenarios, optimize_route
    vp = VehicleParams()
    theta, meta = load_policy(a.policy)
    print(f"policy {a.policy} (trained on {meta.get('train', meta.get('train_seeds', meta.get('track')))}); evaluated on tracks it NEVER saw, 8 fresh scenarios each")
    print("track        | learned NN          | hand-built line (untuned) | hand-built line (CMA-ES tuned on THIS track)")
    for w, r in _tracks_for(a.test):
        nn = validate(theta, [(w, r)], vp, S=8, seed=31337)[0]
        sp = LineParamSpace(r); scen = Scenarios.make(8, seed=31337)
        ev = RouteEvaluator(w, r, vp, sp, scen)
        u = ev.detailed(sp.default(g_scale=0.8))
        zt, *_ = optimize_route(w, r, vp, Scenarios.make(3, seed=5), generations=a.tune_generations, popsize=12, space=sp)
        t = ev.detailed(zt)
        f = lambda res: f"{np.median(res.time):6.2f}s {res.finished.mean():4.0%} hits {res.hits.mean():4.0f}" if res.finished.any() else "DNF"
        print(f"{w.name:12s} | {nn['median']:6.2f}s {nn['finish_rate']:4.0%} hits {nn['hits']:4.0f} | {f(u):25s} | {f(t)}")


def cmd_deploy_check(a):
    """Prove the trained network drives through the GameInterface exactly as it did in training (the path a real backend uses)."""
    import numpy as np
    from .sim.vehicle import VehicleParams
    from .integration.sim_adapter import SimGame
    from .learning.nn_policy import NNController, rollout_on_game, RouteFeatures
    from .learning.nn_train import load_policy, NNEvaluator
    from .learning.evaluate import Scenarios
    vp = VehicleParams(); theta, _ = load_policy(a.policy)
    for w, r in _tracks_for(a.test):
        ref = NNEvaluator(w, r, vp, Scenarios.make(1), dt=0.02).run(theta)["time"][0, 0]
        got = rollout_on_game(SimGame(w, vp, dt=0.02), NNController(r, theta, mu=RouteFeatures.from_world(w, r).mu))
        print(f"{w.name:12s} batch-training path {ref:.3f}s | via GameInterface {got['time']:.3f}s | identical: {bool(ref == got["time"] or abs(ref - got["time"]) < 1e-6)}")


def main(argv=None):
    p = argparse.ArgumentParser(prog="velocity", description="Project Velocity (offline surrogate-simulator CLI)")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("report").set_defaults(f=cmd_report)
    sub.add_parser("tricks").set_defaults(f=cmd_tricks)
    for name, f in (("audit", cmd_audit), ("baseline", cmd_baseline), ("hunt", cmd_hunt), ("compete", cmd_compete), ("loop", cmd_loop)):
        s = sub.add_parser(name); s.add_argument("track", choices=["tech", "cut", "jump"]); s.set_defaults(f=f)
        s.add_argument("--generations", type=int, default=20); s.add_argument("--cycles", type=int, default=2); s.add_argument("--out", default="runs")
    sub.add_parser("status").set_defaults(f=cmd_status)
    sub.add_parser("bench").set_defaults(f=cmd_bench)
    s = sub.add_parser("dashboard"); s.add_argument("root"); s.add_argument("--track", default="tech"); s.add_argument("--serve", action="store_true"); s.add_argument("--port", type=int, default=8765); s.set_defaults(f=cmd_dashboard)
    s = sub.add_parser("research"); s.add_argument("root"); s.add_argument("--track", default="tech", choices=["tech", "cut", "jump"]); s.add_argument("--cycles", type=int, default=2)
    s.add_argument("--generations", type=int, default=8); s.add_argument("--workers", type=int, default=1); s.add_argument("--budget", type=float, default=1.5); s.set_defaults(f=cmd_research)
    s = sub.add_parser("integrate"); s.add_argument("track", choices=["tech", "cut", "jump"]); s.add_argument("--generations", type=int, default=8); s.set_defaults(f=cmd_integrate)
    s = sub.add_parser("verify"); s.add_argument("root"); s.add_argument("exp_id", nargs="?", default="latest"); s.set_defaults(f=cmd_verify)
    s = sub.add_parser("switch"); s.add_argument("--generations", type=int, default=12); s.set_defaults(f=cmd_switch)
    s = sub.add_parser("learn"); s.add_argument("--train", default="random:100-105"); s.add_argument("--val", default="random:200-202"); s.add_argument("--out", default="runs/nn_policy")
    s.add_argument("--generations", type=int, default=120); s.add_argument("--popsize", type=int, default=48); s.add_argument("--seed", type=int, default=1); s.set_defaults(f=cmd_learn)
    s = sub.add_parser("learn-eval"); s.add_argument("policy"); s.add_argument("--test", default="random:300-304,tech"); s.add_argument("--tune-generations", type=int, default=12); s.set_defaults(f=cmd_learn_eval)
    s = sub.add_parser("deploy-check"); s.add_argument("policy"); s.add_argument("--test", default="random:300-301,tech"); s.set_defaults(f=cmd_deploy_check)
    s = sub.add_parser("airtime"); s.add_argument("--generations", type=int, default=15); s.set_defaults(f=cmd_airtime)
    s = sub.add_parser("calibrate"); s.add_argument("--generations", type=int, default=40); s.set_defaults(f=cmd_calibrate)
    a = p.parse_args(argv)
    a.f(a)


if __name__ == "__main__":
    main()
