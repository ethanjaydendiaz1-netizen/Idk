"""Robust ES training for the v2 policy (nn2.py). v1's train_es (nn_train.py) is unchanged.

What is different from v1, and why:
  * FRESH tracks every generation (procedural v2 generator, seeds drawn from a training range), several per generation, so
    the network cannot memorise layouts. Validation and test tracks come from DISJOINT seed ranges (see SEED_RANGES).
  * Domain randomisation per car (shared across candidates = common random numbers): vehicle parameters (engine, top speed,
    grip, tyre stiffness, brakes, steering, steering lag), grip scale, wall friction up to 5x harsher than the nominal
    lenient surrogate wall, 0-1 decision of action latency, observation noise, a reference route that is not the centre line
    and a mis-estimated track width. All because the real car/track are only known through calibration with error.
  * Digital action mode trains directly on TMNF keys.
  * Candidates are evaluated in parallel worker processes (one track per task) when workers > 1.
  * The model kept is the best on the VALIDATION tracks (never training fitness); the reported metric is completion time
    on held-out TEST tracks (nn_bench.py)."""
from __future__ import annotations
import json, os, time
from dataclasses import dataclass, field, asdict, replace
import numpy as np
from ..sim.vehicle import BatchSim, VehicleParams
from ..sim.procedural import random_track_v2
from ..track.route import Route
from .env import gate_arclengths
from .evaluate import Scenarios
from .cmaes import _atomic_json
from .nn_train import _adam, centred_ranks
from .nn2 import PolicySpec, RouteFeaturesV2, FeatureDR, forward2, quantise, to_controls2, init_params2

SEED_RANGES = {"train": (0, 500_000), "val": (600_000, 600_100), "test": (700_000, 700_100)}   # disjoint by construction

DR_VEHICLE = {"a0": (0.85, 1.15), "vmax": (0.90, 1.10), "lat_g": (0.85, 1.15), "tire_c": (0.80, 1.20), "brake": (0.85, 1.15),
              "steer_max": (0.90, 1.10), "tau_r": (0.70, 1.50)}


@dataclass
class DRConfig:
    enabled: bool = True
    vehicle: dict = field(default_factory=lambda: dict(DR_VEHICLE))
    mu_scale: tuple = (0.9, 1.1)
    wall_fric: tuple = (0.10, 0.50)          # nominal surrogate is 0.10 (lenient); real walls are believed to cost more speed
    wall_e: tuple = (0.0, 0.0)               # wall restitution (bounce); nominal surrogate is 0
    delay_p: float = 0.5                     # probability that a car's actions arrive one decision late
    obs_noise: float = 1.0
    hw_scale: tuple = (0.8, 1.2)
    bias_frac: float = 0.25                  # max lateral reference-line shift, as a fraction of the half-width
    bias_lam: tuple = (150.0, 450.0)

    def sample(self, S, rng, halfw_mean):
        """One perturbation per scenario slot (shared by every candidate: common random numbers)."""
        if not self.enabled:
            return {"vp": {}, "mu_scale": np.ones(S), "wall_fric": None, "delay": np.zeros(S, bool), "fdr": None}
        vp = {k: rng.uniform(lo, hi, S) for k, (lo, hi) in self.vehicle.items()}
        fdr = {"obs_noise": self.obs_noise, "hw_scale": rng.uniform(*self.hw_scale, S), "bias_amp": rng.uniform(0, self.bias_frac, S) * halfw_mean,
               "bias_lam": rng.uniform(*self.bias_lam, S), "bias_phase": rng.uniform(0, 2 * np.pi, S)}
        out = {"vp": vp, "mu_scale": rng.uniform(*self.mu_scale, S), "wall_fric": rng.uniform(*self.wall_fric, S),
               "delay": rng.random(S) < self.delay_p, "fdr": fdr}
        if self.wall_e != (0.0, 0.0) and tuple(self.wall_e) != (0.0, 0.0):
            out["wall_e"] = rng.uniform(*self.wall_e, S)       # drawn last: recipes without bounce keep their random stream
        return out


