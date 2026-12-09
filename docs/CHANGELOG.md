# Changes made for spec sections 5.4-11 (development rule 9: report significant changes)

Procedure: inspected the project first (82-file tree, 39 passing tests), committed a git baseline, then made **additive** changes and re-ran
the original 39 tests after the modifications (all still pass). No existing identifier was removed or renamed.

## Existing files modified (all backward compatible)
| File | Change | Why it was necessary |
|---|---|---|
| `sim/vehicle.py` | `SIM_MODEL_VERSION` constant; `BatchSim.gate_t` records the time each gate is crossed | checkpoint splits (5.4/5.5) and environment version in experiment records (6.4) |
| `learning/evaluate.py` | `EvalResult` gained defaulted fields `splits`, `vsplits`; new `SectionedEvaluator` appended | splits for ranking/champion records; per-section policies (5.6/5.8). `RouteEvaluator` untouched |
| `knowledge/kb.py` | `transaction()` context manager; direct `commit()` calls routed through `_commit()` | a failed experiment must not half-write knowledge (7.3). Outside a transaction behaviour is identical |
| `learning/cmaes.py` | `state_dict/load_state_dict`; `minimize(..., checkpoint=None, checkpoint_every=1)` | training interruptions must be resumable (7.3). Old signature still works |
| `research/experiment.py` | `Experiment` gained defaulted fields: category, assistance, seeds, env_version, duration_s, created | reproducibility record (6.4), run categories (5.9) |
| `benchmark/rules.py` | added `RunCategory`, `classify_run`. `submission_verdict` unchanged | five run categories (5.9) |
| `cli.py` | new commands: status, bench, dashboard, research, integrate, verify, switch | expose the new subsystems |

## New modules
`research/{store,vault,ranking,transfer,generator,scheduler,runner,engine}.py`, `control/{sectioned,switcher}.py`,
`integration/resilient.py`, `dashboard.py`, `status.py`, `perf.py`, tests `test_{resilience_storage,competition_transfer,experiments,dashboard}.py`.

## Not changed on purpose
`ChampionRegistry` (kept for compatibility; `ChampionVault` is a drop-in with the same `current/try_promote/history`), `ImprovementLoop`, `ExploitEngine`, the simulator dynamics, the trick catalogue.

## Bugs found by the new tests/experiments (and fixed)
* `test_transfer` library function was collected by pytest as a test -> renamed `evaluate_transfer`.
* `Route.lock_mask` returned a wrong length for routes shorter than its kernel (found by a failed-hypothesis test) - fixed earlier in the session.
* Strategy switcher: MPC could stall forever after a severe disturbance (first measurement: DNF) -> bounded `max_hold` + cooldown, regression test added.
* Competition section edges were rounded, creating a sliver section -> exact end points.
* Vault dropped non-promoted candidates -> every candidate is now recorded (experimental pool with its decision).

## Learned policy + macOS pass
New: `learning/nn_policy.py`, `learning/nn_train.py`, `sim/procedural.py`, `scripts/setup_mac.sh`, `docs/{LEARNING,MAC}.md`, `tests/test_learned_policy.py`; CLI `learn`, `learn-eval`, `deploy-check`.
Modified: `velocity/__main__.py` (`__main__` guard: without it macOS/Windows `spawn` workers would re-run the CLI), `research/runner.py` (explicit `spawn` context on every OS), `dashboard.py` (`ru_maxrss` is bytes on macOS, KiB on Linux), `status.py` (new rows).

## Session 2026-12-09: neural network v2, TMNF backend (Linesight protocol), honest benchmark
Procedure: imported the zip unchanged as a baseline commit, ran the suite (**90 tests collected and passing**: the brief said 91,
but the suite contains 90), then made additive changes only. No existing identifier was removed or renamed.

### Existing files modified (all backward compatible)
| File | Change | Why |
|---|---|---|
| `sim/vehicle.py` | `BatchSim.mu_scale` (default 1.0; the grip line is skipped when it is exactly 1.0 so nominal runs are bit-identical) | per-car grip randomisation |
| `sim/procedural.py` | appended `random_track_v2` (`random_track` untouched) | more varied tracks: long straights, chicanes, varying width |
| `cli.py` | new commands `learn2`, `nn-bench`, `real-probe`, `real-record`, `real-run`, `real-calibrate`, `real-compare`, `relay` | expose the new work |
| `status.py` | new rows only | honest status of the new features |

