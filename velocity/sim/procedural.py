"""Procedural tracks: unlimited training/validation tracks so a learned policy cannot just memorise one layout.
Random corner mix (straights, medium bends, sharp turns/hairpins), width variation, gates at fixed lap fractions, no self-overlap."""
from __future__ import annotations
import numpy as np
from .world import TrackBuilder, World, densify, smooth_polyline, DIRT, ROAD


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


def random_track_v2(seed: int, length: float | None = None, tries: int = 80) -> World:
    """More varied generator (v1 above is unchanged): length 700-1500 m, long straights (top-speed then heavy braking), sweepers,
    90-degree corners, hairpins, chicanes/S-bends, varying corridor width along the track (5.5-12 m half-width), 0-3 dirt patches.
    Seeds >= 0 are deterministic. Still a flat 2.5D surrogate: no slopes, loops, banking or real Trackmania blocks."""
    rng = np.random.default_rng(10_000_019 + seed)
    L_target = float(rng.uniform(700.0, 1500.0)) if length is None else float(length)
    for attempt in range(tries):
        heading, pos, pts, total = 0.0, np.zeros(2), [np.zeros(2)], 0.0
        while total < L_target:
            kind = rng.random()
            if kind < 0.15:                                                   # long straight
                seg, turn = float(rng.uniform(180.0, 320.0)), float(rng.uniform(-0.1, 0.1))
            elif kind < 0.35:                                                 # sweeper
                seg, turn = float(rng.uniform(80.0, 160.0)), float(rng.choice([-1, 1]) * rng.uniform(0.25, 0.6))
            elif kind < 0.65:                                                 # medium / 90-degree corner
                seg, turn = float(rng.uniform(60.0, 140.0)), float(rng.choice([-1, 1]) * rng.uniform(0.7, 1.6))
            elif kind < 0.82:                                                 # chicane: two opposite bends close together
                sgn, a = rng.choice([-1, 1]), float(rng.uniform(0.5, 1.0))
                for t, d in ((sgn * a, rng.uniform(35.0, 60.0)), (-2 * sgn * a, rng.uniform(35.0, 60.0)), (sgn * a, 0.0)):
                    heading += t
                    if d:
                        pos = pos + d * np.array([np.cos(heading), np.sin(heading)]); pts.append(pos.copy()); total += d
                continue
            else:                                                             # hairpin
                sgn = rng.choice([-1, 1])
                heading += sgn * 1.55
                pos = pos + float(rng.uniform(38.0, 55.0)) * np.array([np.cos(heading), np.sin(heading)]); pts.append(pos.copy())
                heading += sgn * 1.55
                seg, turn = float(rng.uniform(70.0, 150.0)), 0.0; total += 45.0
            heading += turn
            pos = pos + seg * np.array([np.cos(heading), np.sin(heading)])
            pts.append(pos.copy()); total += seg
        centre = densify(smooth_polyline(np.array(pts), radius=float(rng.uniform(18.0, 30.0))), 3.0)
        n = len(centre)
        knots = rng.uniform(5.5, 12.0, size=max(3, n // 60))
        hw = np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(knots)), knots)
        sub, hws = centre[::3], hw[::3]
        arc = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(sub, axis=0).T))])
        d = np.hypot(sub[:, None, 0] - sub[None, :, 0], sub[:, None, 1] - sub[None, :, 1])
        far = np.abs(arc[:, None] - arc[None, :]) > 6 * hw.max()
        if np.any((d < hws[:, None] + hws[None, :] + 14.0)[far]):
            continue
        lo, hi = centre.min(0) - 45.0, centre.max(0) + 45.0
        b = TrackBuilder(f"rnd2_{seed}", (lo[0], lo[1], hi[0], hi[1]))
        b.corridor_along(centre, hw)
        for _ in range(int(rng.integers(0, 4))):
            a0 = int(rng.uniform(0.08, 0.8) * n); m = int(rng.uniform(40.0, 120.0) / 3.0)
            b.corridor_along(centre[a0:a0 + m], hw[a0:a0 + m], surface=DIRT)
        L = float(np.hypot(*np.diff(centre, axis=0).T).sum())
        for f in (0.25, 0.5, 0.75):
            i = min(int(f * n), n - 1)
            b.gate_on(centre, L * f, hw[i])
        b.gate_on(centre, L - 6, hw[-1])
        b.set_start(centre[0, 0], centre[0, 1], float(np.arctan2(centre[3, 1] - centre[0, 1], centre[3, 0] - centre[0, 0])))
        return b.build(centre, hw, {"kind": "procedural_v2", "seed": seed, "length": L})
    raise RuntimeError(f"could not generate a non-overlapping v2 track for seed {seed}")


