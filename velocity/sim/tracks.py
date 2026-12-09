"""Built-in surrogate tracks. Each one exercises a different subsystem:
  tech           corners, hairpin, chicane, dirt patch   -> racing-line search, mistake analysis
  cut            hairpin whose inner wall has an opening and no checkpoint on the apex
                 (a mapper mistake)                      -> geometry audit / unguarded-cut exploit
  jump           fork: long ground detour vs ramp + chasm -> jump-vs-airtime trade-off
  proving_ground big flat arena                          -> physics calibration protocols
"""
from __future__ import annotations
import numpy as np
from .world import TrackBuilder, World, ROAD, DIRT, densify, smooth_polyline


def _finish(b: TrackBuilder, centre: np.ndarray, hw: float, gate_dists, extra=None):
    for d in gate_dists:
        b.gate_on(centre, d, hw)
    p0, p1 = centre[0], centre[3]
    b.set_start(p0[0], p0[1], float(np.arctan2(p1[1] - p0[1], p1[0] - p0[0])))


def tech(hw: float = 9.0) -> World:
    wp = [(0, 0), (250, 0), (250, 50), (60, 50), (60, 140), (260, 140), (330, 200), (330, 300),
          (280, 300), (250, 335), (200, 335), (170, 300), (100, 300)]
    centre = densify(smooth_polyline(np.array(wp, float), radius=28), 3.0)
    b = TrackBuilder("tech", (-40, -40, 400, 400))
    b.corridor_along(centre, hw)
    b.paint_poly([(100, 140 - hw), (190, 140 - hw), (190, 140 + hw), (100, 140 + hw)], DIRT, intended=True)
    L = np.hypot(*np.diff(centre, axis=0).T).sum()
    _finish(b, centre, hw, [L * 0.3, L * 0.55, L * 0.8, L - 6])
    return b.build(centre, hw, {"kind": "tech"})


def cut(hw: float = 8.0) -> World:
    wp = [(0, 0), (300, 0), (300, 60), (0, 60), (0, 140), (150, 140)]
    centre = densify(smooth_polyline(np.array(wp, float), radius=22), 3.0)
    b = TrackBuilder("cut", (-40, -40, 360, 190))
    b.corridor_along(centre, hw)
    # MAPPER MISTAKE: opening in the inner wall + no checkpoint on the hairpin apex
    b.paint_poly([(142, hw - 2), (158, hw - 2), (158, 60 - hw + 2), (142, 60 - hw + 2)], ROAD, intended=False)
    L = np.hypot(*np.diff(centre, axis=0).T).sum()
    seg = np.hypot(*np.diff(centre, axis=0).T); s = np.concatenate([[0], np.cumsum(seg)])
    i = int(np.argmin(np.hypot(centre[:, 0] - 40, centre[:, 1] - 60)))
    _finish(b, centre, hw, [80, s[i], L - 6])
    return b.build(centre, hw, {"kind": "cut", "mistake": "inner-wall opening at x=150; no gate on apex"})


def jump(hw: float = 8.0, gap: float = 50.0, k: float = 0.25) -> World:
    wp = [(0, 0), (180, 0), (180, 110), (330, 110), (330, 0), (480, 0)]
    centre = densify(smooth_polyline(np.array(wp, float), radius=22), 3.0)
    b = TrackBuilder("jump", (-40, -40, 540, 160))
    b.corridor_along(centre, hw)
    # direct corridor east through the fork, interrupted by a chasm
    b.corridor_along(np.array([[180, 0], [335, 0]]), hw, intended=False)
    x0 = 187.0
    b.ramp((x0 + 8, 0), 0.0, 16.0, 2 * hw, k)
    b.void_rect((x0 + 16 + gap / 2, 0), 0.0, gap, 2 * hw + 2)
    L = np.hypot(*np.diff(centre, axis=0).T).sum()
    seg = np.hypot(*np.diff(centre, axis=0).T); s = np.concatenate([[0], np.cumsum(seg)])
    i = int(np.argmin(np.hypot(centre[:, 0] - 380, centre[:, 1])))
    _finish(b, centre, hw, [90, s[i], L - 6])
    return b.build(centre, hw, {"kind": "jump", "gap": gap, "k": k})


def proving_ground() -> World:
    b = TrackBuilder("proving_ground", (-100, -350, 1300, 350))
    b.paint_poly([(-90, -340), (1290, -340), (1290, 340), (-90, 340)], ROAD)
    b.gates.append([1240, -340, 1240, 340])
    b.set_start(0.0, 0.0, 0.0)
    centre = np.array([[0, 0], [1240, 0]], float)
    return b.build(centre, 300.0, {"kind": "proving_ground"})


REGISTRY = {"tech": tech, "cut": cut, "jump": jump, "proving_ground": proving_ground}


def get(name: str) -> World:
    return REGISTRY[name]()
