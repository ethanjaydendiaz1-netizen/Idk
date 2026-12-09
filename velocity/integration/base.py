"""Integration layer: the only place that knows about games, plugins, sockets or browsers."""
from __future__ import annotations
from ..interfaces import Capabilities


class IntegrationUnavailable(RuntimeError):
    """Raised when a backend's external dependency (game, plugin, driver) is not present."""


def research_findings() -> list[dict]:
    """Findings from the phase-1.1 investigation. Sources are community/package pages, not game-vendor docs."""
    return [
        {"backend": "TMInterface (TMNF/TMUF)", "finding": "TAS-oriented tool for Trackmania Nations/United Forever; the pip "
         "'tminterface' Python client only works with TMInterface < 2.0.0; 2.0+ exposes an AngelScript plugin API.",
         "sources": ["https://github.com/donadigo/TMInterfaceClientPython"]},
        {"backend": "TM2020 via Openplanet", "finding": "TMRL / TrackmaniaRL read telemetry through an Openplanet plugin over local TCP "
         "(TrackmaniaRL documents ports 9000 telemetry / 9001 session on localhost) and provide Gymnasium environments; Windows is the "
         "supported host, Linux/Proton is experimental.", "sources": ["https://pypi.org/project/TrackmaniaRL/", "https://github.com/trackmania-rl/tmrl"]},
        {"backend": "Determinism", "finding": "Community sources describe a fixed 100 Hz physics tick and deterministic replays built "
         "from inputs (TM2020 determinism under input changes is disputed in community threads - verify before relying on it).",
         "sources": ["https://lr.eu.psf.lt/r/TrackMania/comments/1jww598/why_dont_trackmania_race_times_measure_to_the"]},
        {"backend": "Competitive rules", "finding": "Tool-assisted runs are tracked separately (TAS leaderboards) and the community has "
         "run large replay-integrity investigations; AI/scripted runs must not be submitted as human records.",
         "sources": ["https://tasvideos.org/Forum/Topics/22766", "https://www.pcgamer.com/trackmania-dev-analyses-15-years-worth-of-records-to-root-out-the-cheaters"]},
    ]


def capability_matrix(extra: list[Capabilities] | None = None) -> list[Capabilities]:
    from .sim_adapter import SimGame
    from .openplanet_adapter import OpenplanetAdapter
    from .tmi_bridge import TMInterfaceBridge
    from .tm2020_grabdata import TM2020Game
    from .tmnf_linesight import TMNFGame
    caps = [SimGame.capabilities, OpenplanetAdapter.capabilities, TMInterfaceBridge.capabilities, TMNFGame.capabilities, TM2020Game.capabilities]
    return caps + (extra or [])


def render_report() -> str:
    lines = ["# Integration report (phase 1.1)", "",
             "Verified = exercised against the real thing in a session. Nothing below except the surrogate simulator has been verified.", ""]
    for c in capability_matrix():
        lines += [f"## {c.name}", f"- verified: **{c.verified}**", f"- telemetry: {', '.join(c.telemetry)}",
                  f"- controls: {', '.join(c.controls)}", f"- deterministic: {c.deterministic}; repeatable reset: {c.repeatable_reset}",
                  f"- replay/ghost access: {c.replay_or_ghost_access}; checkpoint events: {c.checkpoint_events}", f"- notes: {c.notes}", ""]
    lines += ["## Research findings", ""]
    for f in research_findings():
        lines += [f"- **{f['backend']}**: {f['finding']} ({'; '.join(f['sources'])})"]
    lines += ["", "## Hard limits", "- No game memory modification, no anti-cheat circumvention, no submission of engine runs to human leaderboards.",
              "- Browser canvas capture / synthetic input was NOT assumed to work and is not implemented; a local companion process is the supported route."]
    return "\n".join(lines)
