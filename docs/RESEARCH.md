# Research notes (spec section 8)

What was **actually looked up** in this project (web search results/pages, not full paper reads), what was **not**, and how Velocity differs.
Nothing here is vendor documentation. I did not watch videos or read other projects' source code.

## Found and used
| Topic | What I found | Used for |
|---|---|---|
| TMInterface | TAS tool for TMNF/TMUF; the pip `tminterface` client only works with TMInterface < 2.0.0; 2.0+ is driven by AngelScript plugins (github.com/donadigo/TMInterfaceClientPython) | `integration/tmi_bridge.py` (protocol only; plugin not included) |
| TMRL / TrackmaniaRL | TM2020 via an Openplanet plugin streaming telemetry over local TCP, Gymnasium environments, SAC; Windows host (pypi.org/project/TrackmaniaRL, github.com/trackmania-rl/tmrl) | `integration/openplanet_adapter.py` (unverified skeleton); algorithm choice notes |
| Linesight | TMNF through TMInterface, IQN, many parallel game instances, progress measured on a virtual checkpoint line (github.com/Linesight-RL/linesight and its docs). A Linesight-derived project's README (as I read it) states its runs are tool-assisted and must not go to official leaderboards | parallel-instance safety design; `benchmark/rules.py` |
| "Yosh" Trackmania AI | Only secondary press coverage (PC Gamer, The Drive, The Autopian, Dexerto): a multi-year effort training AIs on Trackmania, a reported record-beating result, and an open debate about whether it "crosses the line". I did not verify the claimed times or the tooling | reinforces the strict run-category / eligibility rules; **no times or methods from it are used or hard-coded** |
| Community technique knowledge | guides/quizzes (see `docs/TRICKS_RESEARCH.md`) | trick catalogue (all unverified) |
| Racing-line / trajectory optimisation, model-based RL | Titles/abstracts only: minimum-lap-time free-trajectory optimisation (arXiv 2511.13522), a physics-driven agent for time-optimal planning and control (UniTN), model-based RL with simulation priors (arXiv 2610.26757), attenuated residual policy optimisation (arXiv 2603.12960) | motivates the "calibrated model + search + residual/learned policy" direction; **not read in depth, nothing copied** |

## Not researched in this pass (stated from background knowledge only)
PPO/SAC/TD3/IQN original papers, policy-distillation literature, track-geometry reconstruction from game files (GBX), automated experiment-management frameworks.
A quick search found **no Trackmania-specific learned-dynamics-model project**, which is only a statement about that search, not evidence that none exists.

## How Velocity differs (design intent; Velocity is unproven on the real game, the systems above are not)
| Aspect | Existing systems (as understood) | Velocity |
|---|---|---|
| Core method | end-to-end RL on one track (IQN/SAC), progress via checkpoints | calibrated physics model + CMA-ES/MPC search for lines and routes; RL is an optional layer (`VelocityEnv`, anti-hacking reward) |
| Shortcuts | found by the learner or by humans | **audit by search** (geodesic cuts, unguarded stretches, jump feasibility) -> hypotheses -> gate-valid validation -> flags |
| Physics | the game is the model | model is *fitted and monitored* (`ModelMonitor` trust) and wrong-model regimes are detected |
| Research process | training runs | experiment manager: generation from mistakes/uncertainty/disagreement, value-based scheduling, disproven-question skipping, reproducibility records with independent verification |
| Safety of results | champion = latest checkpoint | protected champion vault (checksums, backups, experimental pool, no overwrite) |
| Validity | stated in READMEs | enforced in code: run categories, `rule_compliant` locked, no embedded record times |
| Weakness | | no real backend run yet; surrogate physics; no learned network; most tricks unmodelled |