@dataclass
class TrainConfig:
    spec: PolicySpec = field(default_factory=PolicySpec)
    generations: int = 300
    popsize: int = 96
    sigma: float = 0.05
    lr: float = 0.02
    weight_decay: float = 5e-4
    tracks_per_gen: int = 4
    scenarios: int = 2
    dt: float = 0.02
    hold: int = 1                            # sim ticks per decision: spec.decision_dt must equal dt * hold
    t_max: float = 90.0
    stall_s: float = 4.0
    contact_w: float = 2.0                   # fitness units per wall-contact tick and per m/s lost to walls (30 units = 1 s)
    dr: DRConfig = field(default_factory=DRConfig)
    val_seeds: tuple = (600_000, 600_001, 600_002, 600_003, 600_004, 600_005)
    val_every: int = 10
    workers: int = 1
    seed: int = 0
    train_keys: tuple | None = None          # fixed training tracks (e.g. fine-tuning on one map); None = fresh procedural tracks
    schedule: str = "constant"               # "constant" | "cosine": lr and sigma decay to `final_frac` of their start values
    final_frac: float = 0.2
    vehicle: VehicleParams | None = None     # nominal vehicle (e.g. fitted by real-calibrate); domain randomisation scales around it
    recover: bool = False                    # train WITH the hand-written stuck recovery (velocity.learning.recovery) in the loop
    track_gen: str = "v2"                    # "v2" | "v3" (shortcut-rich maps; use with spec.features="v3")
    sim_mod: dict | None = None              # predictive engine: {"kind": "residual", "model": ...} trains in the corrected simulator
    hard_replay: int = 0                     # adaptive exploration: this many of each generation's tracks are drawn from a pool of
                                             # recently FAILED training tracks (curriculum-level experience replay); 0 = off
    hard_pool: int = 24                      # pool capacity (oldest dropped)
    guided_k: int = 0                        # guided ES (Maheswaranathan et al. 2019): perturbations are drawn partly from the subspace
                                             # spanned by the last k gradient estimates; 0 = off (plain isotropic OpenAI-ES)
    guided_alpha: float = 0.5                # share of perturbation variance kept isotropic (the rest goes to the gradient subspace)
    chunks: int = 1                          # split each track's population into this many worker tasks, so more than
                                             # tracks_per_gen cores can be used (strong PCs). Results depend on `chunks`
                                             # (obs-noise streams are per task) but never on `workers`; 1 = previous behaviour

    def to_dict(self):
        d = asdict(self); d["spec"] = self.spec.to_dict()
        if self.vehicle is not None:
            d["vehicle"] = {k: float(getattr(self.vehicle, k)) for k in VehicleParams.CALIBRATABLE + ("reverse_a", "reverse_vmax")}
            d["vehicle"]["exact_rotation"] = bool(getattr(self.vehicle, "exact_rotation", False))
        return d


# ------------------------------------------------------------------ evaluation (module level: picklable for workers)
_WORLD_CACHE: dict = {}


def track_for(key):
    """key: int seed of a v2 procedural track, "v3:<seed>" for a shortcut-rich v3 track, or a built-in track name. Cached per process."""
    if key not in _WORLD_CACHE:
        if isinstance(key, str) and key.startswith("v3:"):
            from ..sim.procedural import random_track_v3
            w = random_track_v3(int(key[3:]))
        elif isinstance(key, str):
            from ..sim import tracks
            w = tracks.get(key)
        else:
            w = random_track_v2(int(key))
        r = Route.intended(w)
        _WORLD_CACHE[key] = (w, r, RouteFeaturesV2.from_world(w, r))
        if len(_WORLD_CACHE) > 64:
            _WORLD_CACHE.pop(next(iter(_WORLD_CACHE)))
    return _WORLD_CACHE[key]


_GEO_CACHE: dict = {}


def track_for3(key):
    """Same as track_for but with v3 (map-aware) features and the geodesic field. Cached per process."""
    if key not in _GEO_CACHE:
        from .nn2 import RouteFeaturesV3
        w, r, _ = track_for(key)
        _GEO_CACHE[key] = (w, r, RouteFeaturesV3.from_world(w, r))
        if len(_GEO_CACHE) > 32:
            _GEO_CACHE.pop(next(iter(_GEO_CACHE)))
    return _GEO_CACHE[key]


