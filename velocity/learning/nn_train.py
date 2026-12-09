"""Training the learned policy by evolution strategies (OpenAI-ES: antithetic sampling, centred-rank shaping, Adam), fully batched.

Training signal vs metric: the training fitness is gate-capped route progress plus a large bonus for finishing that scales with
completion time; reported results are always actual completion times on HELD-OUT scenarios/tracks."""
from __future__ import annotations
import json, os, time
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..track.route import Route
from .env import gate_arclengths
from .nn_policy import RouteFeatures, forward, to_controls, init_params, n_params, SIZES
from .cmaes import _atomic_json
from .evaluate import Scenarios


class NNEvaluator:
    def __init__(self, world, route: Route, vp: VehicleParams, scen: Scenarios, dt=0.02, t_max=90.0, stall_s=4.0, sizes=SIZES, contact_w=1.0):
        self.contact_w = contact_w          # fitness cost per wall-contact tick and per m/s of speed lost to walls (the surrogate wall model is lenient)
        self.world, self.route, self.vp, self.scen, self.dt, self.t_max, self.stall_s, self.sizes = world, route, vp, scen, dt, t_max, stall_s, sizes
        self.feat = RouteFeatures.from_world(world, route)
        self.gate_s = gate_arclengths(world, route)
        self.evals = 0

    def run(self, theta):
        """theta (N, P) -> dict of (N, S) arrays: finished, time, progress, hits, fell, air, fitness."""
        theta = np.atleast_2d(theta)
        N, S = len(theta), len(self.scen)
        B, R, dt = N * S, self.route, self.dt
        params = np.repeat(theta, S, axis=0)
        sim = BatchSim(self.world, self.vp, B, dt, self.t_max)
        x0, y0, h0 = self.world.start
        dp, dpsi, du = np.tile(self.scen.dpos, N), np.tile(self.scen.dpsi, N), np.tile(self.scen.du, N)
        sim.reset(x=x0 - np.sin(h0) * dp, y=y0 + np.cos(h0) * dp, psi=h0 + dpsi, u=du)
        idx = None
        s_max, last_gain = np.zeros(B), np.zeros(B)
        G = len(self.gate_s)
        while sim.active.any():
            obs, idx = self.feat.features(sim.x, sim.y, sim.psi, sim.u, sim.w, sim.r, sim.air, idx)
            sim.step(*to_controls(forward(params, obs, self.sizes)))
            cap = np.where(sim.gates_passed < G, self.gate_s[np.minimum(sim.gates_passed, G - 1)], R.length)
            s_now = np.minimum(R.s[idx], cap)
            gain = np.clip(s_now - s_max, 0.0, 1.5 * self.vp.vmax * dt)          # progress is only paid once and only up to the next gate
            s_max += gain
            last_gain = np.where(gain >= 0.05, sim.t, last_gain)
            sim.timeout |= (sim.t - last_gain > self.stall_s) & sim.active      # no progress for stall_s: episode over
        self.evals += B
        rs = lambda a: a.reshape(N, S)
        fin, t = rs(sim.finished), rs(np.where(sim.finished, sim.t_finish, np.inf))
        hits, wl = rs(sim.hits), rs(sim.wall_loss)
        pen = self.contact_w * (np.minimum(hits, 400) + np.minimum(wl, 400))
        fit = np.where(fin, 3000.0 + 20.0 * (self.t_max - np.where(fin, t, 0.0)) - pen, rs(s_max) - 0.05 * pen)   # contact only really bites once the lap is being finished
        return {"finished": fin, "time": t, "progress": rs(s_max), "hits": hits, "wall_loss": wl, "fell": rs(sim.fell), "air": rs(sim.airtime), "fitness": fit}


def _adam(state, g, lr, b1=0.9, b2=0.999, eps=1e-8):
    state["t"] += 1
    state["m"] = b1 * state["m"] + (1 - b1) * g
    state["v"] = b2 * state["v"] + (1 - b2) * g * g
    mh, vh = state["m"] / (1 - b1 ** state["t"]), state["v"] / (1 - b2 ** state["t"])
    return lr * mh / (np.sqrt(vh) + eps)


def centred_ranks(f):
    r = np.empty(len(f)); r[np.argsort(f)] = np.arange(len(f))
    return r / (len(f) - 1) - 0.5


