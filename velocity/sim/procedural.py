"""Procedural tracks: unlimited training/validation tracks so a learned policy cannot just memorise one layout.
Random corner mix (straights, medium bends, sharp turns/hairpins), width variation, gates at fixed lap fractions, no self-overlap."""
from __future__ import annotations
import numpy as np
from .world import TrackBuilder, World, densify, smooth_polyline, DIRT


def random_track(seed: int, length: float = 900.0, tries: int = 60) -> World:
    rng = np.random.default_rng(seed)
    for attempt in range(tries):
        hw = float(rng.uniform(8.0, 10.5))
        heading, pos, pts, total = 0.0, np.zeros(2), [np.zeros(2)], 0.0
        while total < length:
            seg = float(rng.uniform(70.0, 150.0))
            kind = rng.random()
            if kind > 0.88:                                           # U-turn: two 90-degree bends close together (like a hairpin)
                sgn = rng.choice([-1, 1])
                heading += sgn * 1.5
                pos = pos + rng.uniform(40.0, 60.0) * np.array([np.cos(heading), np.sin(heading)]); pts.append(pos.copy())
                heading += sgn * 1.5
                pos = pos + seg * np.array([np.cos(heading), np.sin(heading)]); pts.append(pos.copy()); total += seg + 50.0
                continue
            turn = rng.uniform(-0.2, 0.2) if kind < 0.35 else (rng.choice([-1, 1]) * rng.uniform(0.5, 1.0) if kind < 0.8 else rng.choice([-1, 1]) * rng.uniform(1.2, 1.6))
            heading += turn
            pos = pos + seg * np.array([np.cos(heading), np.sin(heading)])
            pts.append(pos.copy()); total += seg
        centre = densify(smooth_polyline(np.array(pts), radius=26.0), 3.0)
        sub = centre[::3]
        arc = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(sub, axis=0).T))])
        d = np.hypot(sub[:, None, 0] - sub[None, :, 0], sub[:, None, 1] - sub[None, :, 1])
        far = np.abs(arc[:, None] - arc[None, :]) > 6 * hw
        if np.any(d[far] < 2 * hw + 14.0):
            continue                                              # would touch itself: reject, try next draw
        lo, hi = centre.min(0) - 45.0, centre.max(0) + 45.0
        b = TrackBuilder(f"random{seed}", (lo[0], lo[1], hi[0], hi[1]))
        b.corridor_along(centre, hw)
        for _ in range(int(rng.integers(0, 3))):                      # loose-surface patches: a different grip regime to learn
            a0 = int(rng.uniform(0.1, 0.75) * len(centre)); n = int(rng.uniform(50.0, 110.0) / 3.0)
            b.corridor_along(centre[a0:a0 + n], hw, surface=DIRT)
        L = float(np.hypot(*np.diff(centre, axis=0).T).sum())
        for f in (0.3, 0.55, 0.8):
            b.gate_on(centre, L * f, hw)
        b.gate_on(centre, L - 6, hw)
        b.set_start(centre[0, 0], centre[0, 1], float(np.arctan2(centre[3, 1] - centre[0, 1], centre[3, 0] - centre[0, 0])))
        return b.build(centre, hw, {"kind": "procedural", "seed": seed, "length": L})
    raise RuntimeError(f"could not generate a non-overlapping track for seed {seed}")
