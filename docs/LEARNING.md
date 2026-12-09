# The learned policy (machine learning, not a scripted bot)

`velocity/learning/nn_policy.py`: a 16-32-32-2 MLP (1.6k weights): observation -> steering and a throttle/brake pedal. No racing line, speed profile or pure-pursuit inside it.
`nn_train.py`: trained **from random weights** by evolution strategies (antithetic sampling, rank shaping, Adam), fully batched, checkpoint/resume.
`sim/procedural.py`: unlimited random tracks (corner mix, hairpins, dirt patches) so it cannot memorise one layout.

**What is learned:** everything from observations to pedals. **What is fixed code:** the observation features (lateral offset, heading error, curvature lookahead, speed, air flag, grip ahead...), the simulator, and the training objective. A positive throttle bias is used at initialisation.
Training signal = gate-capped route progress, a big bonus for finishing that scales with completion time, and a wall-contact cost. The reported metric is always real completion time on held-out tracks.

```
python -m velocity learn --train "random:100-107" --val "random:200-202" --out runs/my_policy --generations 110
python -m velocity learn-eval runs/my_policy/policy.json --test "random:300-304,tech"
python -m velocity deploy-check runs/my_policy/policy.json     # proves GameInterface path == training path
```
Deployment: `NNController` + `rollout_on_game(game, controller)` work with any `GameInterface` (use `hold=2` on a 100 Hz game; training used 50 Hz).

## Measured results (surrogate sim, one training run, `runs/nn/eval_multi.log`)
Trained 110 generations (137 s) on 8 random tracks. On tracks it **never saw**, 8 fresh scenarios each, completion time:

| track | learned NN | hand-built line follower (untuned) | line follower CMA-ES-tuned on that track |
|---|---|---|---|
| random300 | 17.40 s (8 hits) | 20.54 s | 22.01 s |
| random301 | 19.92 s (33 hits) | 24.58 s | 24.87 s |
| random302 | 16.20 s (1) | 19.27 s | 22.64 s |
| random303 | 19.47 s (21) | 23.35 s | 24.96 s |
| random304 | 16.80 s (2) | 20.74 s | 23.91 s |
| tech (hand-built, hairpin + dirt) | 29.16 s (112) | 34.05 s | 33.05 s |

All 100 % finish. **Caveats, please read:** (1) the NN touches walls (hits column; the hand-built follower never does) and the surrogate's wall model is lenient, so part of its speed is a simulator artefact that would not survive a real game; (2) the "tuned" baseline had only 12 CMA-ES generations and is sometimes *worse* than untuned, so don't read it as the best a hand-built controller can do; (3) one training run, one seed; (4) all of this is the surrogate simulator, not Trackmania.
Earlier failures worth knowing: trained on 6 simpler tracks it generalised to new random tracks but **failed (0 % finish) on the hand-built `tech` track**; adding hairpins and dirt to the generator fixed that. A first version learned to scrape walls (27.6 s, ~90 contact ticks) until contact was penalised.
Trained on `tech` alone (150 generations): 27.9 s, 100 % finish, ~30 contact ticks (`runs/nn/tech_policy.json`) - it memorises that track.

## Not done
PPO/SAC/IQN (no PyTorch code), image/lidar inputs, learned dynamics model, training against the real game.
