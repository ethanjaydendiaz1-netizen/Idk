"""Post-run mistake analysis: where was time lost, why, and which experiment would test the explanation."""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np


@dataclass
class Finding:
    s0: float
    s1: float
    time_lost: float
    cause: str
    evidence: dict
    explanation: str
    hypothesis: str


def _t_at(log, grid):
    s = np.maximum.accumulate(log["s"])
    s, idx = np.unique(s, return_index=True)
    return np.interp(grid, s, log["t"][idx])


def _win(log, a, b):
    m = (log["s"] >= a) & (log["s"] < b)
    if m.sum() < 2:
        return None
    return {"v": float(log["speed"][m].mean()), "v_in": float(log["speed"][m][0]), "v_out": float(log["speed"][m][-1]),
            "brake": float(log["brake"][m].mean()), "steer": float(np.abs(log["steer"][m]).mean()),
            "air": float(log["air"][m].mean()), "hits": int(log["hits"][m][-1] - log["hits"][m][0]),
            "off": float(np.abs(log["lat_off"][m]).mean())}


def analyze(run: dict, best: dict, window=30.0, top=5, step=5.0, model_residual=None) -> list[Finding]:
    """Compare `run` to `best` (the best-known run) along route progress. model_residual: optional
    callable(s0, s1) -> float returning physics-model error in that window (flags model inaccuracy)."""
    L = min(run["s"].max(), best["s"].max())
    grid = np.arange(0, L, step)
    delta = _t_at(run, grid) - _t_at(best, grid)
    n = int(window / step)
    loss = delta[n:] - delta[:-n] if len(delta) > n else np.array([])
    out, used = [], np.zeros(len(grid), bool)
    for i in np.argsort(-loss):
        if len(out) >= top or loss[i] <= 0.02:
            break
        if used[i: i + n].any():
            continue
        used[i: i + n] = True
        a, b = grid[i], grid[i] + window
        wr, wb = _win(run, a, b), _win(best, a, b)
        if wr is None or wb is None:
            continue
        cause, expl, hyp = _classify(wr, wb, a, b, model_residual)
        out.append(Finding(float(a), float(b), float(loss[i]), cause, {"run": wr, "best": wb}, expl, hyp))
    return out


def _classify(r, b, a0, a1, model_residual):
    if r["hits"] > b["hits"]:
        return ("wall_contact", f"touched a wall {r['hits'] - b['hits']} more times than the best run; impact bleeds speed",
                f"Move the line {r['off']-b['off']:+.1f} m inside / brake earlier for s={a0:.0f}-{a1:.0f}; test offsets at the two nearest knots")
    if r["air"] - b["air"] > 0.1:
        return ("airtime_loss", f"airborne {100*(r['air']-b['air']):.0f}% more of the window; no engine force in the air",
                "Lower take-off speed or alternative launch line; test v_jump and air-brake on/off")
    if r["brake"] > b["brake"] + 0.15 and r["v"] < b["v"]:
        return ("over_braking", f"mean brake {r['brake']:.2f} vs {b['brake']:.2f}: braked earlier/longer than needed, entry speed {r['v_in']:.1f} vs {b['v_in']:.1f} m/s",
                "Raise g_scale locally or shift braking point later (brake_scale); test +-5% on the section")
    if r["v_in"] < b["v_in"] - 1.5:
        return ("upstream_momentum_loss", f"entered the window {b['v_in']-r['v_in']:.1f} m/s slower: the loss was caused before this section",
                f"Inspect s<{a0:.0f}: exit of the previous corner (late throttle / wide exit)")
    if r["off"] > b["off"] + 1.0 and r["v_out"] < b["v_out"]:
        return ("poor_line_exit", f"ran {r['off']-b['off']:.1f} m further from the reference line and left at {r['v_out']:.1f} vs {b['v_out']:.1f} m/s",
                "Search apex/exit offsets for this section jointly with the next section's entry")
    if model_residual is not None and model_residual(a0, a1) > 1.0:
        return ("model_inaccuracy", "physics model prediction error is high here; plan was based on a wrong model",
                "Run calibration protocols that reproduce this surface/speed regime before trusting the plan")
    return ("unexplained", "no rule explains the loss; likely a planning/line interaction",
            f"Joint CMA-ES over knots covering s={a0:.0f}-{a1:.0f}")