def keys_for(seeds, gen="v2"):
    """Procedural seeds -> track keys for a generator ("v2": ints, "v3": "v3:<seed>")."""
    return [k if isinstance(k, str) else (f"v3:{int(k)}" if gen == "v3" else int(k)) for k in seeds]


def rollout_batch(theta, key, spec: PolicySpec, scen: Scenarios, dr: dict | None = None, vp: VehicleParams | None = None, dt=0.02, hold=1,
                  t_max=90.0, stall_s=4.0, contact_w=2.0, noise_seed=0, record=False, recover=False, sim_mod=None):
    """theta (N, P) on one track, S scenarios each. dr: output of DRConfig.sample (or None = nominal).
    Returns dict of (N, S) arrays: finished, time, progress, hits, wall_loss, fell, air, fitness (+ optional trace)."""
    v3 = spec.features == "v3"
    world, route, feat = track_for3(key) if v3 else track_for(key)
    theta = np.atleast_2d(theta)
    N, S = len(theta), len(scen)
    B = N * S
    vp = vp or VehicleParams()
    dr = dr or {"vp": {}, "mu_scale": np.ones(S), "wall_fric": None, "delay": np.zeros(S, bool), "fdr": None}
    tile = lambda a: np.tile(np.asarray(a), N)
    overrides = {k: getattr(vp, k) * tile(v) for k, v in dr["vp"].items()}
    if dr["wall_fric"] is not None:
        overrides["wall_fric"] = tile(dr["wall_fric"])
    if dr.get("wall_e") is not None:
        overrides["wall_e"] = tile(dr["wall_e"])
    if sim_mod:                                       # predictive engine: corrected sim, or the hidden-gap test stand-in
        from .predictive import make_sim
        sim = make_sim(world, replace(vp, **overrides), B, dt, t_max, sim_mod)
    else:
        sim = BatchSim(world, replace(vp, **overrides), B, dt, t_max)
    sim.mu_scale = tile(dr["mu_scale"]) if dr["mu_scale"] is not None and not np.all(np.asarray(dr["mu_scale"]) == 1.0) else 1.0
    x0, y0, h0 = world.start
    dp, dpsi, du = tile(scen.dpos), tile(scen.dpsi), tile(scen.du)
    sim.reset(x=x0 - np.sin(h0) * dp, y=y0 + np.cos(h0) * dp, psi=h0 + dpsi, u=du)
    fdr = None
    if dr["fdr"] is not None:
        f = dr["fdr"]
        fdr = FeatureDR(obs_noise=f["obs_noise"], hw_scale=tile(f["hw_scale"]), bias_amp=tile(f["bias_amp"]), bias_lam=tile(f["bias_lam"]),
                        bias_phase=tile(f["bias_phase"]), rng=np.random.default_rng(noise_seed))
    delay = tile(dr["delay"]).astype(bool)
    st = (type(feat).new_state if v3 else RouteFeaturesV2.new_state)(B)
    gate_s = gate_arclengths(world, route); G = len(gate_s)
    s_max, last_gain = np.zeros(B), np.zeros(B)
    cmd_now, cmd_prev = np.zeros((B, 2)), np.zeros((B, 2))
    applied = np.zeros((B, 2))
    k, trace = 0, []
    rec = None
    if recover:
        from .recovery import Recovery
        rec = Recovery(B, dt * hold)
    while sim.active.any():
        if k % hold == 0:
            obs = feat.features(sim.x, sim.y, sim.psi, sim.u, sim.w, sim.r, sim.air, st, spec, fdr)
            out = forward2(theta, obs.reshape(N, S, -1), spec).reshape(B, 2)
            cmd_prev, cmd_now = cmd_now, quantise(out, spec.action_mode)
            applied = np.where(delay[:, None], cmd_prev, cmd_now)
            if rec is not None:
                if v3:                                        # back out toward the shortest way on, not the reference line
                    gdx, gdy = feat.geo.direction(sim.gates_passed, sim.x, sim.y)
                    herr = np.arctan2(gdy, gdx) - sim.psi
                else:
                    herr = route.heading[st["idx"]] - sim.psi
                applied, rec_on = rec.apply(applied, sim.u, herr)
                last_gain = np.where(rec_on & (rec.count <= 6), sim.t, last_gain)   # a recovery manoeuvre is not a stall (bounded)
            st["prev"] = applied.copy()
        idx = st["idx"]                               # always current: located after every physics step below
        st["idx"] = idx
        ctl = to_controls2(applied)
        if record == "transitions":                   # replay-buffer rows (predictive.COLS), recorded BEFORE the step
            trace.append(np.stack([sim.x, sim.y, sim.psi, sim.u, sim.w, sim.r, sim.air.astype(float), *(np.broadcast_to(c, sim.x.shape) for c in ctl),
                                   sim.hits.astype(float)], 1).copy())
        elif record:
            trace.append(np.stack([sim.x, sim.y, sim.u, applied[:, 0], applied[:, 1]], 1).copy())
        sim.step(*ctl)
        k += 1
        idx = feat.locate(sim.x, sim.y, idx)
        st["idx"], st["fresh"] = idx, True
        if v3:
            st["stage"] = sim.gates_passed
            here = np.where(sim.finished, feat.geo.total, feat.geo.progress(sim.gates_passed, sim.x, sim.y))
            gain = np.clip(here - s_max, 0.0, 1.5 * float(np.max(sim.p.vmax)) * dt)    # geodesic progress: cuts count
        else:
            cap = np.where(sim.gates_passed < G, gate_s[np.minimum(sim.gates_passed, G - 1)], route.length)
            gain = np.clip(np.minimum(route.s[idx], cap) - s_max, 0.0, 1.5 * float(np.max(sim.p.vmax)) * dt)
        s_max += gain
        last_gain = np.where(gain >= 0.05, sim.t, last_gain)
        sim.timeout |= (sim.t - last_gain > stall_s) & sim.active
    rs = lambda a: np.asarray(a).reshape(N, S)
    fin, t = rs(sim.finished), rs(np.where(sim.finished, sim.t_finish, np.inf))
    hits, wl = rs(sim.hits), rs(sim.wall_loss)
    pen = contact_w * (np.minimum(hits, 400) + np.minimum(wl, 400))
    fit = np.where(fin, 10000.0 + 30.0 * (t_max - np.where(fin, t, 0.0)) - pen, rs(s_max) - 0.05 * pen)
    out = {"finished": fin, "time": t, "progress": rs(s_max), "hits": hits, "wall_loss": wl, "fell": rs(sim.fell), "air": rs(sim.airtime), "fitness": fit}
    if rec is not None:
        out["recoveries"] = rs(rec.count)
    if record:
        out["trace"] = np.stack(trace, 1)            # (B, T, 5)
    return out


