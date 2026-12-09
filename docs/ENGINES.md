# Learning, predictive and optimisation engines (and the two game editions)

Everything measured on this page is **simulator evidence**: the surrogate simulator, or a hidden-physics stand-in for "the
real game". Nothing here has run in TMNF or TM2020. Where a number is given, the run that produced it is named.

## Can this beat TMRL or match Yosh's AI? An honest position
* **No head-to-head comparison is possible yet.** TMRL and Yosh's AI drive the real TM2020; this engine has not driven any
  real game. A fair comparison needs the same map, the same game version, several laps each, and times read from the game.
  `real-run` logs ours. Put TMRL's or Yosh's times next to them only with a source URL and date (`benchmark/wr.py` refuses
  records without one). No numbers for either are hardcoded or estimated here.
* **Learning efficiency is where the design differs.** Agents that learn inside the game pay for every training lap in real
  time. Here the expensive search runs in the simulator. The game is used for (1) a few laps of transitions that fit a
  correction model (the predictive engine) and (2) evaluation. The question "how many game laps does adaptation cost?" is
  measured below against a hidden-physics stand-in. That shows whether the METHOD is efficient, not what the real gap is.
* **Driving performance** depends on how close the corrected simulator gets to the real game. That is unknown until real
  laps exist. The first real-game run is still the milestone that decides everything else.

## Your proposed ideas: promising or not (with what was built)
| idea | verdict | what exists / was built | evidence (simulator) |
|---|---|---|---|
| Learning engine | yes (core) | ES with domain randomisation (`learning/nn_train2.py`), recipes A-C, S, the editions | recipe C: 21/21 held-out tracks under 5 conditions |
| Predictive engine | **most promising for efficiency** | `learning/predictive.py`: replay buffer, learned residual dynamics, corrected simulator | from 8 laps: lap-time prediction error 0.09 s vs 0.92 s uncorrected (4 held-out tracks) |
| Optimisation engine | yes for TMNF; limited for TM2020 | `optimise/segment_bruteforce.py` (TMInterface-style input bruteforce per checkpoint segment), `shortcut_lab`, `optimize_route` | see "Optimisation engine" below |
| Segmented optimisation of track sections | yes | bruteforce works per segment; `control/sectioned.py` runs per-section controllers | see below |
| Trajectory optimiser | yes (map-specific) | line/speed search (`optimize_route`), MPC (`control/mpc.py`), bruteforce | line follower tuned per track: 27.0 s vs untuned 29.8 s on v3 maps |
| Experience replay | yes, as a data source for the model, and as hard-track replay | `ReplayBuffer`; `--hard-replay` in training | A/B test below |
| Adaptive exploration | maybe | `--hard-replay N`: fresh tracks are partly replaced by recently failed ones | A/B test below |
| Failure analyzer | yes (cheap, informative) | per-generation counts: fell / stuck on wall / stalled (`hist[...]["failures"]`); `research/mistakes.py` for time loss by section | logged in every training run since this change |
| Track understanding | yes | geodesic field + rays (`geofield.py`), shortcut lab, audit | recipe S did not beat C yet (failed hypothesis, LEARNING.md) |
| Specialised driving improvements (drift, etc.) | not in this simulator | `tricks/catalog.py` lists them; the 2.5D simulator cannot represent them | speed drifting: proven unlearnable here (LEARNING.md) |

## Predictive engine
Model-based reinforcement learning, Dyna-style: drive a few laps in the target -> store transitions in a replay buffer ->
fit what the simulator gets wrong (residual accelerations of forward speed, side slip and yaw rate) -> train the policy in
the corrected simulator -> repeat. Residual model: ridge regression on a quadratic basis plus grip-saturation terms
(lateral acceleration relative to surface grip). Robustness details found by testing: the buffer must remember which map
each transition came from (otherwise the nominal prediction uses the wrong walls/surface), and the first ridge strength
(1e-2 per sample) shrank the fit to nothing (R2 0.07; fixed value 1e-4: 0.87).

For the real game, transitions come from `real-run` logs. There is no map geometry, so the open flat field is used for the
nominal prediction. Only ground transitions without a new wall contact are used.

## Learning-efficiency experiment (`learning/efficiency.py`)
Target: `GapSim` with `HARD_GAP` (8% less engine, 14% less grip, 15% more drag, high-speed understeer, a torque dip near
48 m/s, extra slip loss). All arms start from recipe C, use the same fine-tuning settings, and are evaluated on 10 held-out
tracks x 8 scenarios in the target.

RESULTS: see the table filled in below when the runs finish.

## Optimisation engine
`velocity bruteforce <policy> <track>`: replays the policy's exact lap, then for each checkpoint segment tries K mutated
input sequences per round (steer/throttle changes and shifted input changes inside the segment), replays the whole rest
of the lap from that segment's start state, and keeps a change only if the whole lap gets faster. Deterministic, so an
accepted improvement is exact for that input sequence. TMNF + TMInterface is deterministic with rewind; TM2020 is not, so
there this engine can only suggest lines, not produce replayable inputs.

## The two editions
See `velocity editions`. TMNF: keys, 20 ms decisions, game paused while deciding, deterministic. TM2020: analog pad, 50 ms
decisions, real time, heavier latency randomisation. Same core, different defaults and trained policies
(`runs/editions/<edition>/policy.json`). `velocity edition-export <edition> <folder>` writes a standalone copy for one game.
