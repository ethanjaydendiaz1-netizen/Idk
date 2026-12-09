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