def _task(args):
    theta, key, spec_d, scen, dr, kw = args
    return rollout_batch(theta, key, PolicySpec.from_dict(spec_d), scen, dr, **kw)


def evaluate_policy(theta, spec: PolicySpec, keys, S=8, seed=31337, dr: DRConfig | None = None, dt=0.02, hold=1, vp=None, contact_w=2.0, recover=False,
                    sim_mod=None):
    """Completion-time summary per track (the real metric) for ONE parameter vector, nominal unless dr is given."""
    out = []
    for i, key in enumerate(keys):
        scen = Scenarios.make(S, seed=seed)
        w, r, _ = track_for(key)
        d = dr.sample(S, np.random.default_rng(seed + 7919 * i), float(np.mean(r.halfw))) if dr is not None else None
        res = rollout_batch(np.atleast_2d(theta), key, spec, scen, d, vp=vp, dt=dt, hold=hold, contact_w=contact_w, noise_seed=seed + i,
                            recover=recover, sim_mod=sim_mod)
        fin = res["finished"][0]
        out.append({"track": w.name, "key": key, "finish_rate": float(fin.mean()), "times": res["time"][0].tolist(),
                    "median": float(np.median(res["time"][0])) if fin.mean() >= 0.5 else float("inf"),
                    "progress": float(res["progress"].mean()), "hits": float(res["hits"].mean()), "wall_loss": float(res["wall_loss"].mean())})
    return out


def val_score(v):
    """Higher is better; finishing dominates, then time, then wall contact."""
    return float(np.mean([10000 - 30 * x["median"] - 2 * min(x["hits"], 400) if np.isfinite(x["median"]) else x["progress"] - 2000 * (1 - x["finish_rate"]) for x in v]))


