"""Logged real-game runs, reference-lap recording, and real-vs-simulator comparison.

Everything a real run produces is written under runs/real/<timestamp>_<label>/ (never into the simulator result folders):
  header.json   environment, game, backend, frame probe evidence, policy checksum, run category, versions
  lap_NNN.csv   one row per decision: t,x,y,psi,u,w,r,air,steer,gas,brake,left,right,accelerate,brake_key,gates
  summary.json  per lap: finished, completion time (from the GAME's race timer), checkpoint times, steps, failed
`environment` comes from the backend object ("real" for TMNFGame by default, "mock"/"sim" in tests) and is copied verbatim;
this module never upgrades a status. A human must review a log before copying it to docs/real_game_evidence/."""
from __future__ import annotations
import csv, hashlib, json, os, platform, socket, sys, threading, time
from dataclasses import replace
import numpy as np
from ..interfaces import Controls
from ..perception import StateEstimator
from ..track.route import Route
from ..benchmark.rules import RunProvenance, classify_run, submission_verdict

COLS = ("t", "x", "y", "psi", "u", "w", "r", "air", "steer", "gas", "brake", "left", "right", "accelerate", "brake_key", "gates",
        "z", "vz")                       # z / vz (height, vertical speed) appended later: help spot bumps (discovery.speed_anomaly)


def _env_of(game):
    return getattr(game, "environment", "sim" if "simulator" in game.capabilities.name.lower() else "unknown")


class RunLogger:
    def __init__(self, root="runs/real", label="run", header=None):
        self.dir = os.path.join(root, f"{time.strftime('%Y%m%d-%H%M%S')}_{label}")
        os.makedirs(self.dir, exist_ok=False)
        self.header = header or {}
        self.laps = []
        json.dump(self.header, open(os.path.join(self.dir, "header.json"), "w", encoding="utf-8"), indent=1, default=str)

    def write_lap(self, k, rows, summary):
        with open(os.path.join(self.dir, f"lap_{k:03d}.csv"), "w", newline="") as f:
            w = csv.writer(f); w.writerow(COLS); w.writerows(rows)
        self.laps.append(summary)
        json.dump({"laps": self.laps, "header": self.header}, open(os.path.join(self.dir, "summary.json"), "w", encoding="utf-8"), indent=1, default=str)


def load_lap_logs(run_dir):
    """Lap CSVs -> list of dicts of arrays (the format physics.calibration.fit/make_windows expects)."""
    out = []
    for fn in sorted(os.listdir(run_dir)):
        if fn.startswith("lap_") and fn.endswith(".csv"):
            a = np.genfromtxt(os.path.join(run_dir, fn), delimiter=",", names=True)
            if a.size > 5:
                out.append({"name": fn, **{k: np.asarray(a[k], float) for k in a.dtype.names}})
    return out


def run_laps(game, controller, laps=5, max_seconds=180.0, stall_s=8.0, logger: RunLogger | None = None, log=print):
    """Drive `laps` full attempts through ANY GameInterface, logging every decision. Completion time is the game's own timer."""
    results = []
    for k in range(laps):
        est = StateEstimator(alpha=1.0)
        tel = game.reset(); est.reset(); controller.reset()
        rows, n, hist = [], 0, []
        stalled = False
        while not (tel.finished or tel.failed) and tel.t < max_seconds:
            st = est.update(tel)
            c = controller.act(st)
            tel = game.step(c)
            keys = tel.extra.get("keys", {})
            rows.append([round(tel.t, 4), st.x, st.y, st.psi, st.u, st.w, st.r, float(st.air), c.steer, c.gas, c.brake,
                         int(bool(keys.get("left"))), int(bool(keys.get("right"))), int(bool(keys.get("accelerate"))), int(bool(keys.get("brake"))),
                         tel.gates_passed or 0, float(tel.pos[2]) if len(tel.pos) > 2 else 0.0,
                         float(tel.vel[2]) if tel.vel is not None and len(tel.vel) > 2 else 0.0])
            n += 1
            hist.append((tel.t, tel.pos[0], tel.pos[1]))
            while hist and hist[0][0] < tel.t - stall_s:          # policy-agnostic stall check: < 5 m of displacement in stall_s
                old = hist.pop(0)
                if np.hypot(tel.pos[0] - old[1], tel.pos[1] - old[2]) < 5.0:
                    stalled = True
            if stalled:
                break
        tf = tel.extra.get("t_finish") if tel.finished else None
        summ = {"lap": k, "finished": bool(tel.finished), "time": float(tf) if tf is not None else None, "failed": bool(tel.failed),
                "stalled": bool(stalled), "steps": n, "gates": tel.gates_passed,
                "cp_times_ms": tel.extra.get("cp_times_ms"), "last_t": tel.t}
        results.append(summ)
        if logger:
            logger.write_lap(k, rows, summ)
        log(f"lap {k}: " + (f"FINISHED {summ['time']:.2f}s" if summ["finished"] else f"DNF at t={tel.t:.1f}s gates={tel.gates_passed}"))
    return results


