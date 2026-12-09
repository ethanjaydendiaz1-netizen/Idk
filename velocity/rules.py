"""Run categories: what the engine may use, so results can be labelled glitchless or not.

Speedrunning communities separate runs that use only intended mechanics from runs that exploit bugs. Rules differ per
community and per game, so this module is a conservative engine policy, not an official ruleset:

  * route      - using the map as built: cutting across grass/dirt, taking another legal path between checkpoints, jumping
                 over a gap with normal driving. World-record lines do this all the time; it is allowed in GLITCHLESS.
  * technique  - normal driving skill the physics intends or tolerates and every player uses (drifts, air brake, reducing
                 airtime, speedslides, ice/dirt technique). Allowed in GLITCHLESS.
  * glitch     - a physics or collision bug that produces behaviour the game was not built for (uberbug, noseboost, nosebug,
                 TP-slides, wall clips, bugslides, TMNF-only quirks such as the "Rammstein bug"). Excluded from GLITCHLESS.
  * review     - cannot be classified automatically. A speed-anomaly spot (a block seam or bump that gives speed) might be
                 an intended bump or a collision bug; a human must look at it. Excluded from GLITCHLESS until classified.

Sources for the distinction are in docs/TM_RESEARCH.md. Whatever the category, engine inputs are tool-assisted:
they are never submitted to human leaderboards (submission/provenance gate: velocity/benchmark/rules.py).
"""
from __future__ import annotations

GLITCHLESS = "glitchless"
ANY = "any%"

ROUTE, TECHNIQUE, GLITCH, REVIEW = "route", "technique", "glitch", "review"

# trick key (velocity.tricks.catalog) -> category
TRICK_CATEGORY = {
    "reduce_airtime": TECHNIQUE,
    "airbrake": TECHNIQUE,
    "drift": TECHNIQUE,
    "speedslide": TECHNIQUE,
    "iceslide": TECHNIQUE,
    "noslide": TECHNIQUE,
    "gear_steer": TECHNIQUE,
    "neoslide": TECHNIQUE,
    "low_input_strategy": TECHNIQUE,
    "overwall": ROUTE,
    "track_cut": ROUTE,
    "bugslide": GLITCH,
    "uberbug": GLITCH,
    "nosebug": GLITCH,
    "noseboost": GLITCH,
    "tmnf_only": GLITCH,
    "bruteforce_modes": GLITCH,          # TAS tooling that searches for bug states (e.g. speed-drift railgun)
    "surface_imperfection": REVIEW,
}

# what the discovery code produces -> category
FINDING_CATEGORY = {
    "offroad": ROUTE,                    # ShortcutLab off-road area through map geometry
    "jump": ROUTE,                       # gap jump with normal driving
    "geodesic_cut": ROUTE,
    "speed_anomaly": REVIEW,             # SpeedAnomaly from real telemetry
}


def category_of(kind_or_trick: str) -> str:
    """Category of a trick key or finding kind. Unknown names are REVIEW: never assume something is allowed."""
    return TRICK_CATEGORY.get(kind_or_trick, FINDING_CATEGORY.get(kind_or_trick, REVIEW))


def allowed(kind_or_trick: str, ruleset: str = GLITCHLESS) -> bool:
    cat = category_of(kind_or_trick)
    if ruleset == ANY:
        return True
    if ruleset == GLITCHLESS:
        return cat in (ROUTE, TECHNIQUE)
    raise ValueError(f"unknown ruleset {ruleset!r}")


def label_run(used: list[str]) -> str:
    """Category label for a run that used these tricks/findings: 'glitchless' only if every one is allowed there."""
    return GLITCHLESS if all(allowed(u, GLITCHLESS) for u in used) else ANY