### New modules
`learning/nn2.py`, `learning/nn_train2.py`, `learning/nn_bench.py`, `integration/tmnf_linesight.py`, `integration/mock_linesight.py`,
`integration/real_run.py`, `policy_api.py`, `docs/REAL_GAME.md`; tests `test_nn2.py`, `test_tmnf_backend.py`, `test_nn_bench.py`,
`test_policy_api_and_real_cli.py`.

### Findings that changed the design (from reading Linesight's plugin source)
* The plugin only presses **keys**, so an analog-trained network would be deployed on a different action space -> `digital` action mode.
* The plugin **listens on 127.0.0.1** -> engine runs inside the VM for real runs, or through `velocity relay`.
* The plugin **blocks the game** while Python answers -> no inference latency in the physics; training still randomises a
  one-decision delay because the tick in which a key takes effect is unknown.

### Bugs found and fixed during the session
* Mock plugin deadlock-like slowdown: Nagle + delayed ACK (40 ms per message) because the mock's socket lacked TCP_NODELAY
  (the real plugin sets `NoDelay = true`); fixed in the mock.
* `real-compare` first reported an 18 m/s error on the mock (which IS the simulator): positions were outside the open-field
  prediction world (void, no grip) and logs were off by one step relative to the calibration format. Fixed; median error 0.01 m/s.
* `physics.calibration.fit` can return parameters worse than its start point; `real-calibrate` now keeps the defaults then and says so.
* A `threading.Thread` subclass method named `_handle` shadowed Python's internal attribute (renamed).

### Failed / superseded experiments (kept on record)
* Recipe A seeds 1 and 2 were started and stopped after the first benchmark showed recipe A still leaning on lenient walls
  (strict-wall condition: DNF on 1 of 2 smoke-test tracks). Only seed 1's config line had been logged; that empty folder was removed.
* Small (16x16) nets trained from scratch on fresh random tracks barely move in 8-16 generations (digital quantisation makes
  nearby candidates drive identically); the learning unit test therefore trains a 32x32 analog net on one fixed track.

## 2026-12-09 (later): robustness, shortcuts, map imperfections, Mac guide
### Changes and why
| where | change | why |
|---|---|---|
| `sim/vehicle.py` | `reverse_a`, `reverse_vmax` (default 0 = unchanged): brake at standstill reverses | TMNF's brake key reverses; recipe A's DNFs were cars stuck nose-first in walls |
| `learning/recovery.py` (new) | hand-written stuck recovery (reverse 1 s toward the route) | gets cars out of walls; trained-with in recipe C |
| `learning/nn_train2.py` | `recover`, `track_gen`, v3 rollout with geodesic progress, `keys_for`, `track_for3` | robustness + shortcut learning |
| `learning/nn2.py` | features v3 (`RouteFeaturesV3`), `PolicySpec.symmetric`, matmul forward, no duplicate locate | see the map; share left/right learning; ~20% faster |
| `learning/geofield.py` (new) | geodesic distance-to-finish through checkpoints, rays, preview | reward and perceive cuts |
| `sim/procedural.py` | appended `random_track_v3` | training maps with gaps/infields |
| `discovery/speed_anomaly.py` (new), CLI `speed-anomalies` | find spots with unexplained speed gains in real logs | user request: map imperfections that give speed |
| `integration/real_run.py` | lap CSVs gain `z`, `vz` columns | classify vertical bumps |
| `learning/nn_bench.py` | policy-vs-policy pairs, `vp` for all methods, `--reverse`, `--gen` | fair comparisons |
| `tricks/catalog.py` | noseboost, surface imperfection, LIS entries with sources | research |
| CLI `learn2` | `--reverse --recover --features --tracks --symmetric`, popsize default 96 -> 192 | user request: bigger population |
| docs | `START_HERE_MAC.md`, `TM_RESEARCH.md`, LEARNING v2/v3 sections | user questions |

### Results (surrogate simulator only)
* Recipe B (harsher walls, contact_w 4): more tracks finished, but NOT less wall reliance - failed hypothesis, kept.
* Recipe C (B + reverse + recovery): 21/21 held-out tracks finished under all five conditions (A: 13/21 under harsh walls).
* Cut map demo: v3 takes the opening, 16.9 s vs 21.1 s for v2.

### Stopped runs (recorded, not hidden)
* Shortcut recipe S seed 0 was first started with 300 generations on 3 workers; at ~60 s/generation (5 h) it was stopped at
  generation ~10 and restarted with 150 generations on 4 workers. No result was taken from the stopped run.
