# Algorithm comparison (spec 2.1) and what was chosen

Control problem: continuous steering/throttle/brake, 100 Hz physics, deterministic-ish dynamics, sparse precision (hundredths of a second),
expensive real-time evaluation (a lap is 20-60 s of wall clock on the real game), cheap offline evaluation only on a model.

| Method | Strengths here | Limits here | Verdict |
|---|---|---|---|
| **CMA-ES** | few hundred evaluations for 20-40 parameters; handles non-smooth, noisy lap-time objectives; no gradients; exact lap time as objective | does not scale to raw-observation neural policies; needs a good parametrisation | **Primary** for line/speed/route search (implemented) |
| **Evolution Strategies (OpenAI-style)** | scales to NN policies; embarrassingly parallel | far more samples than CMA-ES at low dimension | Candidate for NN policies on the real game with many workers |
| **PPO** | stable, simple, on-policy | sample-hungry; real-time game cannot be sped up (Linesight/TMRL-style setups report hours to days) | Only for NN policy on the surrogate or with many parallel instances |
| **SAC / TD3** | sample-efficient off-policy continuous control; TMRL uses SAC on TM2020 | reward-shaping sensitive; needs a replay of real-time rollouts; precision limits on tiny time gains | Best RL fit for the real game once telemetry works (plug `VelocityEnv` into SB3 / TrackmaniaRL) |
| **Imitation learning** | bootstraps from ghost/replay data | caps at demonstrator skill; the brief says do not imitate | Warm start only |
| **MPC (CEM)** | plans across consecutive sections, handles jumps/landings via model | only as good as the model; compute per decision | Implemented; gate with `ModelMonitor.trust` |
| **Hybrid (chosen)** | model search for candidates -> real-game validation -> optional RL fine-tune | needs the calibration loop | The plan |

Search over *routes* (shortcuts, jumps) uses geodesic search on the track grid to generate candidates, the physics model to rank them, and
full gate-valid runs to validate them.
