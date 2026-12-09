"""Trackmania technique catalogue (phase 3.2 research hypotheses).

Every entry is a *hypothesis source*, not a verified mechanic. `evidence` is what was actually found while researching
(community guides / quizzes / tooling pages, no vendor documentation), `sim_support` says whether the surrogate simulator can
represent it at all, and `verify` says how it must be confirmed in the real game before it may influence any driving rule.
Speed numbers quoted by community guides are in km/h unless stated otherwise.
"""
from __future__ import annotations
from dataclasses import dataclass, field

SRC_SKILLS = "https://sessiom.github.io/TrackmaniaSkills"
SRC_RACING = "https://racinggames.gg/misc/trackmania-beginners-guide-skills-to-master-tips-tricks-drifting-airbrake-diagonal-bugslide/"
SRC_QUIZ = "https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks"
SRC_FUZE = "https://gamesfuze.com/guides/trackmania-how-to-improve-at-all-surfaces-guide/"
SRC_GAMESTAR = "https://www.gamestar.de/artikel/trackmania-legendaere-abkuerzung,3369622.html"
SRC_GAMESTAR2 = "https://www.gamestar.de/artikel/trackmania-rueckwaerts-abkuerzung,3368229.html"
SRC_DEXERTO = "https://www.dexerto.fr/jeux-video/tutoriel-derapages-de-trackmania-2020-neodrift-grass-slide-ice-glide-1263763/"
SRC_SAIMOEN = "https://sai-moen.github.io/TMInterface-AS-SaiMoen/distributions"
SRC_TMTAS_FAQ = "https://tmtas.exchange/faq"
SRC_LIQUI = "https://liquipedia.net/trackmania/Glossary"
SRC_LIS = "https://www.trackmania.wiki/w/index.php?title=Low-Input_Strategy"
SRC_TMI_DOCS = "https://github.com/FelicianPutz/TMInterfacePublic/blob/master/docs.md"


@dataclass
class Trick:
    key: str
    name: str
    category: str
    games: str
    summary: str
    evidence: list
    sim_support: str            # 'modelled' | 'partial' | 'none'
    verify: str                 # how to confirm it in the real game
    engine_hook: str            # where the engine would exploit/test it
    status: str = "community-reported, unverified"


