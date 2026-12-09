"""Find map spots where the car gains speed it should not: candidate imperfections (seams, bumps, edges, landing bugs).

Idea: a calibrated vehicle model predicts the speed change of each logged step from the keys that were pressed. Where the
real car repeatedly gains MORE speed than the model explains, at the SAME place on the map, something about the map (or an
unmodelled physics effect) is helping. A single spike decides nothing: a spot is only reported when it shows up on several
laps, and it is only a HYPOTHESIS until a controlled trial (drive through it vs. avoid it, >= 8 runs each, research.stats)
shows a completion-time gain.

Input: lap logs written by `velocity real-run` (lap_NNN.csv; optional z/vz columns help classify vertical bumps), the
reference Route of the map, and vehicle parameters (ideally from `velocity real-calibrate`).
Walls are not modelled in the one-step prediction, so wall hits produce NEGATIVE residuals and are ignored; a wall bounce that
adds speed would be reported, which is correct (it is a map interaction worth testing).

Nothing here touches game memory: it only reads telemetry the plugin already reports.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
import numpy as np

from ..sim.vehicle import BatchSim, VehicleParams


@dataclass
class SpeedAnomaly:
    s: float                 # metres along the reference route
    x: float
    y: float
    laps_with_event: int
    laps_passing: int
    mean_gain_ms: float      # unexplained speed gained per pass (m/s), averaged over laps with the event
    max_gain_ms: float
    kind: str                # 'landing' | 'vertical' | 'ground' (no vertical evidence) | 'air'
    mean_speed: float
    status: str = "hypothesis: unverified (needs a controlled in-game trial)"

    def to_dict(self):
        return asdict(self)


def one_step_residuals(lap: dict, vp: VehicleParams | None = None, dt: float | None = None):
    """Unexplained speed change per logged step: observed |v|[k+1] - model |v|[k+1] given state k and the action taken at k.
    Returns (residual (n-1,), dt). Open-field model: no walls, ROAD grip."""
    from ..physics.calibration import open_world
    vp = vp or VehicleParams()
    t = np.asarray(lap["t"], float)
    dt = dt or float(np.median(np.diff(t)))
    n = len(t) - 1
    sim = BatchSim(open_world(), vp, n, dt, 1e9)
    sim.reset(x=np.zeros(n), y=np.zeros(n), psi=np.asarray(lap["psi"], float)[:-1], u=np.asarray(lap["u"], float)[:-1],
              w=np.asarray(lap["w"], float)[:-1], r=np.asarray(lap["r"], float)[:-1])
    sim.air = np.asarray(lap["air"], float)[:-1] > 0.5
    sim.step(np.asarray(lap["steer"], float)[:-1], np.asarray(lap["gas"], float)[:-1], np.asarray(lap["brake"], float)[:-1])
    v_obs = np.hypot(np.asarray(lap["u"], float), np.asarray(lap["w"], float))
    v_pred = np.hypot(sim.u, sim.w)
    res = v_obs[1:] - v_pred
    big_dt = np.diff(t) > 1.5 * dt                        # gaps (pauses/rewinds) are not physics
    res[big_dt] = 0.0
    return res, dt


def find_speed_anomalies(laps, route, vp: VehicleParams | None = None, bin_m: float = 4.0, k_mad: float = 6.0,
                         min_abs: float = 0.08, min_laps: int = 2, min_frac: float = 0.5):
    """laps: list of dicts of arrays (real_run.load_lap_logs). route: track.route.Route of the map.
    A step is an EVENT when its residual exceeds max(min_abs, median + k_mad * MAD) of all residuals (robust to calibration
    error). Events are binned by route arclength; a bin is a CANDIDATE when events occur on >= min_laps laps and on
    >= min_frac of the laps that passed it. Returns (list[SpeedAnomaly] sorted by gain, diagnostics dict)."""
    per_lap = []
    allres = []
    for lap in laps:
        res, dt = one_step_residuals(lap, vp)
        x, y = np.asarray(lap["x"], float)[1:], np.asarray(lap["y"], float)[1:]
        d2 = (route.pts[None, :, 0] - x[:, None]) ** 2 + (route.pts[None, :, 1] - y[:, None]) ** 2
        idx = np.argmin(d2, axis=1)
        near = np.sqrt(d2[np.arange(len(x)), idx]) < 3.0 * np.maximum(route.halfw[idx], 3.0)
        air = np.asarray(lap["air"], float) > 0.5
        landing = air[:-1] & ~air[1:]
        vz = np.asarray(lap["vz"], float)[1:] if "vz" in lap else None
        per_lap.append({"res": res, "s": route.s[idx], "near": near, "x": x, "y": y, "landing": landing, "air": air[1:], "vz": vz,
                        "v": np.hypot(np.asarray(lap["u"], float), np.asarray(lap["w"], float))[1:]})
        allres.append(res[near])
    allres = np.concatenate(allres) if allres else np.zeros(0)
    if len(allres) < 20:
        return [], {"reason": "not enough logged steps"}
    med = float(np.median(allres)); mad = float(np.median(np.abs(allres - med))) * 1.4826 + 1e-6
    thr = max(min_abs, med + k_mad * mad)
    nb = int(np.ceil(route.length / bin_m)) + 1
    passes = np.zeros(nb, int); hits = np.zeros(nb, int)
    gain = [[] for _ in range(nb)]; kinds = [[] for _ in range(nb)]; speeds = [[] for _ in range(nb)]
    for L in per_lap:
        b = np.clip((L["s"] / bin_m).astype(int), 0, nb - 1)
        passed = np.unique(b[L["near"]])
        passes[passed] += 1
        ev = L["near"] & (L["res"] > thr)
        for bi in np.unique(b[ev]):
            m = ev & (b == bi)
            hits[bi] += 1
            gain[bi].append(float(L["res"][m].sum()))
            speeds[bi].append(float(L["v"][m].mean()))
            if L["landing"][m].any() or (np.roll(L["landing"], 1)[m].any()):
                kinds[bi].append("landing")
            elif L["air"][m].all():
                kinds[bi].append("air")
            elif L["vz"] is not None and np.abs(L["vz"][m]).max() > 0.5:
                kinds[bi].append("vertical")
            else:
                kinds[bi].append("ground")
    out = []
    for bi in np.nonzero(hits >= min_laps)[0]:
        if hits[bi] < min_frac * max(passes[bi], 1):
            continue
        s = min(bi * bin_m + bin_m / 2, route.length)
        i = int(np.argmin(np.abs(route.s - s)))
        kk = max(set(kinds[bi]), key=kinds[bi].count)
        out.append(SpeedAnomaly(float(s), float(route.pts[i, 0]), float(route.pts[i, 1]), int(hits[bi]), int(passes[bi]),
                                float(np.mean(gain[bi])), float(np.max(gain[bi])), kk, float(np.mean(speeds[bi]))))
    # merge neighbouring bins (one physical spot can straddle a bin edge)
    out.sort(key=lambda a: a.s)
    merged = []
    for a in out:
        if merged and a.s - merged[-1].s <= 1.5 * bin_m:
            m = merged[-1]
            if a.mean_gain_ms > m.mean_gain_ms:
                merged[-1] = a
            continue
        merged.append(a)
    merged.sort(key=lambda a: -a.mean_gain_ms)
    return merged, {"threshold_ms_per_step": thr, "median": med, "mad": mad, "laps": len(laps), "steps": int(len(allres))}


def trial_plan(a: SpeedAnomaly) -> str:
    """What to do with a candidate: a controlled, offline experiment. Never a claim by itself."""
    return (f"Spot at s={a.s:.0f} m (x={a.x:.1f}, y={a.y:.1f}): +{a.mean_gain_ms:.2f} m/s unexplained on {a.laps_with_event}/{a.laps_passing} "
            f"passing laps, kind={a.kind}. Trial: >= 8 runs that deliberately drive over this spot at ~{a.mean_speed:.0f} m/s vs >= 8 runs "
            "that avoid it (same policy otherwise); compare section and completion times with research.stats.compare. Only a significant "
            "completion-time gain makes it a usable trick; record the result either way.")