def train_es2(cfg: TrainConfig, theta0=None, checkpoint=None, log=print):
    """Returns (best_theta_by_validation, history). Resumable: an interrupted run continues bit-identically from `checkpoint`."""
    spec = cfg.spec
    if abs(spec.decision_dt - cfg.dt * cfg.hold) > 1e-9:
        raise ValueError("spec.decision_dt must equal dt * hold (the acceleration feature and latency model depend on it)")
    rng = np.random.default_rng(cfg.seed)
    P = spec.n_params
    theta = init_params2(rng, spec)[0] if theta0 is None else np.array(theta0, float)
    adam = {"t": 0, "m": np.zeros(P), "v": np.zeros(P)}
    best, best_score, hist, g0 = theta.copy(), -np.inf, [], 0
    hard, fails = [], {"fell": 0, "stuck_wall": 0, "stalled": 0, "finished": 0, "runs": 0}
    ghist = []                                                         # recent gradient estimates (guided ES)
    if checkpoint and os.path.exists(checkpoint):
        try:
            ck = json.load(open(checkpoint))
            theta, best, best_score, hist, g0 = np.array(ck["theta"]), np.array(ck["best"]), ck["best_score"], ck["hist"], ck["gen"]
            hard = [k if isinstance(k, str) else int(k) for k in ck.get("hard", [])]
            ghist = [np.array(x) for x in ck.get("ghist", [])]
            adam = {"t": ck["adam_t"], "m": np.array(ck["adam_m"]), "v": np.array(ck["adam_v"])}
            rng.bit_generator.state = ck["rng"]
        except (OSError, ValueError, KeyError):
            pass
    pool = None
    if cfg.workers > 1:
        import multiprocessing as mp
        from concurrent.futures import ProcessPoolExecutor
        pool = ProcessPoolExecutor(cfg.workers, mp_context=mp.get_context("spawn"))
    kw = dict(dt=cfg.dt, hold=cfg.hold, t_max=cfg.t_max, stall_s=cfg.stall_s, contact_w=cfg.contact_w, vp=cfg.vehicle)
    if cfg.recover:
        kw["recover"] = True
    if cfg.sim_mod:
        kw["sim_mod"] = cfg.sim_mod
    t0 = time.time()
    try:
        for g in range(g0, cfg.generations):
            lo, hi = SEED_RANGES["train"]
            if cfg.train_keys:
                keys = [cfg.train_keys[int(i)] for i in rng.integers(0, len(cfg.train_keys), cfg.tracks_per_gen)]
            else:
                keys = keys_for(rng.integers(lo, hi, cfg.tracks_per_gen), cfg.track_gen)
                n_h = min(cfg.hard_replay, len(hard), cfg.tracks_per_gen - 1)
                if n_h > 0:                                            # replace some fresh tracks with recently failed ones
                    pick = rng.choice(len(hard), n_h, replace=False)
                    keys = list(keys[:cfg.tracks_per_gen - n_h]) + [hard[int(i)] for i in pick]
            half = rng.standard_normal((cfg.popsize // 2, P))
            if cfg.guided_k and len(ghist) >= cfg.guided_k:              # covariance a*I + (1-a)*(P/k)*U U^T: same total variance as plain ES
                U = np.linalg.qr(np.array(ghist[-cfg.guided_k:]).T)[0]   # (P, k) orthonormal basis of recent gradient directions
                z = rng.standard_normal((cfg.popsize // 2, U.shape[1]))
                half = np.sqrt(cfg.guided_alpha) * half + np.sqrt((1 - cfg.guided_alpha) * P / U.shape[1]) * (z @ U.T)
            eps = np.concatenate([half, -half])
            if cfg.schedule == "cosine":
                frac = cfg.final_frac + (1 - cfg.final_frac) * 0.5 * (1 + np.cos(np.pi * g / max(cfg.generations - 1, 1)))
            else:
                frac = 1.0
            sigma, lr = cfg.sigma * frac, cfg.lr * frac
            cand = theta[None] + sigma * eps
            tasks = []
            for j, key in enumerate(keys):
                scen = Scenarios.make(cfg.scenarios, seed=int(rng.integers(1 << 30)))
                hw = float(np.mean(track_for(key)[1].halfw))           # computed in the parent: results do not depend on `workers`
                d = cfg.dr.sample(cfg.scenarios, rng, hw)
                ns = int(rng.integers(1 << 30))
                if cfg.chunks <= 1:
                    tasks.append((cand, key, spec.to_dict(), scen, d, dict(kw, noise_seed=ns)))
                else:
                    for c, part in enumerate(np.array_split(cand, cfg.chunks)):
                        tasks.append((part, key, spec.to_dict(), scen, d, dict(kw, noise_seed=ns + c)))
            results = list(pool.map(_task, tasks)) if pool else [_task(t) for t in tasks]
            if cfg.chunks > 1:                                         # reassemble each track's population from its chunks
                results = [{k: np.concatenate([r[k] for r in results[i:i + cfg.chunks]], 0) for k in results[i]}
                           for i in range(0, len(results), cfg.chunks)]
            ranks = np.mean([centred_ranks(r["fitness"].mean(1)) for r in results], 0)       # per-track ranks: hard tracks don't dominate
            grad = (ranks @ eps) / (len(eps) * sigma)
            theta = theta * (1 - cfg.weight_decay) + _adam(adam, grad, lr)
            if cfg.guided_k:
                ghist.append(grad.copy()); ghist[:] = ghist[-cfg.guided_k:]
            fin = float(np.mean([r["finished"].mean() for r in results]))
            for key, r in zip(keys, results):                     # failure analyzer: why runs did not finish
                f, fl = r["finished"], r["fell"]
                stuck = (~f) & (~fl) & (r["hits"] > 200)
                fails["runs"] += f.size; fails["finished"] += int(f.sum()); fails["fell"] += int((fl & ~f).sum())
                fails["stuck_wall"] += int(stuck.sum()); fails["stalled"] += int(((~f) & (~fl) & ~stuck).sum())
                if cfg.hard_replay:
                    if f.mean() < 0.5 and key not in hard:
                        hard.append(key); hard[:] = hard[-cfg.hard_pool:]
                    elif f.mean() > 0.9 and key in hard:
                        hard.remove(key)
            if (g + 1) % cfg.val_every == 0 or g == cfg.generations - 1:
                v = evaluate_policy(theta, spec, keys_for(cfg.val_seeds, cfg.track_gen), S=4, seed=9001, dt=cfg.dt, hold=cfg.hold, contact_w=cfg.contact_w, vp=cfg.vehicle,
                                    recover=cfg.recover, sim_mod=cfg.sim_mod)
                score = val_score(v)
                hist.append({"gen": g + 1, "train_finish": fin, "val": v, "val_score": score, "wall_s": time.time() - t0,
                             "failures": dict(fails), "hard_pool": len(hard)})
                fails = {k: 0 for k in fails}
                if score > best_score:
                    best, best_score = theta.copy(), score
                vf = np.mean([x["finish_rate"] for x in v])
                med = [x["median"] for x in v if np.isfinite(x["median"])]
                log(f"gen {g+1:4d} | train finish {fin:4.0%} | val finish {vf:4.0%} mean median {np.mean(med) if med else float('nan'):6.2f}s "
                    f"hits {np.mean([x['hits'] for x in v]):5.1f} | score {score:8.1f} best {best_score:8.1f} | {time.time()-t0:6.0f}s"
                    + (f" | fails: fell {hist[-1]['failures']['fell']} wall {hist[-1]['failures']['stuck_wall']} stall {hist[-1]['failures']['stalled']}"
                       f" pool {len(hard)}" if cfg.hard_replay else ""))
                if checkpoint:
                    _atomic_json(checkpoint, {"theta": theta.tolist(), "best": best.tolist(), "best_score": best_score, "hist": hist, "gen": g + 1,
                                              "adam_t": adam["t"], "adam_m": adam["m"].tolist(), "adam_v": adam["v"].tolist(),
                                              "rng": rng.bit_generator.state, "config": cfg.to_dict(),
                                              "hard": [k if isinstance(k, str) else int(k) for k in hard],
                                              "ghist": [x.tolist() for x in ghist]})
    finally:
        if pool:
            pool.shutdown()
    return best, hist
