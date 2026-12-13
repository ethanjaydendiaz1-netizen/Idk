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

**Recipe C results** (`runs/nn2/bench_C`, every method driven WITH reverse gear 8 m/s^2): C finishes **21/21** held-out tracks under
every condition (nominal, perturbed vehicle, strict walls, harsh walls, latency); A finished 13/21 and B 12/21 under harsh walls.
Speed on tracks all finish is unchanged (C vs A nominal +0.02 s [-0.38, +0.41]). vs the line follower tuned on each test
track: nominal -1.12 s [-1.85, -0.29] (C faster), strict walls +1.41 s [-0.25, +3.61], harsh walls +3.76 s [+1.35, +6.70]
(C slower: it survives harsh walls but still leans on them). Training finish rate rose from ~60-70% (B) to ~90-100% (C).
Recipe C is the current best for real-game runs (`runs/nn2/digitalC_s0/policy.json`).

Still single-seed: the differences above are between single training runs; seed-to-seed spread is not yet measured.

## v3: shortcuts (simulator only) - `learning/geofield.py`, `features="v3"`, `random_track_v3`
World records routinely leave the intended road while still crossing every checkpoint (see docs/TM_RESEARCH.md). v2 cannot:
it is rewarded for route arclength and only sees the route. v3 changes both:
* **Progress = geodesic**: shortest drivable ground distance to the finish through the remaining checkpoints, precomputed per
  map (one Dijkstra per checkpoint stage, 0.04-0.4 s per map). A cut that saves 300 m is rewarded as 300 m of progress.
* **Inputs (47)**: v2's 33 + 9 wall/void rays (-90..+90 deg, 120 m) + direction of the shortest way at the car and 8/16/32/48 m
  along it + remaining geodesic distance, "shortcut gain" vs the route, off-route flag.
* **Training maps** `random_track_v3`: v2 layouts + unintended connectors (road or grass/dirt) between parts of the track that are
  close in space, and grass infields inside tight corners. ~25-40% of maps have a useful cut; some connectors skip a checkpoint
  and are useless (the policy must learn which).
* **Mirror-symmetric network** (`--symmetric`): exact left/right equivariance; every corner teaches its mirror image.

Demo (`runs/nn2/cut_demo`, one hand-built map with a mapper mistake, trained on that map only, 60 generations): v2 finishes
in 21.1 s along the road; **v3 finds the opening and finishes in 16.9 s** (trace passes through the gap). That shows the
mechanism works; held-out results are in `runs/nn2/bench_S` once training finishes.
**Limit:** v3 needs map geometry. Real TMNF maps cannot be imported yet, so v3 policies refuse real-game deployment.
Jumps/air shortcuts, wall rides and real block physics are not in the field or the simulator.

### Recipe S vs recipe C on shortcut-rich test maps (`runs/nn2/bench_S`, simulator only)
S (`--features v3 --symmetric`, 150 generations) vs C (v2 features, 300 generations), 13 held-out v3 maps x 8 scenarios,
reverse gear for every method: **no clear difference**. S - C = +1.00 s nominal, 95% CI [-1.41, +4.28] (S faster on 7 of
10 tracks both finished, but much slower on a few); S finished 12/13 tracks, C 11/13. Under every condition the CI contains
zero. **Failed hypothesis (kept):** "seeing the map" did not turn into faster laps within 150 generations. Likely reasons,
untested: half the training budget of C; 47 inputs instead of 33; the shortcuts on random v3 maps are rarely worth taking.
The shortcut LAB (map geometry + line search) does find the large cuts; the policy does not learn them reliably yet.

## Map imperfections - `discovery/speed_anomaly.py`, `velocity speed-anomalies`
Scans logged real laps for spots where the car gains speed the calibrated model cannot explain, on several laps at the same
place. Every result is a hypothesis with a trial plan (>= 8 runs over the spot vs >= 8 avoiding it). Sim test: an injected
0.2 m/s boost is found from 6 laps without false alarms; 0.05 m/s is not. Never run on real logs yet.

## Not done
PPO/SAC/IQN (no PyTorch code), image inputs, residual learning on a line follower, NN policies inside the research
engine's generator/transfer, map geometry import (needed for v3 and the route chain search in-game), training against the
real game. (A learned residual dynamics model now exists: the predictive engine. Distillation was tried as expert
iteration and failed; see above.)

## Failed hypothesis: hard-track replay (adaptive exploration)
Replacing 1 of 4 training tracks per generation with a recently failed one did not help: nominal +0.47 s [-0.20, +1.61]
(slower trend), harsh walls +0.97 s [-1.04, +3.30], 2 seeds per arm, with the seeds disagreeing. Details in `docs/ENGINES.md`.
Off by default.

## Efficiency round 3 and expert iteration (simulator only)
- A bigger ES population (192, 384) gave significantly faster held-out laps than 96, at the cost of more laps.
- Wide wall-friction randomisation (0.10-0.90) made harsh-wall laps 2.25 s faster [-4.43, -0.44], with no nominal cost.
- Guided ES (k=8): no significant gain; off by default.
- Failed hypothesis: expert iteration made the policy slower in every round (+1.4 s after round 1, +18 to +29 s after
  round 2). Behaviour cloning drifts off the labelled states.

Details for all of these are in `docs/ENGINES.md`. A fine-tune of recipe C with population 192 + wide walls is in
`runs/experiments/finetune_C/`.