CATALOG = [
    Trick("reduce_airtime", "Reduce airtime", "trajectory", "TM2020 (general)",
          "Time in the air is mostly lost: the car only accelerates on the ground. Avoid jumps, take a lower jump line, and slow down over crests/walls so you don't leave the ground at the top.",
          [SRC_SKILLS, SRC_RACING, "https://trackmania.exchange/s/tr/143855"], "modelled",
          "Compare ground vs airborne trajectory speed/time on the same section with TMInterface/telemetry; measure speed delta across a jump vs. equal-length ground run.",
          "discovery.airtime (AirtimePolicy, study_jump), fitness airtime tax"),
    Trick("airbrake", "Air brake", "trajectory", "TM2020 (not TM DS per a TMDS strat guide)",
          "Braking while airborne levels the car so it lands on all four wheels, softening the landing and keeping speed.",
          [SRC_SKILLS, SRC_FUZE, "https://www.highgroundgaming.com/trackmania-beginners-guide-tips/", "https://www.speedrun.com/tmds/guides/elvdt"], "partial",
          "Log pitch/landing speed with and without brake in the air on a fixed jump; check wheel-contact timing at landing.",
          "LinePolicy.airbrake parameter; surrogate models it as pitch-error decay (an ASSUMPTION)"),
    Trick("drift", "Brake drift", "cornering", "TM2020",
          "Steer into the corner and tap/hold brake to start a drift; community guides say it works above roughly 180 km/h and is often faster than slowing down for the turn; it does not work on dirt/grass/ice.",
          [SRC_SKILLS, SRC_RACING], "partial", "Sweep entry speed/brake duration on a fixed corner, log exit speed and yaw; find real speed threshold.",
          "Add a drift action mode to the controller once telemetry shows the slip dynamics"),
    Trick("speedslide", "Speedslide", "speed gain", "TM2020, TMNF",
          "Sliding that gains speed. Reported to be initiated by driving over particular block edges (a famous TM Nations shortcut needed it initiated from the right-hand edge).",
          [SRC_QUIZ, SRC_GAMESTAR], "none", "Replay/ghost analysis of speed vs time on known slide spots; reproduce in TMInterface.", "Physics Knowledge; needs real-game model"),
    Trick("bugslide", "Bugslide", "cornering", "TMNF, TM2020",
          "Landing or drifting at ~90 degrees makes the car turn sharply as if around a circle (nose toward the pivot); used to take tight corners fast.",
          [SRC_SKILLS, SRC_QUIZ, SRC_FUZE, "https://wiki.riteme.site/wiki/User:Humulator/sandbox"], "none", "Controlled 90-degree entry sweep; measure turn radius and exit speed.", "Corner specialist policy (future)"),
    Trick("uberbug", "Uberbug", "speed gain", "TM2020 (and TMNF-era variants)",
          "Bugslide into a wall that gains speed; sometimes launches the car.", [SRC_QUIZ, "https://wiki.riteme.site/wiki/User:Humulator/sandbox"], "none",
          "Wall-contact angle/speed sweep with telemetry; log speed before/after contact.", "Wall/boundary interaction experiments (phase 3.2)"),
    Trick("nosebug", "Nosebug", "cornering", "TMNF, TM2020",
          "Turning sharply while the car is on its nose.", [SRC_QUIZ], "none", "Needs landing-pitch control to reproduce; observe via replay.", "Jump landing specialist (future)"),
    Trick("neoslide", "Neoslide / neodrift", "cornering", "TM2020",
          "Drifting at speeds under ~200 km/h (the quiz definition); a French tutorial groups neodrift, grass slide and ice glide.",
          [SRC_QUIZ, SRC_DEXERTO], "none", "Sweep drift entry speed 100-200 km/h; compare exit speed to no-drift.", "Drift mode (future)"),
    Trick("iceslide", "Ice slide", "surface", "TM2020",
          "90-degree angle slide on ice.", [SRC_QUIZ], "partial", "Ice corner sweep (surrogate has an ice surface with low grip but no slide-speed mechanic).", "SURFACE ICE in surrogate"),
    Trick("noslide", "Noslide / quantum slide", "surface", "TM2020",
          "Turning on dirt/grass/plastic without sliding (noslide); doing it while speedsliding is called a quantum slide.",
          [SRC_QUIZ], "none", "Telemetry slip-angle on dirt with/without steering input timing.", "Surface Knowledge"),
    Trick("gear_steer", "No steering during gear shifts (dirt/ice/grass)", "surface", "TM2020",
          "A beginner guide says steering while the car shifts gears drastically slows it on dirt/ice/grass; it lists shift speeds of 0/100/160/235/341 (km/h).",
          [SRC_SKILLS, SRC_FUZE], "none", "Log speed loss when steering across a shift speed on dirt; verify the thresholds.", "Controller: suppress steering around shift speeds on loose surfaces"),
    Trick("overwall", "Overwall", "route", "TM2020/TMNF",
          "Climbing over a wall (route bypass).", [SRC_QUIZ], "none", "Geometry audit for low/short walls; validate with finish rules.", "discovery.audit (wall-height needs 3D data)"),
    Trick("track_cut", "Unintended cuts / mapper mistakes", "route", "all",
          "Unexpected connections, missing checkpoints or open wall sections that let you skip route. Must still satisfy checkpoint/finish rules.",
          [SRC_GAMESTAR, SRC_GAMESTAR2], "modelled", "Run the audit on real map geometry (GBX/Openplanet block data), then validate by driving.", "discovery.audit + ExploitEngine"),
    Trick("tmnf_only", "TMNF-only quirks: Rammstein bug, bugfin, landing bug", "route/finish", "TMNF only",
          "Rammstein bug: clip a road edge and jump. Bugfin: finish by hitting the side/bottom of the finish block. Landing bug: jump on a landing.",
          [SRC_QUIZ], "none", "TMNF + TMInterface only.", "n/a for TM2020 targets"),
    Trick("bruteforce_modes", "TAS bruteforce modes (wallhugger, speed-drift railgun)", "tooling", "TMNF/TMUF via TMInterface",
          "Community TMInterface plugins include bruteforce modes named 'Wallhugger' and 'SD Railgun'; these are TAS search heuristics, indicating wall-hugging and speed-drift are exploitable behaviours.",
          [SRC_SAIMOEN], "none", "Read plugin docs; use as inspiration for search objectives. TAS-class: results are not human-leaderboard eligible.", "Search objectives for wall/drift experiments"),
    Trick("noseboost", "Noseboost (chained nosebugs)", "speed gain", "TMNF (TAS)",
          "Per the TMTAS FAQ: chaining several nosebugs can give a massive speed boost; needs precise angle and timing. 'Vanilla' TAS categories exclude uberbugs, noseboosts and TP-slides.",
          [SRC_TMTAS_FAQ, SRC_LIQUI], "none",
          "Real game only (2.5D surrogate has no pitch/roll contact). Look for unexplained positive speed residuals at landings in logged laps (discovery.speed_anomaly), then bruteforce-test offline.",
          "discovery.speed_anomaly (event type 'landing')"),
    Trick("surface_imperfection", "Small map imperfections (block seams, bumps, edges) giving a short speed gain", "speed gain", "TMNF/TM2020 (map dependent)",
          "Hypothesis from the user: tiny geometry features can push the car and add speed for a moment. Research did NOT find a documented TMNF seam/bump boost; related documented effects are nosebug/uberbug (TMTAS FAQ). Treat every instance as map-specific until measured.",
          [SRC_TMTAS_FAQ], "none",
          "Detect from telemetry: positive speed change the calibrated model cannot explain, at the same map spot on several laps (discovery.speed_anomaly). Confirm with >= 8 runs through vs. avoiding the spot.",
          "discovery.speed_anomaly"),
    Trick("low_input_strategy", "Low-Input Strategy (LIS)", "route/inputs", "TMNF",
          "A wiki reports LIS runs are found with TAS bruteforce of keyboard inputs; Trackmania Exchange banned the strategy from its leaderboards (wiki claim, unsourced there).",
          [SRC_LIS], "none", "TAS-class; never submit. Inspiration for digital-action search only.", "n/a"),
]

