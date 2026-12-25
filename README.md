# Project Velocity

Autonomous racing + record-research engine for Trackmania, built as independent modules behind one interface.
**Honest status:** everything is implemented and tested against a *surrogate simulator*. No part has been run against the real game yet.
The surrogate is not Trackmania physics; anything found in it is stored with `environment="sim"` and can never become a real-game fact.

**On a Windows PC/laptop?** Read `docs/START_HERE_WINDOWS.md`. The engine and the game run on the same machine (no VM).
Setup is: double-click `scripts\setup_windows.bat`, then `velocity doctor` in Command Prompt.

**New here / on a Mac?** Read `docs/START_HERE_MAC.md` (what this is - a Python program, not a web page -, Intel Mac + Boot Camp,
installing Trackmania 2020 or TMNF, and the exact commands for a first real-game run).

**Two editions, one core:** `velocity-tmnf ...` (TrackMania Nations Forever: TMInterface, keys, deterministic) and
`velocity-tm2020 ...` (Trackmania 2020: Openplanet plugin + virtual pad, real time). `velocity editions` lists their defaults;
`velocity edition-export tm2020 <folder>` writes a standalone copy. Learning / predictive / optimisation engines and what each
proposed improvement is worth: `docs/ENGINES.md`.

```
pip install -e .[dev]      # numpy + scipy (+pytest)
python -m pytest -q        # 165 tests, ~6 min on 1 core; `-n 4` with pytest-xdist
python -m velocity report  # integration limits (phase 1.1)
python -m velocity tricks  # technique research catalogue
python -m velocity audit cut|jump|tech
python -m velocity hunt cut|jump      # audit -> hypotheses -> experiments -> validated/flagged -> knowledge base
python -m velocity airtime            # jump trajectory / airtime study
python -m velocity compete tech       # competing policies + hybrids, selected on held-out scenarios
python -m velocity calibrate          # physics protocols -> fit -> identifiability
python -m velocity loop tech          # champion -> weaknesses -> experiments -> verified promotion
python -m velocity research DIR       # AUTONOMOUS cycles: generate -> schedule by value -> run (parallel) -> vault -> rank -> backup (state persists in DIR)
python -m velocity integrate tech     # policy pool, ranking, specialists, transfer matrix, stitching vs dependencies
python -m velocity verify DIR         # independently re-run a stored experiment
python -m velocity dashboard DIR      # research dashboard (real data only); --serve for a live page
python -m velocity status | bench | switch
```

## NEW (2026-12-09): v2 network for TMNF keys + real-game tooling
* `python -m velocity learn2 --mode digital ...` trains a network that drives with TMNF's four keys, under domain randomisation, on fresh tracks every generation (`docs/LEARNING.md`).
* `python -m velocity nn-bench POLICY.json` benchmarks it on held-out tracks vs per-track-tuned baselines under nominal / perturbed / strict-wall / harsh-wall / latency conditions.
* `python -m velocity real-probe | real-calibrate | real-record | real-run | real-compare | relay`: TMNF + TMInterface + Linesight's `Python_Link.as`. **Never run against the game yet**; runbook in `docs/REAL_GAME.md` (each command has `--mock` for a dry run).
* `python -m velocity speed-anomalies <run_dir> --route route.json`: map spots with unexplained speed gains in logged laps (hypotheses + trial plan).
* `python -m velocity learn2 --features v3 --symmetric ...`: shortcut-capable policy (sees the map; simulator only). Research notes: `docs/TM_RESEARCH.md`.

## NEW: learned neural-network driver + Mac support
* `python -m velocity learn` trains an MLP policy **from scratch** by evolution strategies on procedural tracks; it then drives tracks it never saw. See `docs/LEARNING.md` (results **and caveats**).
* Mac: `./scripts/setup_mac.sh`, architecture and honest limits in `docs/MAC.md` (never run on a real Mac; Trackmania itself is Windows-only, so the game runs in a VM/PC or CrossOver).

## Architecture (spec section 1)

| Spec system | Module | Notes |
|---|---|---|
| A Vehicle control | `control/line_policy.py`, `control/mpc.py` | continuous control; whole-section speed profile (forward/backward pass) + pure pursuit; CEM-MPC over the physics model |
| B Perception | `perception.py` | telemetry-first state estimator (flags derived fields) + route-relative observations. **No computer vision implemented** |
| C Physics intelligence | `physics/calibration.py` | standard experiments on any `GameInterface`, fitting, identifiability, online `ModelMonitor` trust score |
| D Reinforcement learning | `learning/` | CMA-ES (used), Gymnasium-style `VelocityEnv`, anti-hacking `RewardShaper`; see `docs/ALGORITHMS.md` |
| E Track discovery | `discovery/audit.py`, `exploit_engine.py`, `airtime.py` | geodesic cut search, gate/flank audits, jump feasibility, hypothesis testing |
| F Knowledge base | `knowledge/kb.py` | SQLite, versioned, facts vs hypotheses enforced in code |
| G Optimisation/research | `research/` | experiment manager, stats, champions, mistake analysis, prioritisation, improvement loop |
| Integration (separate) | `integration/` | the only layer that knows about games; engine never imports it |