def random_track_v3(seed: int, length: float | None = None, tries: int = 80, p_none: float = 0.2) -> World:
    """v2-style layout PLUS map features that make leaving the intended road worthwhile (v1/v2 are unchanged):
      * connectors: an unintended passage (road or dirt/grass) between two parts of the track that are far apart along the route
        but close in space - like a gap in a wall or a grass field between two sections on a real map;
      * infield patches: drivable dirt/grass on the inside of tight corners (corner cutting).
    Checkpoints stay on the intended route and must still be crossed in order, so some connectors are useless or illegal
    (they skip a checkpoint) - the policy has to learn which ones pay. With probability p_none a track has none of these.
    Flat 2.5D surrogate: real cuts often involve jumps, slopes or wall rides that this does not model."""
    rng = np.random.default_rng(20_000_033 + seed)
    L_target = float(rng.uniform(700.0, 1500.0)) if length is None else float(length)
    for attempt in range(tries):
        heading, pos, pts, total = 0.0, np.zeros(2), [np.zeros(2)], 0.0
        while total < L_target:
            kind = rng.random()
            if kind < 0.12:
                seg, turn = float(rng.uniform(150.0, 300.0)), float(rng.uniform(-0.1, 0.1))
            elif kind < 0.32:
                seg, turn = float(rng.uniform(80.0, 160.0)), float(rng.choice([-1, 1]) * rng.uniform(0.25, 0.6))
            elif kind < 0.6:
                seg, turn = float(rng.uniform(60.0, 140.0)), float(rng.choice([-1, 1]) * rng.uniform(0.7, 1.6))
            elif kind < 0.75:
                sgn, a = rng.choice([-1, 1]), float(rng.uniform(0.5, 1.0))
                for t, d in ((sgn * a, rng.uniform(35.0, 60.0)), (-2 * sgn * a, rng.uniform(35.0, 60.0)), (sgn * a, 0.0)):
                    heading += t
                    if d:
                        pos = pos + d * np.array([np.cos(heading), np.sin(heading)]); pts.append(pos.copy()); total += d
                continue
            else:                                                             # hairpins are common: they create cut chances
                sgn = rng.choice([-1, 1])
                heading += sgn * 1.55
                pos = pos + float(rng.uniform(38.0, 60.0)) * np.array([np.cos(heading), np.sin(heading)]); pts.append(pos.copy())
                heading += sgn * 1.55
                seg, turn = float(rng.uniform(70.0, 160.0)), 0.0; total += 45.0
            heading += turn
            pos = pos + seg * np.array([np.cos(heading), np.sin(heading)])
            pts.append(pos.copy()); total += seg
        centre = densify(smooth_polyline(np.array(pts), radius=float(rng.uniform(18.0, 30.0))), 3.0)
        n = len(centre)
        knots = rng.uniform(5.5, 12.0, size=max(3, n // 60))
        hw = np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(knots)), knots)
        sub, hws = centre[::3], hw[::3]
        arc = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(sub, axis=0).T))])
        d = np.hypot(sub[:, None, 0] - sub[None, :, 0], sub[:, None, 1] - sub[None, :, 1])
        far = np.abs(arc[:, None] - arc[None, :]) > 6 * hw.max()
        if np.any((d < hws[:, None] + hws[None, :] + 14.0)[far]):
            continue
        lo, hi = centre.min(0) - 45.0, centre.max(0) + 45.0
        b = TrackBuilder(f"rnd3_{seed}", (lo[0], lo[1], hi[0], hi[1]))
        feats = []
        if rng.random() >= p_none:
            # connectors between spatially close, route-distant points
            gap = d - hws[:, None] - hws[None, :]
            cand = np.argwhere(far & (gap < 70.0) & (np.arange(len(sub))[:, None] < np.arange(len(sub))[None, :])
                               & (np.abs(arc[:, None] - arc[None, :]) > 100.0))
            for _ in range(int(rng.integers(1, 4)) if len(cand) else 0):
                i, j = cand[int(rng.integers(len(cand)))]
                surf = ROAD if rng.random() < 0.4 else DIRT
                cw = float(rng.uniform(3.5, 7.0))
                b.corridor_along(np.array([sub[i], sub[j]]), cw, surface=surf, intended=False)
                feats.append({"type": "connector", "from_s": float(arc[i]), "to_s": float(arc[j]), "surface": int(surf), "halfw": cw})
            # infield patches on the inside of tight corners
            hd = np.unwrap(np.arctan2(np.diff(centre[:, 1]), np.diff(centre[:, 0])))
            curv = np.gradient(hd) / 3.0
            tight = np.nonzero(np.abs(curv) > 1 / 30.0)[0]
            for _ in range(int(rng.integers(0, 3)) if len(tight) else 0):
                k = int(tight[int(rng.integers(len(tight)))])
                side = np.sign(curv[k])
                tdir = centre[min(k + 1, n - 1)] - centre[max(k - 1, 0)]
                nrm = np.array([-tdir[1], tdir[0]]) / (np.hypot(*tdir) + 1e-9)
                r = float(rng.uniform(10.0, 25.0))
                c = centre[k] + nrm * side * (hw[k] + 0.5 * r)
                b.paint_disk(c, r, DIRT)
                feats.append({"type": "infield", "at_s": float(k * 3.0), "radius": r})
        b.corridor_along(centre, hw)                                          # intended road painted last: it stays road
        for _ in range(int(rng.integers(0, 3))):
            a0 = int(rng.uniform(0.08, 0.8) * n); m = int(rng.uniform(40.0, 120.0) / 3.0)
            b.corridor_along(centre[a0:a0 + m], hw[a0:a0 + m], surface=DIRT)
        L = float(np.hypot(*np.diff(centre, axis=0).T).sum())
        for f in (0.25, 0.5, 0.75):
            i = min(int(f * n), n - 1)
            b.gate_on(centre, L * f, hw[i])
        b.gate_on(centre, L - 6, hw[-1])
        b.set_start(centre[0, 0], centre[0, 1], float(np.arctan2(centre[3, 1] - centre[0, 1], centre[3, 0] - centre[0, 0])))
        return b.build(centre, hw, {"kind": "procedural_v3", "seed": seed, "length": L, "shortcut_features": feats})
    raise RuntimeError(f"could not generate a non-overlapping v3 track for seed {seed}")
