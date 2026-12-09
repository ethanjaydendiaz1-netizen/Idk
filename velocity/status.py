"""Honest implementation status (spec 7.4). Levels:
  planned        not implemented
  implemented    code exists, no automated test
  tested_sim     covered by automated tests on the SURROGATE simulator only
  verified_real  exercised against the real game; requires a file under docs/real_game_evidence/ (none exists)
`status_table()` DOWNGRADES any 'verified_real' claim that has no evidence file, so the claim cannot be made by accident."""
from __future__ import annotations
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

FEATURES = [
    ("Surrogate simulator (not Trackmania physics)", "tested_sim", "tests/test_core.py"),
    ("GameInterface contract", "tested_sim", "tests/test_perception_physics_reward.py"),
    ("TM2020 Openplanet adapter", "implemented", "fails loudly without a game; wire format must be supplied"),
    ("TMInterface 2.x bridge (protocol only; AngelScript plugin not included)", "tested_sim", "tests/test_integration_and_tricks.py (mock plugin)"),
    ("Resilient game wrapper (reset retries, stale telemetry, disconnects)", "tested_sim", "tests/test_resilience_storage.py"),
    ("State estimation / observations (telemetry-first, no vision)", "tested_sim", "tests/test_perception_physics_reward.py"),
    ("Physics calibration + model monitor", "tested_sim", "tests/test_perception_physics_reward.py"),
    ("Line/speed controller, sectioned (hierarchical) controller", "tested_sim", "tests/test_competition_transfer.py"),
    ("Receding-horizon MPC", "tested_sim", "tests/test_integration_and_tricks.py"),
    ("Dynamic strategy switching (prototype)", "tested_sim", "tests/test_competition_transfer.py"),
    ("CMA-ES with resumable checkpoints", "tested_sim", "tests/test_resilience_storage.py"),
    ("Reward shaping (anti-hacking)", "tested_sim", "tests/test_perception_physics_reward.py"),
    ("Learned neural-network policy (MLP trained from scratch by evolution strategies)", "tested_sim", "tests/test_learned_policy.py"),
    ("Procedural training tracks (corner mix, hairpins, dirt patches)", "tested_sim", "tests/test_learned_policy.py"),
    ("Learned policy deployed through GameInterface (same features as training)", "tested_sim", "tests/test_learned_policy.py"),
    ("Learned policy v2: 33 features (accel unmasked, previous action, 260 m lookahead, heading-ahead), configurable MLP", "tested_sim", "tests/test_nn2.py"),
    ("Digital action mode = TMNF key space (left/right/accelerate/brake), trained end to end", "tested_sim", "tests/test_nn2.py"),
    ("Domain randomisation: vehicle params, grip, wall friction/bounce, 1-decision latency, observation noise, reference-line and width error", "tested_sim", "tests/test_nn2.py"),
    ("Procedural tracks v2 + disjoint train/validation/test seed ranges; fresh tracks every generation", "tested_sim", "tests/test_nn2.py"),
    ("Held-out multi-condition NN benchmark (bootstrap CIs, per-test-track-tuned baselines)", "tested_sim", "tests/test_nn_bench.py"),
    ("Shortcut-capable learning (sim only): geodesic progress through checkpoints, wall/void rays + shortest-path features (v3), shortcut-rich procedural maps", "tested_sim", "tests/test_shortcuts_v3.py; v3 cannot run on real maps until geometry import exists"),
    ("Mirror-equivariant policy option (left/right corners share learning)", "tested_sim", "tests/test_shortcuts_v3.py"),
    ("Map-imperfection detector: spots with unexplained speed gains in logged laps (hypotheses + trial plan)", "tested_sim", "tests/test_speed_anomaly.py on simulated laps with an injected boost; never run on real logs"),
    ("Optional reverse gear in the simulator (brake at standstill reverses, as in TMNF; constants are a hypothesis) + hand-written stuck recovery", "tested_sim", "tests/test_reverse_recovery.py; reverse speed/accel never measured in-game"),
    ("TMNF backend: TMInterface 2.x + Linesight Python_Link.as protocol (client side)", "tested_sim", "tests/test_tmnf_backend.py against a MOCK plugin written from the plugin source; never run against TMInterface"),
    ("TM2020 backend: Openplanet 'TMRL grab data' v0.3 stream (11 float32/frame) + vgamepad, real-time pacing, GO from first motion", "tested_sim", "tests/test_tm2020_mock.py against a MOCK plugin written from main.as; never run against TM2020; lap time is a wall-clock estimate"),
    ("Shortcut lab: per-checkpoint candidates, stop rules, driven verification, inconclusive vs slower, per-segment ranking, combined lap", "tested_sim", "tests/test_shortcut_lab.py; simulator geometry only"),
    ("Glitchless category rules (route / technique / glitch / review)", "implemented", "velocity/rules.py; conservative engine policy, not an official ruleset"),
    ("Editions: TMNF and TM2020 profiles over one core; standalone export", "tested_sim", "tests/test_editions.py"),
    ("Predictive engine: replay buffer + learned residual dynamics + corrected simulator", "tested_sim", "tests/test_predictive_optimise.py against a hidden-physics stand-in; never fitted to real-game data"),
    ("Optimisation engine: segment input bruteforce (deterministic, TMInterface-style)", "tested_sim", "tests/test_predictive_optimise.py; simulator inputs only, never replayed in TMNF"),
    ("Adaptive exploration (hard-track replay) + per-generation failure analyzer", "implemented", "nn_train2 hard_replay; A/B test in docs/ENGINES.md"),
    ("Real-game tooling: frame probe, reference-lap recorder, logged lap runner, real-vs-sim prediction report, TCP relay", "tested_sim", "tests/test_tmnf_backend.py, tests/test_policy_api_and_real_cli.py (mock dry runs only)"),
    ("Common policy interface (NN v1/v2 + line follower) -> evaluation, ranking, ChampionVault", "tested_sim", "tests/test_policy_api_and_real_cli.py"),
    ("NN policies inside the autonomous research engine (generated experiments, transfer)", "planned", "engine/generator/transfer still operate on line-follower vectors only"),
    ("Gradient-based RL (PPO / SAC / IQN) with PyTorch (incl. Apple MPS)", "planned", "VelocityEnv + reward exist; no torch code"),
    ("Engine runs on macOS (spawn start method, rss units, __main__ guard)", "implemented", "tests/test_learned_policy.py covers the spawn/__main__ path on LINUX only; never run on a Mac"),
    ("Track audit: cuts, unguarded stretches, jumps", "tested_sim", "tests/test_discovery.py"),
    ("Exploit validation flags (rule_compliant locked)", "tested_sim", "tests/test_discovery.py"),
    ("Drift / bugslide / speedslide / uberbug mechanics", "planned", "catalogued as unverified hypotheses only"),
    ("Map geometry import (GBX / Openplanet)", "planned", ""),
    ("Knowledge base with transactions", "tested_sim", "tests/test_knowledge_and_stats.py, tests/test_resilience_storage.py"),
    ("Persistent store, checksums, quarantine, backups", "tested_sim", "tests/test_resilience_storage.py"),
    ("Champion vault (protection, recovery, experimental pool)", "tested_sim", "tests/test_resilience_storage.py"),
    ("Policy pool, ranking, specialists, 7 evaluation questions", "tested_sim", "tests/test_competition_transfer.py"),
    ("Cross-policy transfer + complete-track integration", "tested_sim", "tests/test_competition_transfer.py"),
    ("Experiment generation / scheduling / disproven-question skipping", "tested_sim", "tests/test_experiments.py"),
    ("Reproducible experiments + independent verification", "tested_sim", "tests/test_experiments.py"),
    ("Parallel simulation workers", "tested_sim", "tests/test_experiments.py"),
    ("Real-game parallel instances", "planned", "GameInstancePool refuses to share one instance; no real backend exists"),
    ("Autonomous research cycle across restarts", "tested_sim", "tests/test_experiments.py"),
    ("Research dashboard (real data only)", "tested_sim", "tests/test_dashboard.py"),
    ("Run provenance / eligibility classification", "tested_sim", "tests/test_knowledge_and_stats.py"),
    ("World-record benchmark (user-supplied sourced values only)", "tested_sim", "tests/test_knowledge_and_stats.py"),
    ("GPU acceleration", "planned", "NumPy CPU only; measured by `velocity bench`"),
    ("ANY feature against the real Trackmania game", "planned", "no real backend has been run"),
]


def status_table():
    rows = []
    for name, level, note in FEATURES:
        if level == "verified_real" and not os.path.isdir(os.path.join(ROOT, "docs", "real_game_evidence")):
            level, note = "implemented", note + " [verified_real claim DOWNGRADED: no evidence directory]"
        rows.append({"feature": name, "level": level, "note": note})
    return rows


def render_markdown():
    out = ["# Implementation status (generated by `velocity status`)", "", "| Feature | Level | Evidence / note |", "|---|---|---|"]
    out += [f"| {r['feature']} | **{r['level']}** | {r['note']} |" for r in status_table()]
    n = {}
    for r in status_table():
        n[r["level"]] = n.get(r["level"], 0) + 1
    out += ["", "Counts: " + ", ".join(f"{k}={v}" for k, v in sorted(n.items()))]
    return "\n".join(out)
