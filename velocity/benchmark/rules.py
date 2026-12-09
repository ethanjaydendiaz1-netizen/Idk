"""Competitive-rule gate. The engine can *benchmark* against records; it must never present its own runs as human records."""
from __future__ import annotations
from dataclasses import dataclass
from enum import Enum


@dataclass
class RunProvenance:
    environment: str                 # 'sim' | 'tmnf_tminterface' | 'tm2020_openplanet' ...
    input_source: str = "engine"     # engine-generated inputs are tool/AI-assisted by definition
    anti_cheat_touched: bool = False
    memory_modified: bool = False
    rules_reference: str | None = None


def submission_verdict(p: RunProvenance) -> tuple[bool, str]:
    if p.environment == "sim":
        return False, "Simulator run: not a Trackmania result."
    if p.memory_modified or p.anti_cheat_touched:
        return False, "Run touched protected memory / anti-cheat: invalid, do not submit anywhere."
    if p.input_source == "engine":
        return False, ("Engine-generated inputs are AI/tool-assisted. Do not submit to human leaderboards; compare against them as a benchmark only, "
                       "or use a category that explicitly allows tool assistance.")
    return bool(p.rules_reference), "human-input run; requires an explicit rules reference" if not p.rules_reference else "ok"


class RunCategory(str, Enum):
    EXPERIMENTAL = "experimental"                       # real game, unvalidated / engine in development
    TOOL_ASSISTED_RESEARCH = "tool_assisted_research"   # real game, engine- or tool-generated inputs
    OFFLINE_SIMULATION = "offline_simulation"           # surrogate simulator: not a Trackmania result
    NORMAL_GAMEPLAY = "normal_gameplay"                 # human input, no assistance, but rules not yet checked
    COMPETITION_ELIGIBLE = "competition_eligible"       # human input + explicit rules reference + no assistance


def classify_run(p: RunProvenance, validated: bool = False) -> RunCategory:
    """Single place that decides what a result IS. The engine's own runs can never be COMPETITION_ELIGIBLE."""
    if p.environment == "sim":
        return RunCategory.OFFLINE_SIMULATION
    if p.memory_modified or p.anti_cheat_touched:
        return RunCategory.EXPERIMENTAL      # invalid for any category; kept only as a research artefact
    if p.input_source == "engine":
        return RunCategory.TOOL_ASSISTED_RESEARCH if validated else RunCategory.EXPERIMENTAL
    return RunCategory.COMPETITION_ELIGIBLE if p.rules_reference else RunCategory.NORMAL_GAMEPLAY
