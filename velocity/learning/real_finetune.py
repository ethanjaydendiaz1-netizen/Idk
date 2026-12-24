"""Fine-tune a trained policy ON ONE MAP IN THE GAME (TMNF through TMInterface; any GameInterface whose reset() returns the
exact same start state).

Why this is possible: TMNF is deterministic and Linesight's plugin rewinds every reset() to the same saved start state, so a
given network drives exactly the same lap every time. One lap per candidate is therefore an exact measurement, not a noisy
sample: evolution strategies on the real game, with no simulator in between (the sim-to-real gap does not apply to what is
learned here).

Method: OpenAI-ES (antithetic pairs, centred ranks, Adam), starting from the given policy, small sigma (fine-tune). The
policy's own lap is re-driven every generation and the best network EVER driven is kept, judged by its exact lap time.
A finished lap always beats an unfinished one; among unfinished ones, more checkpoints, then more time survived.

What it is and is not:
- The result is a MAP-SPECIFIC network. It is tuned to this map and this exact start, not to maps in general.
  It is saved with that label and never replaces an edition's default policy.
- Laps driven by it are tool-assisted: offline only, never submitted to leaderboards.
- Its laps are closed-loop, so they can be fed into `real-optimise` afterwards (inputs bruteforce on top).
- The time budget is real: each candidate is one full lap. Use TMInterface game speed (--speed) to go faster.
"""
from __future__ import annotations
import json, os, time
import numpy as np
from ..integration.real_run import run_laps


def _score(r: dict) -> float:
    """Higher is better. Finished laps score above every unfinished one."""
    if r["finished"]:
        return 1e6 - 1000.0 * float(r["time"])
    return 1000.0 * float(r.get("gates") or 0) + float(r.get("last_t") or 0.0)


def _adam(state, g, lr, b1=0.9, b2=0.999, eps=1e-8):
    state["t"] += 1
    state["m"] = b1 * state["m"] + (1 - b1) * g
    state["v"] = b2 * state["v"] + (1 - b2) * g * g
    mh, vh = state["m"] / (1 - b1 ** state["t"]), state["v"] / (1 - b2 ** state["t"])
    return lr * mh / (np.sqrt(vh) + eps)


def real_finetune(game, controller, theta0, generations=30, pairs=8, sigma=0.01, lr=0.003, seed=0, slack_s=5.0, max_lap_s=180.0,
                  checkpoint=None, log=print):
    """controller: an NNControllerV2 (or anything with a `.theta` array of shape (1, P) and reset/act).
    Returns dict with best_theta, start/best times and per-generation history. Resumable from `checkpoint` (.npz)."""
    rng = np.random.default_rng(seed)
    theta = np.array(theta0, float).ravel()
    P = theta.size
    adam = {"t": 0, "m": np.zeros(P), "v": np.zeros(P)}
    hist, g0 = [], 0

    def drive(th, budget):
        controller.theta = th[None]
        r = run_laps(game, controller, laps=1, max_seconds=budget, log=lambda s: None)[0]
        return r, _score(r)

    r0, s0 = drive(theta, max_lap_s)
    start = {"finished": r0["finished"], "time": r0["time"], "gates": r0["gates"]}
    best_theta, best_score, best_r = theta.copy(), s0, r0
    if checkpoint and os.path.exists(checkpoint):
        ck = np.load(checkpoint, allow_pickle=False)
        theta, best_theta, best_score = ck["theta"], ck["best_theta"], float(ck["best_score"])
        adam = {"t": int(ck["adam_t"]), "m": ck["adam_m"], "v": ck["adam_v"]}
        g0 = int(ck["gen"]); rng.bit_generator.state = json.loads(str(ck["rng"]))
        hist = json.loads(str(ck["hist"]))
        best_r, _ = drive(best_theta, max_lap_s)
        log(f"resumed at generation {g0}")
    log(f"start policy: " + (f"{r0['time']:.3f}s" if r0["finished"] else f"DNF at {r0['gates']} checkpoints"))
    t_wall = time.time()
    for g in range(g0, generations):
        half = rng.standard_normal((pairs, P))
        eps = np.concatenate([half, -half])
        budget = (best_r["time"] + slack_s) if best_r["finished"] else max_lap_s
        scores, results = np.zeros(len(eps)), []
        for i, e in enumerate(eps):
            r, s = drive(theta + sigma * e, budget)
            scores[i] = s; results.append(r)
            if s > best_score:
                best_theta, best_score, best_r = theta + sigma * e, s, r
        ranks = np.empty(len(scores)); ranks[np.argsort(scores)] = np.arange(len(scores))
        ranks = ranks / (len(scores) - 1) - 0.5
        grad = (ranks @ eps) / (len(eps) * sigma)
        theta = theta + _adam(adam, grad, lr)
        rc, sc = drive(theta, budget)                       # the mean network itself
        if sc > best_score:
            best_theta, best_score, best_r = theta.copy(), sc, rc
        fin = [r["time"] for r in results if r["finished"]]
        h = {"gen": g + 1, "best_time": best_r["time"] if best_r["finished"] else None, "mean_net_time": rc["time"] if rc["finished"] else None,
             "candidates_finished": len(fin), "candidates": len(eps), "fastest_candidate": min(fin) if fin else None, "wall_s": time.time() - t_wall}
        hist.append(h)
        log(f"gen {g + 1:3d} | best {h['best_time']} | mean net {h['mean_net_time']} | {len(fin)}/{len(eps)} candidates finished")
        if checkpoint:
            np.savez(checkpoint, theta=theta, best_theta=best_theta, best_score=best_score, adam_t=adam["t"], adam_m=adam["m"],
                     adam_v=adam["v"], gen=g + 1, rng=json.dumps(rng.bit_generator.state), hist=json.dumps(hist))
    controller.theta = best_theta[None]
    rf, _ = drive(best_theta, max_lap_s)                   # confirmation: the kept network must reproduce its lap exactly
    if rf["finished"] != best_r["finished"] or (rf["finished"] and abs(rf["time"] - best_r["time"]) > 1e-6):
        raise RuntimeError(f"confirmation lap {rf['time']} differs from the recorded best {best_r['time']}: the game is not "
                           "repeating laps exactly from reset(); nothing is claimed")
    return {"best_theta": best_theta, "start": start, "best": {"finished": rf["finished"], "time": rf["time"], "gates": rf["gates"]},
            "history": hist, "laps_driven": sum(h["candidates"] + 1 for h in hist) + 2}
