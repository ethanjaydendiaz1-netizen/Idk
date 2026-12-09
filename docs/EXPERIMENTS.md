# Measured results of this session (all on the SURROGATE simulator, one CPU core, one run each)

These are **engine behaviour measurements, not Trackmania results**. Raw outputs are in `runs/`. Single runs with small budgets: the
signs and sizes of small effects are not stable (e.g. an earlier smaller trial of the stitching experiment gave a dependency cost of -0.06 s; this one +0.32 s).

## Policy competition, transfer and integration (`runs/integrate_tech.log`)
* Three presets trained on 3 scenarios, ranked on 10 *held-out* scenarios by completion time: cornering 32.73 s, aggressive 33.13 s, conservative 33.87 s (std 0.04-0.06 s). Section specialists reported: conservative on section 2 (0.70 s faster than the overall best there) even though it ranks last overall.
* **Naive stitching** of each section's best policy predicted 32.00 s; driving it actually took 32.32 s: **+0.32 s dependency cost**, i.e. summing the best sections was over-optimistic. Boundary repair (full-lap re-optimisation of knots near section edges) reached 31.77 s; a whole-trajectory polish gave 32.02 s (worse than the repair on held-out scenarios, i.e. over-fitting the 3 training scenarios).
* All three combined policies beat the best single policy on held-out scenarios in this run (+0.39 / +0.94 / +0.69 s).
* **Transfer matrix**: 24 single-section transplants tested independently: **10 helped, 2 no effect, 12 hurt** - combining policies does not automatically help.
* **Section coupling** (perturb only section *i*'s line; std of time in section *j*): downstream effects are 9-16 % of the own-section effect; there is a smaller upstream effect (planning looks ahead). Values in the log.

## Autonomous research engine (`runs/research_tech.log`, 2 cycles, 2 workers)
* bootstrap champion -> v2 (+0.89 s, vault-validated) -> v3 (+0.31 s). Two other candidates in cycle 1 were rejected by the vault because the champion had already improved. Cycle 2 skipped two questions as "already answered positively".
* `velocity verify` independently re-executed the latest experiment from its stored spec/seeds/config: **identical** (max abs diff 0.0).
* Compute ledger: 5 experiments, 1060 rollouts, 41 s wall, 25 s CPU. Machine has **1 core**, so the 2 workers gave no speed-up; correctness of the parallel path is tested (same answers as serial), speed-up is not measured.

## Compute efficiency (`runs/bench.log`)
Batched simulation: 3.1k car-steps/s at batch 1 -> 1.41M at batch 512 (**453x**). CPU only; no GPU path exists.

## Dynamic strategy switching (`runs/switch.log`, 5 random disturbances)
Line follower vs line follower + MPC takeover: with the untuned line MPC was 0.6-0.7 s faster in all 5; against an **optimised** line it was still 0.3-0.9 s faster. The first version had a failure (MPC stalled and never returned control, DNF) that the safeguard fixed. Caveat: MPC drives the *model*, which here is the same model as the simulator - a real game will not be that kind.

## Not measured / not done
Anything on the real game; GPU; parallel real game instances; neural-network policy training; PPO/SAC/IQN comparisons; policy distillation.