def run_header(game, policy_path=None, extra=None):
    env = _env_of(game)
    gname = "tm2020_openplanet" if "TM2020" in game.capabilities.name else "tmnf_tminterface"
    prov = RunProvenance(environment="sim" if env in ("sim", "mock") else f"{gname}[{env}]", input_source="engine")
    h = {"environment": env, "backend": game.capabilities.name, "backend_verified": game.capabilities.verified,
         "frame": getattr(getattr(game, "frame", None), "__dict__", None), "action_period_ms": getattr(game, "period", None),
         "run_category": classify_run(prov).value, "submission": submission_verdict(prov)[1], "python": sys.version.split()[0],
         "platform": platform.platform(), "created": time.strftime("%Y-%m-%d %H:%M:%S"), "rules": "offline/single-player only; no memory access; not for leaderboards"}
    if policy_path:
        h["policy"] = policy_path
        h["policy_sha256"] = hashlib.sha256(open(policy_path, "rb").read()).hexdigest()
    h.update(extra or {})
    return h


# ---------------------------------------------------------------- reference lap -> Route
def record_reference(game, halfw: float, name="reference", controller=None, max_seconds=180.0):
    """Record one lap as the policy's reference Route. controller=None: the game is only observed (a human drives, or TMInterface
    replays loaded inputs); requires a backend with `step_passive`. halfw is YOUR estimate of the drivable half-width (m)."""
    tel = game.reset()
    pts, est = [tel.pos[:2].copy()], StateEstimator(alpha=1.0)
    if controller is not None:
        controller.reset()
    while not (tel.finished or tel.failed) and tel.t < max_seconds:
        tel = game.step(controller.act(est.update(tel))) if controller is not None else game.step_passive()
        if np.hypot(*(tel.pos[:2] - pts[-1])) >= 1.0:
            pts.append(tel.pos[:2].copy())
    if not tel.finished:
        raise RuntimeError("reference lap did not finish: not saved (a route must cover the whole lap)")
    route = Route.from_points(name, np.array(pts), halfw, ds=4.0)
    return route, {"time": tel.extra.get("t_finish"), "n_points": len(pts), "environment": _env_of(game)}


def save_route(path, route: Route, meta=None):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    json.dump({"name": route.name, "pts": route.pts.tolist(), "halfw": route.halfw.tolist(), "flags": route.flags.tolist(), "ds": route.ds, "meta": meta or {}},
              open(path, "w", encoding="utf-8"))


def load_route(path) -> Route:
    d = json.load(open(path))
    return Route(d["name"], np.array(d["pts"], float), np.array(d["halfw"], float), np.array(d["flags"], int), float(d["ds"]))


