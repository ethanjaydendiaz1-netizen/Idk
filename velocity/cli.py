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
    with open(os.path.join(out, f"{a.track}_hunt.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=1, default=str)
    with open(os.path.join(out, f"{a.track}_KNOWLEDGE.md"), "w", encoding="utf-8") as fh:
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
    with open(out, "w", encoding="utf-8") as f:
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


def cmd_learn2(a):
    """Robust v2 training (domain randomisation, fresh tracks every generation, analog or digital/TMNF-key actions)."""
    from .learning.nn2 import PolicySpec, save_policy2
    from .learning.nn_train2 import TrainConfig, DRConfig, train_es2
    os.makedirs(a.out, exist_ok=True)
    sim_dt, hold = a.sim_dt or 0.02, a.hold or 1
    spec = PolicySpec(hidden=tuple(int(h) for h in a.hidden.split(",")), action_mode=a.mode, decision_dt=round(sim_dt * hold, 9),
                      features=a.features, symmetric=a.symmetric)
    tier = None
    if a.pc:                                          # PC-strength preset (velocity/learning/hardware.py); explicit flags still win
        from .learning import hardware
        tier = hardware.get(a.pc)
    popsize = a.popsize if a.popsize is not None else (tier.popsize if tier else 192)
    workers = a.workers if a.workers is not None else (tier.workers if tier else min(os.cpu_count() or 1, 8))
    chunks = a.chunks if a.chunks is not None else (tier.chunks if tier else 1)
    cfg = TrainConfig(spec=spec, generations=a.generations, popsize=popsize, tracks_per_gen=a.tracks_per_gen, workers=workers, seed=a.seed,
                      dr=DRConfig(enabled=not a.no_dr, wall_fric=tuple(float(v) for v in a.wall_fric.split(",")), wall_e=tuple(float(v) for v in a.wall_e.split(",")),
                                  delay_p=0.5 if a.delay_p is None else a.delay_p),
                      sigma=a.sigma, lr=a.lr, contact_w=a.contact_w, schedule=a.schedule, dt=sim_dt, hold=hold)
    logf = open(os.path.join(a.out, "train.log"), "a", encoding="utf-8")
    def log(s):
        print(s, flush=True); logf.write(s + "\n"); logf.flush()
    if a.vehicle:
        from .sim.vehicle import VehicleParams
        cfg.vehicle = VehicleParams().with_vector(list(json.load(open(a.vehicle))["params"].values()), list(json.load(open(a.vehicle))["params"].keys()))
        log(f"nominal vehicle from {a.vehicle}: {cfg.vehicle}")
    if a.reverse > 0:
        from dataclasses import replace as _rep
        from .sim.vehicle import VehicleParams
        cfg.vehicle = _rep(cfg.vehicle or VehicleParams(), reverse_a=a.reverse)
        log(f"reverse gear on: reverse_a={a.reverse} (brake at standstill reverses, as in TMNF; value is a hypothesis)")
    if a.exact_rotation:
        from dataclasses import replace as _rep2
        from .sim.vehicle import VehicleParams
        cfg.vehicle = _rep2(cfg.vehicle or VehicleParams(), exact_rotation=True)
        log("exact rotation on: no Euler speed gain while yawing (recommended for new training)")
    cfg.recover = a.recover
    cfg.hard_replay = a.hard_replay
    cfg.chunks, cfg.guided_k = chunks, a.guided_k
    if tier:
        from .learning import hardware
        from dataclasses import replace as _rt
        e = hardware.estimate(_rt(tier, popsize=popsize, workers=workers, chunks=chunks), cfg.generations, cfg.tracks_per_gen, cfg.scenarios)
        log(f"PC tier '{tier.key}': population {popsize}, {workers} workers, {chunks} chunk(s) per track ({tier.tested}); "
            f"{e['laps']:,} laps, roughly {e['hours_est']:.1f} h on {e['cores_used']} cores (estimate)")
    cfg.track_gen = a.tracks or ("v3" if a.features == "v3" else "v2")
    if a.recover:
        log("stuck recovery (velocity.learning.recovery) is in the training loop")
    log(f"learn2: {json.dumps(cfg.to_dict())}")
    theta, hist = train_es2(cfg, checkpoint=os.path.join(a.out, "checkpoint.json"), log=log)
    save_policy2(os.path.join(a.out, "policy.json"), theta, spec, {"config": cfg.to_dict(), "selected_by": "validation tracks (seeds 600000+)",
                                                                   "environment": "sim", "history": hist})
    log("saved " + os.path.join(a.out, "policy.json"))


def cmd_shortcut_lab(a):
    """Find, prune, drive and rank shortcuts per checkpoint segment on a simulator track (glitchless: map geometry only)."""
    from .learning.nn_train2 import track_for
    from .discovery.shortcut_lab import ShortcutLab
    w, _, _ = track_for(a.track)
    lab = ShortcutLab(w, log=print)
    lab.find()
    rep = lab.run(generations=a.generations, popsize=a.popsize, seed=a.seed, S_confirm=a.S)
    print(f"\n{rep['world']}  [{rep['category']}]  reference lap {rep['reference_lap_median']:.2f}s (simulator)")
    for c in rep["candidates"]:
        print(f"  {c['id']:<14} {c['status']:<34} {c['reason']}")
    if rep.get("combined"):
        cb = rep["combined"]
        print(f"  combined {'+'.join(cb['uses'])}: median {cb['median']:.2f}s, finish {cb['finish_rate']:.0%}, {cb['verdict_vs_reference']}")
    os.makedirs(a.out, exist_ok=True)
    out = os.path.join(a.out, f"shortcut_lab_{rep['world']}.json")
    json.dump(rep, open(out, "w", encoding="utf-8"), indent=1, default=float)
    print("wrote", out, "(simulator hypotheses: confirm in the game before trusting any of it)")


def cmd_route_chain(a):
    """Shortcut finder + chain combinations + refinement, with fallback to the optimised reference line (simulator, glitchless)."""
    from dataclasses import replace as _rep
    from .learning.nn2 import load_any_policy
    from .learning.nn_train2 import track_for
    from .sim.vehicle import VehicleParams
    from .discovery.route_chain import RouteChainSearch
    P = load_any_policy(a.policy); c = P["meta"].get("config", {})
    vp = VehicleParams()
    if c.get("vehicle"):
        vp = _rep(vp, **{k: v for k, v in c["vehicle"].items() if hasattr(vp, k)})
    key = int(a.track) if str(a.track).isdigit() else a.track
    w = track_for(key)[0]
    rc = RouteChainSearch(w, P["theta"], P["spec"], vp, dt=float(c.get("dt", 0.02)), recover=bool(c.get("recover", True)), S=a.S, log=print)
    rep = rc.run(beam=a.beam, max_depth=a.depth, max_refine=a.refine, iters_per_segment=a.iters, K=a.K, seed=a.seed)
    print(f"\n{rep['world']} [{rep['category']}] choice: {rep['choice']} {'+'.join(rep['chosen_ids'])} -> refined lap {rep['chosen_refined_lap']:.3f}s (simulator)")
    for d in rep["decisions"]:
        print("  *", d)
    os.makedirs(a.out, exist_ok=True)
    out = os.path.join(a.out, f"route_chain_{rep['world']}.json")
    json.dump(rep, open(out, "w", encoding="utf-8"), indent=1, default=float)
    snap, A = rc.refined_inputs.get(tuple(rep["chosen_ids"]), (None, None))
    if A is not None:
        np.save(os.path.join(a.out, f"route_chain_{rep['world']}_inputs.npy"), A)
    print("wrote", out)


def cmd_bruteforce(a):
    """Optimisation engine: segment-by-segment input bruteforce of a policy's lap (deterministic simulator)."""
    from dataclasses import replace as _rep
    from .learning.nn2 import load_any_policy
    from .learning.nn_train2 import rollout_batch, track_for
    from .learning.evaluate import Scenarios
    from .sim.vehicle import BatchSim, VehicleParams
    from .optimise.segment_bruteforce import bruteforce
    P = load_any_policy(a.policy); th, spec = P["theta"], P["spec"]
    c = P["meta"].get("config", {})
    vp = VehicleParams()
    if c.get("vehicle"):
        vp = _rep(vp, **{k: v for k, v in c["vehicle"].items() if hasattr(vp, k)})
    key = int(a.track) if str(a.track).isdigit() else a.track
    w = track_for(key)[0]
    dt = float(c.get("dt", 0.02)) * int(c.get("hold", 1))
    r = rollout_batch(np.atleast_2d(th), key, spec, Scenarios.make(1), None, vp=vp, dt=float(c.get("dt", 0.02)), hold=int(c.get("hold", 1)),
                      recover=bool(c.get("recover", False)), record=True)
    if not np.isfinite(r["time"][0][0]):
        print("the policy does not finish this track: nothing to optimise"); sys.exit(2)
    A = r["trace"][0][:, 3:5]
    if int(c.get("hold", 1)) != 1:
        print("note: inputs are optimised per simulator tick, finer than the policy's decision period")
    sim = BatchSim(w, vp, 1, float(c.get("dt", 0.02)), 1e9); sim.reset()
    res = bruteforce(w, vp, sim.snapshot(), A, float(c.get("dt", 0.02)), iters_per_segment=a.iters, K=a.K, digital=spec.action_mode == "digital",
                     seed=a.seed, log=print)
    os.makedirs(a.out, exist_ok=True)
    out = os.path.join(a.out, f"bruteforce_{w.name}.json")
    d = res.to_dict(); d.update({"policy": a.policy, "track": str(key), "policy_lap": float(r["time"][0][0])})
    json.dump(d, open(out, "w", encoding="utf-8"), indent=1, default=float)
    np.save(os.path.join(a.out, f"bruteforce_{w.name}_inputs.npy"), res.actions)
    print(f"{w.name}: {res.start_time:.3f}s -> {res.best_time:.3f}s ({res.start_time - res.best_time:+.3f}s) after {res.evaluations} replays; wrote {out}")


def cmd_edition_export(a):
    from .editions import export
    print("exported", export(a.edition_key, a.dest), "- in that folder: pip install -e . then python -m velocity ... (defaults to", a.edition_key + ")")


def cmd_edition_info(a):
    from .editions import EDITIONS, default_edition
    cur = a.edition or default_edition()
    for k, e in EDITIONS.items():
        print(f"{'*' if k == cur else ' '} {k:7s} {e.title}\n          game={e.game} port={e.port} actions={e.action_mode} decision={e.decision_dt*1000:.0f} ms "
              f"(sim {e.sim_dt*1000:.0f} ms x {e.hold}) delay_p={e.delay_p} deterministic={e.deterministic}\n          {e.notes}")


def cmd_speed_anomalies(a):
    """Scan logged laps for map spots with unexplained speed gains (candidate imperfections). Hypotheses only."""
    from .integration.real_run import load_lap_logs, load_route
    from .discovery.speed_anomaly import find_speed_anomalies, trial_plan
    from .sim.vehicle import VehicleParams
    vp = VehicleParams()
    if a.vehicle:
        d = json.load(open(a.vehicle))["params"]
        vp = vp.with_vector(list(d.values()), list(d.keys()))
    laps = load_lap_logs(a.run_dir)
    route = load_route(a.route)
    cands, diag = find_speed_anomalies(laps, route, vp, min_laps=a.min_laps)
    print(f"{len(laps)} laps, threshold {diag.get('threshold_ms_per_step', float('nan')):.3f} m/s per step; {len(cands)} candidate spot(s)")
    for c in cands:
        print(" -", trial_plan(c))
    out = os.path.join(a.run_dir, "speed_anomalies.json")
    json.dump({"diagnostics": diag, "candidates": [c.to_dict() for c in cands], "vehicle": a.vehicle or "default (uncalibrated)",
               "status": "hypotheses only; a controlled in-game trial must confirm a completion-time gain"}, open(out, "w", encoding="utf-8"), indent=1)
    print("wrote", out)


def cmd_nn_bench(a):
    """Held-out benchmark of v2 policies vs fair baselines under several conditions (surrogate simulator only)."""
    from .learning.nn2 import load_any_policy
    from .learning.nn_bench import run_bench, render_markdown
    from .learning.nn_train2 import SEED_RANGES
    pols, v1 = {}, {}
    for p in a.policies.split(","):
        d = load_any_policy(p)
        name = os.path.basename(os.path.dirname(p)) or p
        (pols if d["kind"] == "v2" else v1)[name if d["kind"] == "v2" else f"v1:{name}"] = d if d["kind"] == "v2" else d["theta"]
    lo = SEED_RANGES["test"][0]
    from .learning.nn_train2 import keys_for
    keys = keys_for([lo + i for i in range(a.tracks)], a.gen) + [k for k in a.extra.split(",") if k]
    from dataclasses import replace as _rep
    from .sim.vehicle import VehicleParams
    res = run_bench(pols, keys, S=a.S, tune_generations=a.tune_generations, v1_policies=v1, vp=_rep(VehicleParams(), reverse_a=a.reverse))
    os.makedirs(a.out, exist_ok=True)
    json.dump(res, open(os.path.join(a.out, "bench.json"), "w", encoding="utf-8"), indent=1, default=float)
    md = render_markdown(res); open(os.path.join(a.out, "BENCH.md"), "w", encoding="utf-8").write(md); print(md)


# ---------------------------------------------------------------- real game (TMNF + TMInterface + Linesight Python_Link.as)
def _tmnf_game(a, world_for_mock=None):
    """Real backend unless --mock (then a mock plugin over the surrogate simulator; logged as environment='mock')."""
    from .integration.tmnf_linesight import TMNFGame, LinesightTMIClient, GameFrame, tminterface_state_parser
    frame = GameFrame.load(a.frame) if getattr(a, "frame", None) and os.path.exists(a.frame) else None
    if getattr(a, "mock", None):
        from .integration.mock_linesight import MockLinesightPlugin, mock_state_parser
        from .learning.nn_train2 import track_for
        w = world_for_mock if world_for_mock is not None else track_for(int(a.mock) if str(a.mock).isdigit() else a.mock)[0]
        m = MockLinesightPlugin(w); m.start()
        return TMNFGame(LinesightTMIClient(m.port), frame=frame, parser=mock_state_parser, environment="mock", action_period_ms=a.period)
    return TMNFGame(LinesightTMIClient(a.port, a.host), frame=frame, parser=tminterface_state_parser, environment="real",
                    action_period_ms=a.period, map_path=getattr(a, "map", None))


def _tm2020_game(a, world_for_mock=None, initial_heading=None):
    """TM2020 through the 'TMRL grab data' Openplanet plugin + vgamepad; --mock runs a mock plugin over the simulator."""
    from .integration.tm2020_grabdata import TM2020Game, GrabDataClient
    from .integration.tmnf_linesight import GameFrame
    frame = GameFrame.load(a.frame) if getattr(a, "frame", None) and os.path.exists(a.frame) else None
    if getattr(a, "mock", None):
        from .integration.mock_grabdata import MockGrabDataPlugin, MockPad, ScaledClock
        from .learning.nn_train2 import track_for
        w = world_for_mock if world_for_mock is not None else track_for(int(a.mock) if str(a.mock).isdigit() else a.mock)[0]
        clock, pad = ScaledClock(1.0), MockPad()
        m = MockGrabDataPlugin(w, pad, clock); m.start()
        return TM2020Game(GrabDataClient(port=m.port, clock=clock), pad=pad, frame=frame, period_s=a.period / 1000.0,
                          environment="mock", initial_heading=initial_heading)
    return TM2020Game(GrabDataClient(a.host, a.port), frame=frame, period_s=a.period / 1000.0, environment="real",
                      initial_heading=initial_heading)


def _game(a, world_for_mock=None, initial_heading=None):
    if getattr(a, "game", "tmnf") == "tm2020":
        if a.port == 8478:
            a.port = 9000
        return _tm2020_game(a, world_for_mock, initial_heading)
    return _tmnf_game(a, world_for_mock)


def _route_heading(route_path):
    import numpy as _np
    from .integration.real_run import load_route
    r = load_route(route_path)
    d = r.pts[min(3, len(r.pts) - 1)] - r.pts[0]
    return float(_np.arctan2(d[1], d[0]))


def cmd_real_probe(a):
    from .integration.tmnf_linesight import probe_frame
    from .sim import tracks
    g = _game(a, tracks.get("proving_ground") if a.mock else None)
    if a.game == "tm2020":
        from .integration.tm2020_grabdata import probe_frame_tm2020
        fr = probe_frame_tm2020(g)
    else:
        fr = probe_frame(g)
    if not fr.probed:
        print("probe evidence too weak; frame NOT saved. Use a map with >=150 m of free flat road after the start."); sys.exit(2)
    fr.save(a.out); print("saved", a.out); g.close()


def cmd_real_record(a):
    from .integration.real_run import record_reference, save_route
    g = _game(a)
    if a.game == "tm2020" and not a.mock:
        g.passive = True                 # you drive with your own keyboard/controller; the virtual pad stays untouched
    if g.frame is None or not g.frame.probed:
        print("run `velocity real-probe` first (frame unknown)"); sys.exit(2)
    print("Drive ONE clean lap yourself now (or load a replay's inputs in TMInterface). The engine only observes.")
    ctl = None
    if a.mock:                          # nobody can drive the mock: use the simulator line follower as the "human"
        from .policy_api import LineFollowerPolicy
        from .learning.nn_train2 import track_for
        w, r, _ = track_for(int(a.mock) if str(a.mock).isdigit() else a.mock); ctl = LineFollowerPolicy(w, r)
    route, info = record_reference(g, a.halfw, name=a.name, controller=ctl)
    save_route(a.out, route, {**info, "halfw_is_user_estimate": True, "map": a.map, "frame": a.frame})
    print(f"saved reference route {a.out}: {route.length:.0f} m, lap {info['time']}s, environment={info['environment']}"); g.close()


def cmd_real_run(a):
    from .integration.real_run import RunLogger, run_laps, run_header, load_route
    from .policy_api import NNPolicy
    g = _game(a, initial_heading=_route_heading(a.route) if a.game == "tm2020" else None)
    if g.frame is None or not g.frame.probed:
        print("run `velocity real-probe` first (frame unknown)"); sys.exit(2)
    route = load_route(a.route)
    pol = NNPolicy(a.policy, route, mu=None, hold=1)
    spec = pol.policy["spec"]
    if spec is not None and abs(spec.decision_dt * 1000 - a.period) > 1e-6:
        print(f"policy decides every {spec.decision_dt*1000:.0f} ms but --period is {a.period} ms"); sys.exit(2)
    if a.game == "tmnf" and (spec is None or spec.action_mode != "digital"):
        print("WARNING: analog policy on a keys-only backend: its steering will be thresholded to keys")
    lg = RunLogger(a.root, a.label, run_header(g, a.policy, {"route": a.route, "laps_requested": a.laps}))
    res = run_laps(g, pol, laps=a.laps, logger=lg)
    fin = [r["time"] for r in res if r["finished"]]
    print(f"{len(fin)}/{len(res)} laps finished; times {fin}; logs in {lg.dir} (environment={lg.header['environment']})"); g.close()


def cmd_real_optimise(a):
    """TMNF only: in-game input bruteforce from a real-run lap (rewind + replay; deterministic). TOOL-ASSISTED, offline only."""
    from .optimise.game_bruteforce import load_actions, game_bruteforce, save_result
    from .integration.real_run import run_header
    if a.game == "tm2020":
        print("real-optimise needs a deterministic game with exact rewind: TMNF + TMInterface. TM2020 has neither."); sys.exit(2)
    A = load_actions(a.lap_csv, a.period)
    g = _game(a)
    if g.frame is None or not g.frame.probed:
        print("run `velocity real-probe` first (frame unknown)"); sys.exit(2)
    if a.speed != 1.0 and not a.mock:
        g.reset(); g.c.set_speed(a.speed)                          # TMInterface game speed, as Linesight uses it
    print(f"optimising {len(A)} steps from {a.lap_csv}: {a.iters} tries per checkpoint segment. Keep the game window open;"
          " do not touch it. Ctrl+C stops (the best inputs so far are in --out).")
    os.makedirs(a.out, exist_ok=True)
    res = game_bruteforce(g, A, dt=a.period / 1000.0, iters_per_segment=a.iters, max_len=a.max_len, seed=a.seed,
                          checkpoint_path=os.path.join(a.out, "inputs_partial.npy"))
    save_result(a.out, res, run_header(g, None, {"source_lap": a.lap_csv, "iters_per_segment": a.iters, "seed": a.seed}), a.period)
    print(f"{res.start_time:.3f}s -> {res.best_time:.3f}s ({res.start_time - res.best_time:.3f}s faster, {res.evaluations} replays, "
          f"{res.suspect_rejected} suspect runs rejected, {res.wall_s/60:.1f} min); saved {a.out} (environment={res.environment})")
    g.close()


def cmd_real_finetune(a):
    """TMNF: evolve a trained policy on ONE map in the game (exact, repeatable laps). Saves a MAP-SPECIFIC policy."""
    from .learning.real_finetune import real_finetune
    from .learning.nn2 import save_policy2
    from .integration.real_run import load_route, run_header
    from .policy_api import NNPolicy
    if a.game == "tm2020":
        print("real-finetune needs laps that repeat exactly from reset (TMNF + TMInterface). TM2020 runs in real time and does not."); sys.exit(2)
    g = _game(a)
    if g.frame is None or not g.frame.probed:
        print("run `velocity real-probe` first (frame unknown)"); sys.exit(2)
    pol = NNPolicy(a.policy, load_route(a.route), mu=None, hold=1)
    if pol.policy["kind"] != "v2":
        print("real-finetune needs a v2 policy"); sys.exit(2)
    if a.speed != 1.0 and not a.mock:
        g.reset(); g.c.set_speed(a.speed)
    os.makedirs(a.out, exist_ok=True)
    print(f"fine-tuning {a.policy} on this map: {a.generations} generations x {2 * a.pairs + 1} laps. Do not touch the game; "
          "Ctrl+C stops, and the same command resumes.")
    res = real_finetune(g, pol.ctl, pol.policy["theta"], generations=a.generations, pairs=a.pairs, sigma=a.sigma, lr=a.lr, seed=a.seed,
                        checkpoint=os.path.join(a.out, "finetune_ckpt.npz"))
    hdr = run_header(g, a.policy, {"route": a.route})
    meta = {**pol.policy.get("meta", {}), "environment": hdr["environment"], "map_specific": True, "route": a.route,
            "finetuned_from": a.policy, "finetune": {k: v for k, v in res.items() if k != "best_theta"},
            "status": f"fine-tuned in {hdr['environment']} on ONE map; not a general policy; tool-assisted, offline only"}
    save_policy2(os.path.join(a.out, "policy.json"), res["best_theta"], pol.policy["spec"], meta)
    st, be = res["start"], res["best"]
    fmt = lambda r: f"{r['time']:.3f}s" if r["finished"] else f"DNF ({r['gates']} checkpoints)"
    print(f"{fmt(st)} -> {fmt(be)} after {res['laps_driven']} laps; saved {os.path.join(a.out, 'policy.json')} (map-specific, environment={hdr['environment']})")
    g.close()


def cmd_real_pipeline(a):
    """TMNF, one command: AI lap -> (optional) fine-tune on this map -> in-game input bruteforce -> confirmation replay."""
    import numpy as _np
    from .learning.real_finetune import real_finetune
    from .learning.nn2 import save_policy2
    from .optimise.game_bruteforce import game_bruteforce, save_result, OpenLoopController
    from .integration.real_run import load_route, run_header, run_laps, RunLogger
    from .policy_api import NNPolicy
    if a.game == "tm2020":
        print("real-pipeline is TMNF only (needs exact rewind and repeatable laps)."); sys.exit(2)
    g = _game(a)
    if g.frame is None or not g.frame.probed:
        print("run `velocity real-probe` first (frame unknown)"); sys.exit(2)
    if a.speed != 1.0 and not a.mock:
        g.reset(); g.c.set_speed(a.speed)
    os.makedirs(a.out, exist_ok=True)
    pol = NNPolicy(a.policy, load_route(a.route), mu=None, hold=1)
    stages = []

    class _Rec:                                         # records the digital actions the policy commands (the lap's inputs)
        def __init__(s, inner): s.inner, s.A = inner, []
        def reset(s): s.inner.reset(); s.A = []
        def act(s, st):
            c = s.inner.act(st)
            s.A.append((1.0 if c.steer > 0.5 else -1.0 if c.steer < -0.5 else 0.0, -1.0 if c.brake > 0.5 else 1.0 if c.gas > 0.5 else 0.0))
            return c
    rec = _Rec(pol.ctl)
    r = run_laps(g, rec, laps=1)[0]
    stages.append(("AI policy lap", r["time"] if r["finished"] else None))
    if a.finetune_generations > 0:
        ft = real_finetune(g, pol.ctl, pol.policy["theta"], generations=a.finetune_generations, pairs=a.pairs, seed=a.seed,
                           checkpoint=os.path.join(a.out, "finetune_ckpt.npz"))
        save_policy2(os.path.join(a.out, "finetuned_policy.json"), ft["best_theta"], pol.policy["spec"],
                     {**pol.policy.get("meta", {}), "map_specific": True, "finetuned_from": a.policy, "environment": g.environment})
        pol.ctl.theta = ft["best_theta"][None]
        r = run_laps(g, rec, laps=1)[0]
        stages.append(("after in-game fine-tune", r["time"] if r["finished"] else None))
    if not r["finished"]:
        print("the AI does not finish this map; nothing to optimise. Stages:", stages); g.close(); sys.exit(3)
    res = game_bruteforce(g, _np.array(rec.A), dt=a.period / 1000.0, iters_per_segment=a.iters, seed=a.seed,
                          checkpoint_path=os.path.join(a.out, "inputs_partial.npy"))
    save_result(a.out, res, run_header(g, a.policy, {"pipeline": True}), a.period)
    stages.append(("after in-game input bruteforce", res.best_time))
    lg = RunLogger(a.root, "pipeline_confirm", run_header(g, None, {"inputs": os.path.join(a.out, "inputs.npy")}))
    rc = run_laps(g, OpenLoopController(res.actions), laps=1, logger=lg)[0]
    stages.append(("confirmation replay (logged)", rc["time"] if rc["finished"] else None))
    json.dump({"stages": stages, "environment": g.environment, "category": "tool-assisted (TAS): offline only, never submit"},
              open(os.path.join(a.out, "pipeline.json"), "w", encoding="utf-8"), indent=1)
    print(f"\n{'stage':34s} lap time   (environment={g.environment})")
    for name, t in stages:
        print(f"{name:34s} " + (f"{t:.3f}s" if t is not None else "DNF"))
    print(f"saved {a.out}; confirmation log {lg.dir}")
    g.close()


def cmd_real_replay(a):
    """Drive saved inputs (inputs.npy from real-optimise) through the game and log the laps like real-run."""
    import numpy as _np
    from .optimise.game_bruteforce import OpenLoopController
    from .integration.real_run import RunLogger, run_laps, run_header
    g = _game(a)
    if g.frame is None or not g.frame.probed:
        print("run `velocity real-probe` first (frame unknown)"); sys.exit(2)
    lg = RunLogger(a.root, a.label, run_header(g, None, {"inputs": a.inputs, "category": "tool-assisted replay of fixed inputs"}))
    res = run_laps(g, OpenLoopController(_np.load(a.inputs)), laps=a.laps, logger=lg)
    fin = [r["time"] for r in res if r["finished"]]
    print(f"{len(fin)}/{len(res)} replays finished; times {fin}; logs in {lg.dir} (environment={lg.header['environment']})"); g.close()


def cmd_real_compare(a):
    from .integration.real_run import load_lap_logs, compare_to_sim
    logs = load_lap_logs(a.run_dir)
    hdr = json.load(open(os.path.join(a.run_dir, "header.json")))
    dt = (hdr.get("action_period_ms") or 20) / 1000.0
    r = compare_to_sim(logs, dt=dt, H=a.horizon, fit_generations=a.generations)
    r.pop("_calibration")
    r["environment"] = hdr.get("environment")
    json.dump(r, open(os.path.join(a.run_dir, "sim_compare.json"), "w", encoding="utf-8"), indent=1, default=float)
    print(json.dumps(r, indent=1, default=float))


def cmd_relay(a):
    from .integration.real_run import relay
    lh, lp = a.listen.rsplit(":", 1); th, tp = a.target.rsplit(":", 1)
    relay(lh, int(lp), th, int(tp))


def cmd_real_calibrate(a):
    """Physics protocols through the real adapter (keys only: full steer), then fit + identifiability. Needs a FLAT, OPEN map."""
    from .physics.calibration import run_protocols, fit
    from .sim import tracks
    g = _game(a, tracks.get("proving_ground") if a.mock else None)
    if g.frame is None or not g.frame.probed:
        print("run `velocity real-probe` first (frame unknown)"); sys.exit(2)
    logs = run_protocols(g, dt=a.period / 1000.0, speeds=tuple(float(v) for v in a.speeds.split(",")), steers=(1.0,))
    cal = fit(logs, dt=a.period / 1000.0, generations=a.generations)
    from .sim.vehicle import VehicleParams
    kept_default = cal.loss_after > cal.loss_before              # the CMA-ES fit is not guaranteed to beat its start point
    params = VehicleParams() if kept_default else cal.params
    out = {"environment": g.environment, "params": {k: float(getattr(params, k)) for k in VehicleParams.CALIBRATABLE}, "kept_default_params": kept_default,
           "loss_before": cal.loss_before, "loss_after": cal.loss_after, "sensitivity": cal.sensitivity, "poorly_identified": cal.poorly_identified,
           "protocols": [lg["name"] for lg in logs], "note": "fit of the SURROGATE's parameters to this backend; the surrogate's structure is not Trackmania's"}
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    json.dump(out, open(a.out, "w", encoding="utf-8"), indent=1)
    print(json.dumps(out, indent=1)); g.close()


def _utf8_console():
    """Windows consoles default to cp1252: printing "->", Greek letters etc. would crash. Replace what cannot be shown."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def main(argv=None):
    _utf8_console()
    from .editions import default_edition, EDITIONS
    pre = argparse.ArgumentParser(add_help=False); pre.add_argument("--edition", choices=sorted(EDITIONS), default=None)
    known, _ = pre.parse_known_args(argv)
    edition = known.edition or default_edition()
    p = argparse.ArgumentParser(prog="velocity", description="Project Velocity (offline surrogate-simulator CLI)"
                                + (f" - {EDITIONS[edition].title}" if edition else ""))
    p.add_argument("--edition", choices=sorted(EDITIONS), default=edition,
                   help="tmnf / tm2020: game-specific defaults for learn2 and real-* (see `velocity editions`)")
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
    s = sub.add_parser("doctor", help="check this machine before training / the first real-game run (read-only)"); s.add_argument("--no-ports", action="store_true")
    s.set_defaults(f=lambda a: print(__import__("velocity.doctor", fromlist=["report"]).report(__import__("velocity.doctor", fromlist=["checks"]).checks(probe_ports=not a.no_ports))))
    s = sub.add_parser("hardware", help="training presets by PC strength (bigger populations for stronger PCs)"); s.add_argument("--generations", type=int, default=300)
    s.set_defaults(f=lambda a: print(__import__("velocity.learning.hardware", fromlist=["table"]).table(a.generations)))
    s = sub.add_parser("deploy-check"); s.add_argument("policy"); s.add_argument("--test", default="random:300-301,tech"); s.set_defaults(f=cmd_deploy_check)
    s = sub.add_parser("airtime"); s.add_argument("--generations", type=int, default=15); s.set_defaults(f=cmd_airtime)
    s = sub.add_parser("calibrate"); s.add_argument("--generations", type=int, default=40); s.set_defaults(f=cmd_calibrate)
    s = sub.add_parser("learn2", help="robust v2 neural-network training (see docs/LEARNING.md)"); s.add_argument("--out", default="runs/nn2_policy")
    s.add_argument("--mode", choices=["analog", "digital"], default="digital"); s.add_argument("--generations", type=int, default=300)
    s.add_argument("--popsize", type=int, default=None, help="ES population (antithetic pairs); bigger = better gradient, slower (default 192, or the --pc tier's)"); s.add_argument("--tracks-per-gen", type=int, default=4); s.add_argument("--workers", type=int, default=None, help="worker processes (default: CPU count, max 8, or the --pc tier's; on a 2-core Mac this is 2)")
    s.add_argument("--pc", default=None, help="PC-strength preset: auto, laptop2, quad, desktop8, workstation16, server32 (sets population, workers, chunks; see `velocity hardware`)")
    s.add_argument("--chunks", type=int, default=None, help="split each track's population into this many parallel tasks (lets more than 4 cores work)")
    s.add_argument("--guided-k", type=int, default=0, help="guided ES subspace size (0 = off; no gain shown in the A/B)")
    s.add_argument("--seed", type=int, default=0); s.add_argument("--hidden", default="64,64"); s.add_argument("--no-dr", action="store_true")
    s.add_argument("--sigma", type=float, default=0.05); s.add_argument("--lr", type=float, default=0.02)
    s.add_argument("--wall-fric", default="0.1,0.5", help="training wall-friction range (recipe B: 0.3,0.9)"); s.add_argument("--wall-e", default="0,0", help="wall bounce range (recipe B: 0,0.3)")
    s.add_argument("--vehicle", default=None, help="calibration.json from real-calibrate: train around the FITTED vehicle"); s.add_argument("--contact-w", type=float, default=2.0); s.add_argument("--schedule", choices=["constant", "cosine"], default="constant")
    s.add_argument("--reverse", type=float, default=0.0, help="reverse-gear acceleration (m/s^2); 0 = off (recipe C: 8)")
    s.add_argument("--recover", action="store_true", help="train with the hand-written stuck recovery in the loop")
    s.add_argument("--sim-dt", type=float, default=None, help="simulator tick (default 0.02; TM2020 edition 0.025)")
    s.add_argument("--hold", type=int, default=None, help="sim ticks per decision (default 1; TM2020 edition 2 -> 50 ms decisions)")
    s.add_argument("--delay-p", type=float, default=None, help="share of scenarios whose actions arrive one decision late (default 0.5)")
    s.add_argument("--hard-replay", type=int, default=0, help="adaptive exploration: tracks per generation drawn from recently failed ones (e.g. 1)")
    s.add_argument("--features", choices=["v2", "v3"], default="v2", help="v3 = sees the map (wall rays + shortest-path field): can learn shortcuts; SIMULATOR-ONLY until map import exists")
    s.add_argument("--exact-rotation", action="store_true", help="remove the simulator's integration speed gain while turning (recommended)")
    s.add_argument("--symmetric", action="store_true", help="mirror-equivariant network: left and right corners share everything learned")
    s.add_argument("--tracks", choices=["v2", "v3"], default=None, help="procedural generator (default: v3 when --features v3)"); s.set_defaults(f=cmd_learn2)
    s = sub.add_parser("shortcut-lab", help="find/prune/drive/rank shortcuts per checkpoint segment (simulator, glitchless)")
    s.add_argument("track", help="sim track key, e.g. cut, jump, v3:12"); s.add_argument("--generations", type=int, default=14)
    s.add_argument("--popsize", type=int, default=12); s.add_argument("--seed", type=int, default=0)
    s.add_argument("--S", type=int, default=8, help="confirmation scenarios; below 8 every verdict is 'inconclusive'")
    s.add_argument("--out", default="runs/shortcut_lab"); s.set_defaults(f=cmd_shortcut_lab)
    s = sub.add_parser("bruteforce", help="optimisation engine: segment-by-segment input bruteforce of a policy lap (deterministic sim; TMNF-style)")
    s.add_argument("policy"); s.add_argument("track"); s.add_argument("--iters", type=int, default=40, help="mutation rounds per segment")
    s.add_argument("--K", type=int, default=32, help="candidates per round"); s.add_argument("--seed", type=int, default=0)
    s.add_argument("--out", default="runs/optimise"); s.set_defaults(f=cmd_bruteforce)
    s = sub.add_parser("route-chain", help="find shortcuts, chain combinations, refine; fall back to the optimised reference line (simulator, glitchless)")
    s.add_argument("policy", help="v2-feature policy that drives explicit routes, e.g. runs/nn2/digitalC_s0/policy.json"); s.add_argument("track")
    s.add_argument("--S", type=int, default=8); s.add_argument("--beam", type=int, default=3); s.add_argument("--depth", type=int, default=4)
    s.add_argument("--refine", type=int, default=3, help="chains to refine before falling back to the reference line")
    s.add_argument("--iters", type=int, default=20); s.add_argument("--K", type=int, default=32); s.add_argument("--seed", type=int, default=0)
    s.add_argument("--out", default="runs/route_chain"); s.set_defaults(f=cmd_route_chain)
    s = sub.add_parser("edition-export", help="standalone copy of the engine for one game (TMNF or TM2020)")
    s.add_argument("edition_key", choices=["tmnf", "tm2020"]); s.add_argument("dest"); s.set_defaults(f=cmd_edition_export)
    sub.add_parser("editions", help="list the TMNF / TM2020 editions and their defaults").set_defaults(f=cmd_edition_info)
    s = sub.add_parser("speed-anomalies", help="find map spots with unexplained speed gains in logged real laps (hypotheses)")
    s.add_argument("run_dir"); s.add_argument("--route", required=True); s.add_argument("--vehicle", default=None, help="calibration.json")
    s.add_argument("--min-laps", type=int, default=2); s.set_defaults(f=cmd_speed_anomalies)
    s = sub.add_parser("nn-bench", help="held-out multi-condition benchmark of learned policies"); s.add_argument("policies", help="comma-separated policy.json paths")
    s.add_argument("--tracks", type=int, default=20); s.add_argument("--extra", default="tech"); s.add_argument("--S", type=int, default=8)
    s.add_argument("--tune-generations", type=int, default=40); s.add_argument("--out", default="runs/nn2/bench")
    s.add_argument("--reverse", type=float, default=0.0, help="drive EVERY method with this reverse-gear acceleration (TMNF reverses on brake)")
    s.add_argument("--gen", choices=["v2", "v3"], default="v2", help="test-track generator (v3 = shortcut-rich)"); s.set_defaults(f=cmd_nn_bench)
    def _real(name, help_):
        s = sub.add_parser(name, help=help_)
        s.add_argument("--host", default="127.0.0.1"); s.add_argument("--port", type=int, default=8478, help="TMInterface `custom_port`")
        s.add_argument("--period", type=int, default=20, help="decision period in ms (multiple of 10)"); s.add_argument("--frame", default="runs/real/frame.json")
        s.add_argument("--mock", default=None, help="dry run against a MOCK plugin over the simulator on this track (seed or name)")
        s.add_argument("--game", choices=["tmnf", "tm2020"], default=EDITIONS[edition].game if edition else "tmnf",
                       help="tmnf: TMInterface + Linesight plugin (port 8478); tm2020: Openplanet 'TMRL grab data' plugin + vgamepad (port 9000, real time)")
        return s
    s = _real("real-probe", "measure the game's coordinate frame (needs flat free road after the start)"); s.add_argument("--out", default="runs/real/frame.json"); s.set_defaults(f=cmd_real_probe)
    s = _real("real-record", "record a reference lap (you drive) as the policy's route"); s.add_argument("--halfw", type=float, required=True, help="your estimate of the road half-width (m)")
    s.add_argument("--name", default="reference"); s.add_argument("--map", default=None); s.add_argument("--out", default="runs/real/route.json"); s.set_defaults(f=cmd_real_record)
    s = _real("real-run", "drive full laps with a trained policy and log everything"); s.add_argument("policy"); s.add_argument("--route", default="runs/real/route.json")
    s.add_argument("--laps", type=int, default=5); s.add_argument("--label", default="policy"); s.add_argument("--root", default="runs/real"); s.add_argument("--map", default=None); s.set_defaults(f=cmd_real_run)
    s = _real("real-calibrate", "physics protocols on a flat open map -> fitted simulator parameters"); s.add_argument("--out", default="runs/real/calibration.json")
    s.add_argument("--speeds", default="25,45"); s.add_argument("--generations", type=int, default=40); s.set_defaults(f=cmd_real_calibrate)
    s = _real("real-optimise", "TMNF: make a real-run lap faster IN THE GAME by rewind + input bruteforce (tool-assisted, offline only)")
    s.add_argument("lap_csv", help="starting inputs of a FINISHED lap: real-run's lap_NNN.csv, a TMInterface input script (.txt), or inputs.npy"); s.add_argument("--iters", type=int, default=60, help="tries per checkpoint segment")
    s.add_argument("--max-len", type=int, default=12); s.add_argument("--seed", type=int, default=0)
    s.add_argument("--speed", type=float, default=1.0, help="TMInterface game speed during the search (e.g. 10; the game still waits for every decision)")
    s.add_argument("--out", default="runs/real/optimised"); s.set_defaults(f=cmd_real_optimise)
    s = _real("real-finetune", "TMNF: evolve a policy on ONE map in the game (exact repeatable laps) -> map-specific policy")
    s.add_argument("policy"); s.add_argument("--route", default="runs/real/route.json"); s.add_argument("--generations", type=int, default=30)
    s.add_argument("--pairs", type=int, default=8, help="antithetic pairs per generation (laps per generation = 2*pairs+1)")
    s.add_argument("--sigma", type=float, default=0.01); s.add_argument("--lr", type=float, default=0.003); s.add_argument("--seed", type=int, default=0)
    s.add_argument("--speed", type=float, default=1.0, help="TMInterface game speed (e.g. 10)"); s.add_argument("--out", default="runs/real/finetuned")
    s.set_defaults(f=cmd_real_finetune)
    s = _real("real-pipeline", "TMNF in one go: AI lap -> fine-tune on this map -> in-game input bruteforce -> logged confirmation")
    s.add_argument("policy"); s.add_argument("--route", default="runs/real/route.json"); s.add_argument("--finetune-generations", type=int, default=20)
    s.add_argument("--pairs", type=int, default=8); s.add_argument("--iters", type=int, default=60); s.add_argument("--seed", type=int, default=0)
    s.add_argument("--speed", type=float, default=1.0); s.add_argument("--out", default="runs/real/pipeline"); s.add_argument("--root", default="runs/real")
    s.set_defaults(f=cmd_real_pipeline)
    s = _real("real-replay", "drive saved inputs (real-optimise's inputs.npy) through the game and log them")
    s.add_argument("inputs"); s.add_argument("--laps", type=int, default=1); s.add_argument("--label", default="replay"); s.add_argument("--root", default="runs/real")
    s.set_defaults(f=cmd_real_replay)
    s = sub.add_parser("real-compare", help="how well the simulator predicts a logged run (and fitted parameters)"); s.add_argument("run_dir")
    s.add_argument("--horizon", type=int, default=25); s.add_argument("--generations", type=int, default=30); s.set_defaults(f=cmd_real_compare)
    s = sub.add_parser("relay", help="TCP relay inside the Windows VM (plugin listens on 127.0.0.1 only)"); s.add_argument("--listen", default="0.0.0.0:8479"); s.add_argument("--target", default="127.0.0.1:8478"); s.set_defaults(f=cmd_relay)
    if edition:                                       # edition defaults; anything given on the command line still wins
        ed = EDITIONS[edition]
        d = ed.learn2_defaults()
        sub.choices["learn2"].set_defaults(mode=d["mode"], sim_dt=d["sim_dt"], hold=d["hold"], delay_p=d["delay_p"],
                                           reverse=d["reverse"], recover=d["recover"], exact_rotation=d["exact_rotation"],
                                           out=f"runs/editions/{edition}/my_policy")
        for name in ("real-probe", "real-record", "real-run", "real-calibrate", "real-optimise", "real-replay", "real-finetune", "real-pipeline"):
            sub.choices[name].set_defaults(period=ed.period_ms, port=ed.port)
    a = p.parse_args(argv)
    a.f(a)


if __name__ == "__main__":
    main()