def validate(theta, tracks, vp, S=6, seed=9001, dt=0.02):
    """Completion time per track on fixed held-out scenarios (the actual metric)."""
    out = []
    for world, route in tracks:
        ev = NNEvaluator(world, route, vp, Scenarios.make(S, seed=seed), dt=dt)
        r = ev.run(theta)
        out.append({"track": world.name, "finish_rate": float(r["finished"].mean()), "median": float(np.median(r["time"])) if r["finished"].any() else float("inf"),
                    "progress": float(r["progress"].mean()), "hits": float(r["hits"].mean()), "wall_loss": float(r["wall_loss"].mean())})
    return out


def train_es(train_tracks, vp=None, generations=100, popsize=64, sigma=0.08, lr=0.03, S=2, seed=0, val_every=5, theta0=None, checkpoint=None,
             log=print, val_tracks=None, weight_decay=1e-3, dt=0.02):
    """train_tracks: list of (World, Route). Each generation uses ONE track (all candidates share it: common random numbers).
    Returns best parameters by held-out validation score (not by training fitness), plus history."""
    vp = vp or VehicleParams()
    rng = np.random.default_rng(seed)
    P = n_params()
    theta = init_params(rng)[0] if theta0 is None else np.array(theta0, float)
    adam = {"t": 0, "m": np.zeros(P), "v": np.zeros(P)}
    best, best_score, hist, g0 = theta.copy(), -np.inf, [], 0
    if checkpoint and os.path.exists(checkpoint):
        try:
            ck = json.load(open(checkpoint))
            theta, best, best_score, hist, g0 = np.array(ck["theta"]), np.array(ck["best"]), ck["best_score"], ck["hist"], ck["gen"]
            adam = {"t": ck["adam_t"], "m": np.array(ck["adam_m"]), "v": np.array(ck["adam_v"])}
            rng.bit_generator.state = ck["rng"]
        except (OSError, ValueError, KeyError):
            pass                                                              # unreadable checkpoint: start clean
    val_tracks = val_tracks or train_tracks
    evs = [NNEvaluator(w, r, vp, Scenarios.make(S, seed=seed + 17 + k), dt=dt) for k, (w, r) in enumerate(train_tracks)]
    t0 = time.time()
    for g in range(g0, generations):
        ev = evs[g % len(evs)] if len(evs) > 1 else evs[0]
        ev.scen = Scenarios.make(S, seed=seed * 1000 + g)                     # fresh jitter each generation
        half = rng.standard_normal((popsize // 2, P))
        eps = np.concatenate([half, -half])
        res = ev.run(theta[None] + sigma * eps)
        F = res["fitness"].mean(1)
        grad = (centred_ranks(F) @ eps) / (len(eps) * sigma)
        theta = theta * (1 - weight_decay) + _adam(adam, grad, lr)
        if (g + 1) % val_every == 0 or g == generations - 1:
            v = validate(theta, val_tracks, vp, dt=dt)
            score = float(np.mean([3000 - x["median"] * 20 - min(x["hits"], 400) - min(x["wall_loss"], 400) if np.isfinite(x["median"]) and x["finish_rate"] >= 0.5 else x["progress"] for x in v]))
            hist.append({"gen": g + 1, "train_mean_fit": float(F.mean()), "train_best_fit": float(F.max()), "val": v, "val_score": score, "wall_s": time.time() - t0})
            if score > best_score:
                best, best_score = theta.copy(), score
            fin = ", ".join(f"{x['track']}: {x['finish_rate']:.0%} {x['median']:.1f}s hits {x['hits']:.0f}" if x["finish_rate"] > 0 else f"{x['track']}: {x['progress']:.0f}m" for x in v)
            log(f"gen {g+1:4d} | train fit {F.mean():8.1f} | validation: {fin}")
            if checkpoint:
                _atomic_json(checkpoint, {"theta": theta.tolist(), "best": best.tolist(), "best_score": best_score, "hist": hist, "gen": g + 1, "adam_t": adam["t"],
                                          "adam_m": adam["m"].tolist(), "adam_v": adam["v"].tolist(), "rng": rng.bit_generator.state})
    return best, hist


def save_policy(path, theta, meta=None):
    from ..research.store import write_checked_json
    write_checked_json(path, {"theta": [float(x) for x in theta], "sizes": list(SIZES), "meta": meta or {}})


def load_policy(path):
    from ..research.store import read_checked_json
    d = read_checked_json(path)
    if tuple(d["sizes"]) != tuple(SIZES):
        raise ValueError(f"policy was trained with sizes {d['sizes']}, code expects {list(SIZES)}")
    return np.array(d["theta"]), d["meta"]
