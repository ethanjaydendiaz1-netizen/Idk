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

## v2 (this session): robust, TMNF-key policy - `learning/nn2.py`, `nn_train2.py`, `nn_bench.py`, `recovery.py`
**Everything below is the surrogate simulator. No v2 policy has driven Trackmania yet.**

What changed vs v1 and why:
* **Observation (33 features):** 12 curvature lookaheads out to 260 m, heading of the route 15/40/80 m ahead, smoothed
  longitudinal acceleration (v1 masked it), the previous action, grip ahead, air flag. Configurable MLP (default 64x64).
* **Digital action mode:** steer in {-1,0,1}, pedal in {gas, coast, brake}. Linesight's TMInterface plugin only presses keys, so an
  analog-trained net would be deployed on a different action space. The benchmark confirms it matters: the per-track-tuned line
  follower loses ~4 s and collapses under harsh walls when forced onto keys.
* **Domain randomisation** (shared across candidates = common random numbers): vehicle params (engine, top speed, grip, tyre,
  brake, steering, yaw lag), grip scale, wall friction and bounce, a one-decision action delay, observation noise, a wrong
  reference line (sinusoidal lateral bias) and a wrong half-width. All centred on a calibrated vehicle with `learn2 --vehicle`.
* **Fresh procedural tracks every generation** (`random_track_v2`), disjoint seed ranges: train 0-500k, validation 600000+
  (model selection), test 700000+ (benchmark only).
* **ES trainer:** antithetic OpenAI-ES, per-track centred ranks, Adam, weight decay, optional cosine schedule, multi-process,
  bit-identical resume. Selected by validation score (finishing first, then time, then wall contact).
* **Reverse gear + stuck recovery (recipe C):** see below.

```
python -m velocity learn2 --mode digital --wall-fric 0.3,0.9 --wall-e 0,0.3 --contact-w 4 --schedule cosine --reverse 8 --recover --out runs/nn2/digitalC_s0
python -m velocity nn-bench runs/nn2/digitalC_s0/policy.json,runs/nn2/digitalB_s0/policy.json --tracks 20 --extra tech --reverse 8 --out runs/nn2/bench_C
```

### Results (21 held-out tracks x 8 scenarios, surrogate sim; `runs/nn2/bench_A`, `bench_B`)
| recipe (seed 0) | nominal tracks finished | mean median | contact ticks | strict-wall finished | harsh-wall finished | vs line follower tuned ON each test track (nominal) |
|---|---|---|---|---|---|---|
| A: walls fric 0.1-0.5, contact_w 2 | 18/21 | 23.74 s | 28 | 17/21 | 15/21 | -1.54 s, CI [-2.20, -0.87] |
| B: walls fric 0.3-0.9 + bounce, contact_w 4, cosine | 20/21 | 24.56 s | 45 | 17/21 | 12/21 | -1.46 s, CI [-1.88, -1.07] |

B vs A paired on tracks both finish: nominal +0.05 s [-0.37, +0.47] (no speed difference), but B finishes 3 tracks A does not.
**B did not achieve its goal**: it was meant to stop leaning on walls; it touches walls MORE and is not better under strict/harsh walls.
Kept on record as a failed hypothesis ("harsher training walls + higher contact weight reduce wall reliance").

**Failure mode found:** every A DNF is a car at 0 m/s with its nose in a wall (tight corners, or early in the lap). Without a reverse
gear nothing in the action space gets it out. TMNF reverses when brake is held at standstill, so:
* `VehicleParams.reverse_a` (default 0 = old behaviour; recipe C uses 8 m/s^2, 12 m/s cap - a HYPOTHESIS, unmeasured in-game).
* `learning/recovery.py`: hand-written rule (not learned): |speed| < 1 m/s for 0.6 s -> brake (= reverse) 1 s steering the nose
  toward the route, then hand back. Bolted onto A without retraining it rescued 1 of 4 failing tracks, and exposed a mismatch:
  A brakes at standstill, which in TMNF would reverse. Policies trained without reverse are therefore mis-specified for TMNF;
  recipe C trains with reverse on and the recovery in the loop. A policy's file records `recover`; deployment
  (`make_controller`, `real-run`) re-enables it automatically.

Still single-seed: the differences above are between single training runs; seed-to-seed spread is not yet measured.

## Not done
PPO/SAC/IQN (no PyTorch code), image/lidar inputs, learned dynamics model, distillation, residual learning on a line follower,
NN policies inside the research engine's generator/transfer, training against the real game.