# ---------------------------------------------------------------- real vs simulator
def _for_calibration(lg):
    """Lap CSV rows are (state_k, action chosen at state_k). physics.calibration expects (state_k, action that PRODUCED state_k):
    shift by one. Positions are zeroed: the open-field model is translation invariant and its proving ground only covers ~1 km
    around the origin (track coordinates outside it would be 'void' with no grip)."""
    st = ("t", "x", "y", "psi", "u", "w", "r", "air")
    out = {"name": lg.get("name", "")}
    for k in st:
        out[k] = np.asarray(lg[k], float)[1:]
    for k in ("steer", "gas", "brake"):
        out[k] = np.asarray(lg[k], float)[:-1]
    out["x"], out["y"] = np.zeros_like(out["x"]), np.zeros_like(out["y"])
    return out


def compare_to_sim(logs, dt, H=25, fit_generations=30, base=None, skip_air=True):
    """How well does the surrogate's vehicle model predict what the game actually did? Uses the logged keys as controls and
    measures H-step (u, w, r) prediction error with default parameters, then fits parameters and reports identifiability.
    Walls/geometry are NOT simulated (open field): windows with large unexplained speed loss reflect walls or unmodelled physics."""
    from ..physics.calibration import make_windows, predict_windows, fit, SCALE
    from ..sim.vehicle import VehicleParams
    base = base or VehicleParams()
    if skip_air:
        logs = [lg for lg in logs if np.mean(lg["air"]) < 0.5]
    logs = [_for_calibration(lg) for lg in logs]
    init, ctrl, tgt = make_windows(logs, H=H, stride=max(1, H // 2))
    if len(init) == 0:
        raise ValueError("no usable windows in the logs")
    pred = predict_windows(base, init, ctrl, dt)
    err = np.abs(pred - tgt)
    cal = fit(logs, base=base, dt=dt, generations=fit_generations, H=H)
    pred2 = predict_windows(cal.params, init, ctrl, dt)
    err2 = np.abs(pred2 - tgt)
    names = ("u_mps", "w_mps", "r_radps")
    return {"windows": int(len(init)), "horizon_s": H * dt,
            "default_params_mean_abs_err_at_horizon": {n: float(err[:, -1, i].mean()) for i, n in enumerate(names)},
            "fitted_params_mean_abs_err_at_horizon": {n: float(err2[:, -1, i].mean()) for i, n in enumerate(names)},
            "default_params_median_abs_err_at_horizon": {n: float(np.median(err[:, -1, i])) for i, n in enumerate(names)},
            "fitted_params_median_abs_err_at_horizon": {n: float(np.median(err2[:, -1, i])) for i, n in enumerate(names)},
            "caveats": "open-field model: no walls, single road surface; windows with wall contact or other surfaces inflate the mean",
            "loss_default": cal.loss_before, "loss_fitted": cal.loss_after, "fitted_params": {k: float(getattr(cal.params, k)) for k in VehicleParams.CALIBRATABLE},
            "sensitivity": cal.sensitivity, "poorly_identified": cal.poorly_identified, "_calibration": cal}


# ---------------------------------------------------------------- TCP relay (engine on the Mac, game in the VM)
def relay(listen_host, listen_port, target_host, target_port, once=False, log=print):
    """Forward TCP both ways. Run INSIDE the Windows VM: Linesight's plugin only listens on 127.0.0.1, so the Mac engine connects
    to <vm-ip>:listen_port and this relay forwards to 127.0.0.1:target_port. Adds network latency, but the game is paused while
    the engine decides, so latency slows wall-clock time, not the physics."""
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((listen_host, listen_port)); srv.listen(1)
    log(f"relay {listen_host}:{srv.getsockname()[1]} -> {target_host}:{target_port}")

    def pipe(a, b):
        try:
            while True:
                d = a.recv(65536)
                if not d:
                    break
                b.sendall(d)
        except OSError:
            pass
        finally:
            for s in (a, b):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
    threads = []
    while True:
        cli, addr = srv.accept()
        up = socket.create_connection((target_host, target_port))
        for s in (cli, up):
            s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        log(f"relay: client {addr} connected")
        threads = [threading.Thread(target=pipe, args=(cli, up), daemon=True), threading.Thread(target=pipe, args=(up, cli), daemon=True)]
        for t in threads:
            t.start()
        if once:
            for t in threads:
                t.join()
            srv.close()
            return