RESEARCH_GAPS = [
    "TM2020 effect blocks (turbo/turbo2, engine off, slow-motion, fragile, cruise, reactor boost, no-steer/no-brake) were not researched.",
    "Per-car differences (Stadium/Snow/Rally/Desert) and their physics were not researched.",
    "Exact drift/bugslide/speedslide mechanics have no vendor documentation; numbers above are community-quoted.",
    "Gear/engine model, tyre model and collision model of the real game are not modelled; they must be identified from telemetry (physics.calibration).",
    "Surface list (dirt, grass, ice, plastic, wood, ...) grip values are unknown and must be fitted per surface.",
]


def as_markdown() -> str:
    out = ["# Trackmania technique research (hypotheses, not verified mechanics)", "",
           "Sources are community guides/quizzes/tooling pages; none are vendor documentation. Every entry needs in-game verification.", ""]
    for t in CATALOG:
        out += [f"## {t.name}", f"- category: {t.category}; games: {t.games}; status: {t.status}", f"- {t.summary}",
                f"- surrogate-sim support: **{t.sim_support}**", f"- how to verify: {t.verify}", f"- engine hook: {t.engine_hook}",
                "- sources: " + ", ".join(t.evidence), ""]
    out += ["## Research gaps (not covered)", ""] + [f"- {g}" for g in RESEARCH_GAPS]
    return "\n".join(out)


def hypotheses_for_kb(kb, environment="real_game", track=None):
    """Seed the knowledge base with every catalogue trick as an UNVERIFIED exploit hypothesis."""
    ids = []
    for t in CATALOG:
        ids.append(kb.add("exploit", t.name, t.summary, environment, track, {"trick": t.key, "verify": t.verify, "sources": t.evidence}, entry_id=f"trick-{t.key}"))
    return ids
