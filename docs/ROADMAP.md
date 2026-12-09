# Status per phase (honest)

Legend: DONE = implemented + tested on the surrogate; PARTIAL; TODO. Nothing is verified on the real game.

| Spec | Status | Where / gap |
|---|---|---|
| 1.1 Game integration | PARTIAL | report + unverified adapters; no real backend run |
| 1.2 Track reconstruction | PARTIAL | geometry is rasterised from builder input; **no GBX/Openplanet map import**; no true 3D (heights only via ramps); slopes/loops not represented |
| 1.3 State estimation | DONE (telemetry) | `perception.StateEstimator`; no vision |
| 1.4 Physics calibration | DONE on surrogate | protocols, fitting, identifiability, `ModelMonitor` |
| 1.5 Baseline | DONE | `velocity baseline` records time, speed, hits, airtime |
| 2.1 RL research | DONE (doc) + CMA-ES | `docs/ALGORITHMS.md`; no trained PPO/SAC network |
| 2.2 Reward engineering | DONE | anti-hacking tests |
| 2.3-2.4 Adaptive/predictive | DONE | whole-section speed profile; CEM-MPC |
| 2.5 Racing line search | DONE | knot offsets via CMA-ES |
| 2.6 Multiple policies | DONE | six presets + hybrids, held-out ranking |
| 3.1-3.3 Exploit discovery | DONE on surrogate | cuts, gate/flank audits, jumps; experiments recorded |
| 3.2 Physics exploits (drift, bugslide, speedslide, uberbug...) | **TODO** | catalogued as unverified hypotheses; surrogate cannot represent them |
| 3.6 Classification | DONE | independent flags, `rule_compliant` locked |
| 4.1-4.6 Knowledge/research | DONE | KB, mistakes, manager, loop, prioritisation, generalisation scenarios |
| 5.1 WR benchmark | DONE (structure) | requires user-supplied sourced record; none embedded |
| 5.2 Gap analysis | DONE | `benchmark.wr.gap_report` |
| 5.3-5.4 Final optimisation / competition | DONE on surrogate | `research/ranking.py`, `transfer.integrate_strategy` |
| 5.5 Champion protection | DONE | `research/vault.py` (weights, config, history, knowledge ids, times, splits, environment, backups, experimental pool) |
| 5.6 Cross-policy transfer | PARTIAL | transplants + stitching + sectioned controllers tested; no distillation / shared NN representations (no NN policies exist) |
| 5.7 Continuous evaluation | DONE | `Competition.answers()` (benchmark only if user supplies a sourced one) |
| 5.8 Complete-track integration | DONE (line family) | measured dependency cost, boundary repair, polish, coupling matrix, MPC, switching prototype |
| 5.9 Validity & reproducibility | DONE | `RunCategory`, `classify_run`, experiment records |
| 6.1-6.2 Generation / scheduling | DONE | `generator.py`, `scheduler.py` |
| 6.3 Parallel | PARTIAL | process workers for simulation; real-game instances only guarded (`GameInstancePool`) |
| 6.4-6.5 Reproducibility / efficiency | DONE (CPU) | records + `verify`; measured batching; no GPU |
| 7.1-7.4 Architecture / storage / errors / honesty | DONE | `store.py`, `resilient.py`, `status.py` |
| 7.5 Dashboard | DONE (static/live-refresh) | `dashboard.py`; only simulator data exists |
| 8 Research | PARTIAL | `docs/RESEARCH.md` states what was and was not researched |

## Progress 2026-12-09 (see CHANGELOG)
* P0: TMNF backend written from Linesight's plugin source + frame probe + reference-lap recorder + logged lap runner + real-vs-sim
  report + calibration command + relay; dry-run end to end against a mock plugin. **Not run against the game** (needs your VM).
* P3: v2 network (digital/TMNF keys), domain randomisation, fresh procedural tracks, multi-condition held-out benchmark with CIs and
  per-track-tuned baselines, common policy interface into vault/ranking. Not done: PyTorch PPO/SAC/MPS, distillation, residual
  learning, NN inside the autonomous research engine.
* P1, P2, P4: unchanged (no GBX import, surrogate physics unchanged, tricks unverified).

## Most valuable next steps
1. One real backend end-to-end (telemetry -> `GameInterface`) and calibration against it.
2. Map geometry import so `TrackAuditor` runs on real maps.
3. Fit a real drift/slide model from telemetry, then add it to the physics model and controller.
4. Verify catalogue tricks in-game one by one and promote KB entries only through evidence.