## What was demonstrated (surrogate sim, see `runs/`)

* **Mapper-mistake cut** (`cut`): audit found an opening in the inner wall plus an unguarded 522 m stretch; the cut was 6.0 s faster than the optimised conventional route (22.5 -> 16.5 s), finished 100% of fresh scenarios, passed every gate in order.
* **Jump vs airtime** (`jump`): ramp + 50 m chasm. Model predicted +10.5 s, measured +8.5 s with 1.46 s airtime; AirtimePolicy required >= 0.58 s gain, so it was accepted. A 0.1 s gain for 1.3 s extra airtime is rejected (unit-tested).
* **Airtime study**: the theoretical minimum airtime is 1.12 s (flown at the minimum clearing speed). Slower launches cut airtime (1.16-1.26 s) but cost 0.3-0.7 s overall, so the search keeps the faster launch.
* **Calibration**: hidden "real" parameters recovered to within ~3% on identified parameters (loss 0.17 -> 0.0003).
* **Improvement loop**: champion 31.91 -> 31.27 -> 31.04 s, each promotion verified on fresh scenarios; a cycle with no verified gain is not promoted.
* **Policy competition**: six policies + two hybrids trained on 3 scenarios, ranked on 10 held-out ones. (Aggressive won on the surrogate; that says nothing about the real game.)

## Spec 5.4-11 additions (see `docs/CHANGELOG.md`, `docs/EXPERIMENTS.md`, `docs/STATUS.md`, `docs/RESEARCH.md`)

* **Competition & ranking** (`research/ranking.py`): immutable policy pool, identical-scenario evaluation, ranking by median + consistency + validity (never training reward), splits, section specialists, the seven continuous questions answered from data.
* **Champion vault** (`research/vault.py`): weights + config + training history + knowledge ids + verified times + splits + environment per version, checksums, intact-fallback, backups, an experimental pool that keeps lucky/erratic/under-validated candidates.
* **Transfer & integration** (`research/transfer.py`, `control/sectioned.py`): transplants tested one by one, naive stitching vs measured dependency cost, boundary repair, full-trajectory polish, measured section coupling, per-section (hierarchical) controllers, MPC and a switching prototype.
* **Experimentation** (`generator/scheduler/runner/engine.py`): experiments generated from mistakes, weak sections, model uncertainty, failed shortcuts, alternative trajectories, policy disagreement, unusual behaviour; value-per-cost scheduling that skips trivial, duplicate and disproven questions; transactional execution; parallel simulation workers; reproducible records; independent verification.
* **Reliability** (`store.py`, `integration/resilient.py`): atomic checksummed storage, quarantine, backups/restore, resumable CMA-ES, bounded handling of disconnects/invalid telemetry.
* **Validity** (`benchmark/rules.py`): five run categories; engine runs can never be competition-eligible.
* **Dashboard** (`dashboard.py`): every number read from the store, 'no data' otherwise, no fake activity.

## Rules the code enforces

* Completion time is the metric. Fitness adds only a small airtime tax and a robustness term; DNFs never beat finishes.
* One lucky run decides nothing (`research/stats.compare`: >= 8 runs/side, rank test, bootstrap CI, minimum gain, finish-rate check).
* The champion can only be replaced through `ChampionRegistry.try_promote`; versions are never overwritten.
* Exploit flags (observed / reproduced / valid_complete_run / rule_compliant / performance_improving) are separate. `rule_compliant` needs a rules reference and can never be set from `sim`.
* `Benchmark` cannot be built without a source URL and retrieval date; **no record times are embedded**.
* `submission_verdict`: engine-generated inputs are AI/tool-assisted and must not be submitted to human leaderboards.
* No memory modification, no anti-cheat interaction, no screenshot/synthetic-input assumptions.

## Airtime policy (your brief)

Airtime is a cost: the car only accelerates on the ground (community guidance, modelled in the surrogate). Inside a route the fitness charges
0.15 s per airborne second. Across routes, extra airtime is accepted only if the gain exceeds `max(0.25 s, 3% of baseline)` *and* is statistically significant.
Tune with `AirtimePolicy(weight, margin_s, margin_frac)`.

## What is NOT done (read before trusting anything)

See `docs/ROADMAP.md`. Short version: real-game adapters are unverified skeletons; the real car/tyre/gear model, surfaces and most tricks are not modelled;
map geometry import (GBX/Openplanet) is missing; the learned-RL path is an environment + reward, not a trained network; no GPU path; real-game parallel instances are only a safety guard.
