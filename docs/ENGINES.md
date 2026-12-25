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
| Predictive engine | promising for PREDICTION; policy gains not shown yet | `learning/predictive.py`: replay buffer, learned residual dynamics, corrected simulator | from 8 laps: lap-time prediction error 0.09 s vs 0.92 s uncorrected; fine-tuning in it: no significant gain (table below) |
| Optimisation engine | yes for TMNF; limited for TM2020 | `optimise/segment_bruteforce.py` (TMInterface-style input bruteforce per checkpoint segment), `shortcut_lab`, `optimize_route` | see "Optimisation engine" below |
| Segmented optimisation of track sections | yes | bruteforce works per segment; `control/sectioned.py` runs per-section controllers | see below |
| Trajectory optimiser | yes (map-specific) | line/speed search (`optimize_route`), MPC (`control/mpc.py`), bruteforce | line follower tuned per track: 27.0 s vs untuned 29.8 s on v3 maps |
| Experience replay | yes, as a data source for the model, and as hard-track replay | `ReplayBuffer`; `--hard-replay` in training | A/B test below |
| Adaptive exploration | not shown (A/B: no gain) | `--hard-replay N`: fresh tracks are partly replaced by recently failed ones | A/B test below |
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

Mean over tracks of (arm - zero-shot) per-track median lap time in the target; negative = faster; bootstrap 95% CI.

| run | arm | target laps | change vs zero-shot | 95% CI |
|---|---|---|---|---|
| hard gap, v1 (`efficiency_C`) | nominal fine-tune (control) | 0 | -0.34 s | [-0.62, -0.12] |
| | oracle parameters | 0 | -0.36 s | [-0.66, -0.08] |
| | predictive, first model (over-regularised, R2 0.07-0.20) | 24 | -0.22 s | [-0.63, +0.15] |
| | model-free (learn in the target) | 11,592 | -0.23 s | [-0.41, -0.02] |
| hard gap, v2 (`efficiency_C_v2`) | predictive, fixed model (R2 0.77-0.96) | 24 | +0.05 s | [-0.18, +0.38] |
| severe gap (`efficiency_C_severe`; zero-shot 24.79 s) | nominal fine-tune (control) | 0 | +0.10 s | [-0.37, +0.86] |
| | oracle parameters | 0 | -0.26 s | [-0.71, +0.34] |
| | predictive, fixed model | 24 | -0.09 s | [-0.45, +0.32] |
| | model-free | 11,592 | **-0.40 s** | [-0.68, -0.18] |

What this shows (simulator stand-in only):
* **Prediction works, adaptation through it does not yet.** From 8-24 target laps the corrected simulator predicts the
  hidden physics well (lap-time error 0.09 s vs 0.92 s uncorrected; R2 0.75-0.96). Fine-tuning the policy in it for 30
  generations did not produce a measurable speed gain. Not explained yet; candidates: the fine-tuning budget is small
  (48 candidates, 10 generations per round), and recipe C's domain randomisation already covers much of the gap (the policy
  finishes 96% of runs unadapted).
* **Learning in the target is expensive.** The only significant gain under the severe gap came from 11,592 target laps of
  model-free fine-tuning: about 80 hours of driving at ~25 s per lap (more, counting restarts). This is the cost profile of agents that learn
  inside the game.
* **Extra training is a confound.** Under the hard gap the control arm (more training in the plain simulator) gained as much
  as anything else. Any future claim that adaptation helps has to beat that control.
* Hypothesis kept open (not tested): spend more simulator compute per predictive round, or use the corrected model for
  planning (MPC) and the bruteforce instead of fine-tuning the network.

## Optimisation engine
`velocity bruteforce <policy> <track>`: replays the policy's exact lap, then for each checkpoint segment tries K mutated
input sequences per round (steer/throttle changes and shifted input changes inside the segment), replays the whole rest
of the lap from that segment's start state, and keeps a change only if the whole lap gets faster. Deterministic, so an
accepted improvement is exact for that input sequence. TMNF + TMInterface is deterministic with rewind; TM2020 is not, so
there this engine can only suggest lines, not produce replayable inputs.

Result (`runs/optimise/C`, simulator, recipe C's own lap as the start, 40 rounds x 32 candidates per segment = 5,120 replays
per track): every track got faster.

| track | policy lap | after bruteforce | gain |
|---|---|---|---|
| 700000 | 26.699 s | 26.123 s | -0.576 s |
| 700002 | 28.246 s | 27.808 s | -0.439 s |
| 700003 | 19.316 s | 19.004 s | -0.311 s |
| 700004 | 15.479 s | 14.866 s | -0.613 s |
| 700005 | 20.581 s | 18.534 s | -2.047 s |
| 700006 | 19.712 s | 18.764 s | -0.949 s |

Mean -0.82 s (-4.0%). Deterministic replays, so these are exact for these inputs IN THE SIMULATOR. They say the learned
policy leaves time on the table on a known map, which is what TAS bruteforce exploits. In TMNF the same procedure would run
through TMInterface's rewind on the real physics. In TM2020 it cannot (no determinism, no rewind).

## The two editions
See `velocity editions`. TMNF: keys, 20 ms decisions, game paused while deciding, deterministic. TM2020: analog pad, 50 ms
decisions, real time, heavier latency randomisation. Same core, different defaults and trained policies
(`runs/editions/<edition>/policy.json`). `velocity edition-export <edition> <folder>` writes a standalone copy for one game.

### Edition policies: results (simulator only)
Both were trained 250 generations, population 96, cosine schedule, with their edition's defaults (`runs/editions/<edition>/`).

**TM2020 edition vs recipe C under TM2020 conditions** (`runs/editions/eval_tm2020.py`, 16 held-out tracks x 8 scenarios, 25 ms physics
x hold 2 = 50 ms decisions). Paired over tracks, edition minus C, negative = edition faster:

| condition | edition - C (mean, s) | 95% CI | edition faster on | finish rate C / edition |
|---|---|---|---|---|
| nominal | -0.86 | [-1.34, -0.42] | 12 of 16 | 97.7% / 100% |
| domain-randomised, 80% one-decision delay | -0.75 | [-1.51, -0.06] | 12 of 16 | 98.4% / 99.2% |

So in the simulator, training at the game's own decision rate and latency pays off. This is not evidence about the real game:
neither car model is calibrated, and nothing here has run in Trackmania 2020.

**TMNF edition vs recipe C** (`velocity nn-bench ... --reverse 8`, `runs/editions/bench_tmnf_vs_C/`, 21 held-out tracks x 8 scenarios).
C minus edition, negative = C faster:

| condition | C - edition (s) | 95% CI |
|---|---|---|
| nominal | +0.11 | [-0.52, +0.69] |
| perturbed | +0.28 | [-0.32, +0.95] |
| strict wall | -0.42 | [-1.97, +1.07] |
| harsh wall | -1.30 | [-3.55, +0.90] (edition failed 1 track C finished) |
| latency | +0.16 | [-0.66, +0.91] |

No detectable difference. That is expected, because the TMNF edition uses recipe C's own settings. Recipe C stays the TMNF
reference policy. Both beat the untuned and the per-track-tuned line followers under nominal, perturbed and latency
conditions. Both lose to the per-track-tuned follower on harsh walls, which is a known open weakness.

## Adaptive exploration A/B: hard-track replay (`runs/experiments/hard_replay/`)
Recipe-C settings, 100 generations, population 48, 4 tracks per generation, 2 seeds per arm, equal budget. In the
`hard_replay` arm, 1 of the 4 tracks each generation is drawn from a pool of recently failed training tracks. Evaluation:
12 held-out tracks x 8 scenarios. Paired over tracks, hard_replay minus baseline, negative = hard_replay faster:

| condition | seed 0 | seed 1 | both seeds averaged | finish rate baseline (s0/s1) / hard_replay (s0/s1) |
|---|---|---|---|---|
| nominal | +0.59 [-0.19, +1.86] | +0.36 [-0.38, +1.42] | +0.47 [-0.20, +1.61] | 100/99% / 100/100% |
| harsh walls (friction 0.9) | +3.06 [+0.28, +6.15] | -0.72 [-3.59, +1.99] | +0.97 [-1.04, +3.30] | 92/90% / 100/84% |

**Verdict: failed hypothesis.** No gain was shown, the nominal trend is slightly slower, and the two seeds disagree on harsh
walls. One seed finished every harsh-wall run, but the other got worse, so the finish rate does not reliably improve either.
`--hard-replay` stays off by default and is kept for later experiments. The failure analyzer works: it counts wall hits,
stalls and falls during training. Its finding is that failures on these generated tracks are almost all wall contact, which
the ordinary domain randomisation already covers.

## Route chain search: shortcuts chained, refined, or the reference line optimised (`discovery/route_chain.py`)
`velocity route-chain <policy> <track>` runs these steps:
1. **Find.** ShortcutLab lists off-road shortcuts per checkpoint segment and prunes those that are geometrically longer, too
   narrow, or slower even with idealised driving.
2. **Drive.** Recipe C drives each surviving shortcut on 8 scenarios.
3. **Chain.** A beam search combines shortcuts from different segments. A chain is extended only while each added
   shortcut makes the lap faster.
4. **Refine.** The best chains and the reference road lap each get the same segment input bruteforce budget.
5. **Decide.** A chain is accepted only if its refined lap beats the refined reference lap. If it falls behind, the next
   combination is tried. If none wins, the reference line gets extra bruteforce rounds with new random input changes.

Results on 10 tracks (`runs/route_chain/`, simulator, glitchless: map geometry plus normal inputs). The reference lap is
the policy's median over 8 scenarios. The refined laps are one deterministic input sequence each.

| track | shortcuts found / tried | abandoned / fragile | reference: policy -> refined (s) | choice | refined lap (s) | vs refined reference | closed-loop finish of choice | longest chain tried |
|---|---|---|---|---|---|---|---|---|
| cut | 1 / 1 | 0 / 0 | 21.35 -> 20.82 | seg1:area1 | 15.25 | -5.57 | 100% | 1 |
| rnd3_5 | 3 / 2 | 0 / 0 | 26.45 -> 25.47 | seg0:area2 + seg3:area3 | 23.38 | -2.09 | 100% | 2 |
| rnd3_45 | 4 / 3 | 1 / 0 | 33.62 -> 33.21 | seg0:area4 | 29.43 | -3.78 | 100% | 2 |
| rnd3_21 | 4 / 4 | 2 / 1 | 33.58 -> 30.33 | seg0:area3 | 27.03 | -3.30 | 62% | 2 |
| rnd3_19 | 5 / 4 | 3 / 1 | 32.30 -> 31.99 | seg3:area1 | 30.86 | -1.13 | 38% (fragile) | 1 |
| rnd3_50 | 3 / 3 | 0 / 1 | 29.07 -> 28.84 | seg3:area3 | 28.12 | -0.72 | 12% (fragile) | 2 |
| rnd3_35 | 2 / 2 | 0 / 1 | 20.89 -> 20.36 | reference line | 20.36 | 0 | 100% | 2 |
| rnd3_37 | 3 / 3 | 0 / 0 | 41.32 -> 39.69 | reference line | 39.69 | 0 | 100% | 1 |
| rnd3_40 | 3 / 3 | 3 / 0 | 33.27 -> 31.04 | reference line | 31.04 | 0 | 100% | 0 |
| rnd3_2 | 1 / 0 | 0 / 0 | 26.48 -> 25.86 | reference line | 25.86 | 0 | 100% | 0 |

What this shows:
- On 6 of 10 tracks a refined shortcut route beat the refined reference line, by 0.72 to 5.57 s.
- On the other 4, every shortcut route fell behind or could not be driven. The engine then followed and optimised the
  reference line: 0.53 to 2.23 s faster than the policy's own lap.
- Chaining matters both ways:
  - On rnd3_5 the two-shortcut chain won.
  - On rnd3_50 and rnd3_45, adding a second shortcut made the lap slower, so the chain was not extended. On rnd3_50 the
    chain was also refined and still fell behind (29.29 s vs 28.84 s), so the next option was tried.
- On the "cut" map, the earlier line-search lab had called this shortcut "feasible_slower". Driven by the trained policy,
  it is 5.6 s faster. The lab's verdict was a weakness of its line-search driver, not of the route.
- **Two winners are fragile.** The closed-loop policy finishes them in only 12% and 38% of scenarios. They are usable as
  a fixed input sequence on a deterministic game (TMNF through TMInterface), but not as policy behaviour. The report
  flags them.
- Abandoned shortcuts (the policy never got through) are not proven impossible. Training on shortcut-rich maps is the
  way to reach them.

## Learning efficiency round 3 (simulator only) - `runs/experiments/efficiency2/`
Setup:
- Recipe-C settings trained from scratch for 150 generations, cosine schedule, 2 seeds per arm.
- Every arm is compared with pop96 on the 21 held-out test tracks x 8 scenarios.
- Paired bootstrap 95% CI over (track, seed) pairs where both finished. Negative = faster than pop96.
- Laps used: pop96, guided8 and widewall 115,200; pop192 230,400; pop384 460,800.

| arm | nominal (s) | harsh walls (s) | latency (s) | tracks not finished, harsh walls (arm / pop96) | verdict |
|---|---|---|---|---|---|
| pop192 | -0.77 [-1.40, -0.30] | -1.60 [-3.63, +0.40] | -0.77 [-1.30, -0.34] | 1 / 9 | faster, at 2x the laps |
| pop384 | -1.25 [-2.06, -0.60] | -0.99 [-3.39, +1.45] | -1.08 [-1.80, -0.50] | 0 / 9 | faster, at 4x the laps |
| guided8 (guided ES, k=8) | -0.38 [-0.89, +0.04] | +0.04 [-1.48, +1.58] | -0.36 [-0.86, +0.02] | 0 / 7 | not shown |
| widewall (wall friction 0.10-0.90) | -0.28 [-1.12, +0.40] | **-2.25 [-4.43, -0.44]** | -0.16 [-1.00, +0.56] | 1 / 8 | better on harsh walls, no cost nominal |

What this shows:
- **A bigger population gives a faster final policy**, but only measured at the same number of generations, so the
  bigger arms used 2x and 4x the laps. On the 6 validation tracks, pop384 after 30 generations (the same 115,200 laps as
  pop96's whole run) already had a lower mean lap (24.8 / 25.2 s) than pop96's final (25.7 / 26.0 s). That hints the
  bigger population is also better per lap, but it was NOT checked on the held-out tracks.
- **Wide wall-friction randomisation** is the only change that made harsh walls significantly faster, with no
  measurable cost on nominal conditions.
- **Guided ES** shows no significant gain. It stays off by default.

## Failed hypothesis: expert iteration (distil bruteforce-refined laps into the policy) - `runs/experiments/expert_iter/`
Setup:
- Start from recipe C.
- Each round:
  - drive 48 fresh training tracks with the policy;
  - improve each lap with segment bruteforce;
  - replay the improved inputs to get (observation, action) labels;
  - fit by behaviour cloning with an L2 anchor to the previous weights.
- 3 rounds per anchor strength (0.3 and 3.0). Judged against C on the held-out tracks.

| anchor | round | bruteforce gain per lap (s) | label agreement before -> after fit | nominal vs C (s) | harsh walls vs C (s) | latency vs C (s) |
|---|---|---|---|---|---|---|
| 0.3 | 1 | 0.43 | 0.71 -> 0.83 | +1.41 [+0.79, +2.03] | +5.13 [+3.14, +6.95] | +2.02 [+1.31, +2.73] |
| 0.3 | 2 | 0.95 | 0.90 -> 0.93 | +28.8 [+24.6, +33.3] | +35.7 [+23.5, +44.2] | +25.8 [+20.6, +30.7] |
| 0.3 | 3 | 3.55 | 0.94 -> 0.96 | no paired tracks | no paired tracks | no paired tracks |
| 3.0 | 1 | 0.43 | 0.71 -> 0.83 | +1.54 [+1.00, +2.10] | +5.71 [+3.35, +8.43] | +1.86 [+1.22, +2.52] |
| 3.0 | 2 | 0.92 | 0.90 -> 0.92 | +18.2 [+14.3, +22.1] | +18.9 [+17.8, +19.9] | +19.6 [+15.3, +24.6] |

Notes:
- Anchor 3.0 round 3 was stopped. After round 2 had made the policy about 18 s slower, it could not change the verdict.
- Every round made the policy **slower**, and the slowdown compounds round after round.
- Agreement with the labels rises while lap times fall apart. Copying about 93% of the expert's actions is not enough:
  the remaining errors put the car in states the labels never covered (classic behaviour-cloning drift). The growing
  "bruteforce gain" is the optimiser repairing an ever-worse policy, not progress.
- Bruteforce stays useful as a per-track optimiser (route chain search, segment optimiser). It is not a training signal
  for this policy.

## Fine-tuning recipe C with population 192 + wide walls (simulator only) - `runs/experiments/finetune_C/`
Setup:
- Starts from C's weights.
- 100 generations, lr/sigma halved, cosine schedule, wall friction 0.10-0.90, 2 seeds.
- Judged against C on the same 21 held-out tracks x 8 scenarios.

| seed | nominal (s) | harsh walls (s) | latency (s) | tracks C finishes and the fine-tune does not |
|---|---|---|---|---|
| 0 | -0.17 [-0.81, +0.30] | +0.44 [-2.01, +3.05] | +0.01 [-0.60, +0.43] | 3 (finish rate 89% vs 98%) |
| 1 | +0.05 [-0.15, +0.28] | -2.10 [-4.45, -0.05] | +0.22 [-0.02, +0.49] | 0 |
| pooled | -0.05 [-0.36, +0.20] | -0.86 [-2.60, +0.87] | +0.12 [-0.20, +0.38] | 3 |

Verdict:
- **No verified improvement.** Recipe C stays the champion.
- The two seeds disagree. Seed 1 is faster on harsh walls only. Seed 0 lost three tracks.
- What helps when training from scratch (efficiency round 3) did not carry over to fine-tuning an already-trained
  policy with these settings.

## Bigger populations for stronger PCs (simulator only) - `runs/experiments/bigpop/`
Setup:
- Same harness and held-out evaluation as efficiency round 3: from scratch, 150 generations, 2 seeds.
- Paired over (track, seed). Negative = the first arm is faster.

| comparison | nominal (s) | harsh walls (s) | latency (s) |
|---|---|---|---|
| pop768 - pop96 | -0.98 [-1.78, -0.37] | -1.87 [-4.03, +0.25] | -0.86 [-1.66, -0.24] |
| pop768 - pop384 | +0.11 [-0.22, +0.40] | -0.79 [-2.83, +1.09] | +0.15 [-0.06, +0.37] |
| pop384 + wide walls - pop96 | -0.71 [-1.66, +0.09] | **-3.28 [-5.48, -1.36]** | -0.62 [-1.54, +0.20] |
| pop384 + wide walls - pop384 | +0.30 [-0.25, +0.87] | **-2.63 [-4.48, -0.98]** | +0.46 [+0.08, +0.94] |
| pop384 + wide walls - wide walls (pop96) | -0.46 [-1.00, +0.27] | -0.49 [-1.34, +0.39] | -0.49 [-0.99, +0.17] |

What this shows:
- **Population 768 is no faster than 384.** It uses twice the laps, and its validation score peaked at generation 40-50
  and then got worse (one seed's training finish rate fell to 15% by generation 150; selection by validation kept the
  generation-40 weights).
  - So the presets for 16 and 32 cores keep population 384 and use the extra cores to finish sooner.
  - Bigger populations probably need a different learning rate or sigma to pay off. That is untested.
- **Population 384 + wide walls** is the strongest combination on harsh walls: 2.6 s faster than population 384 alone.
  - It costs a little under added latency: +0.46 s [+0.08, +0.94] vs population 384.
  - Against wide walls at population 96, no condition is significantly different.

## New TMNF edition default policy: `runs/editions/tmnf/policy_v2.json` (simulator only)
How it was chosen:
- The candidate is pop384 + wide walls, seed 1. It was picked among 2 seeds on the 21-track test set, which biases that
  result.
- So it was re-tested on **64 fresh tracks** (seeds 700021-700084) that it had never seen, 8 scenarios each.
- The candidate was named before this run.

| candidate minus ... | nominal (s) | harsh walls (s) | latency (s) | tracks the other finishes and the candidate does not |
|---|---|---|---|---|
| recipe C | **-0.87 [-1.65, -0.37]** | **-1.93 [-3.24, -0.65]** | **-0.50 [-0.76, -0.25]** | 0 |
| previous TMNF default (`policy.json`) | -0.06 [-0.43, +0.27] | **-2.65 [-4.14, -1.23]** | +0.08 [-0.18, +0.35] | 0 |

Verdict:
- Equal to the previous default in normal conditions and with latency.
- 2.65 s faster with harsh walls, and it finishes more tracks.
- It is now the TMNF edition's default (`velocity/editions.py`). The old file is kept unchanged.

Caveats:
- **The same recipe with seed 0 was NOT better than C** (harsh walls +1.55 s [+0.14, +2.97], finishing 78% vs 90%).
  The gain depends on the training seed. Train 2 or more seeds and keep the one that wins on fresh tracks.
- Status: **tested-in-sim**. Not verified on the real game.
- Full numbers: `runs/experiments/confirm_pop384ww/`.

## TM2020 edition with the new recipe: did NOT beat the old default (simulator only) - `runs/editions/tm2020_v2/`
Setup:
- TM2020 settings: analog, 25 ms x hold 2, delay on 80% of scenarios.
- Population 384, wall friction 0.10-0.90, contact_w 4, 150 generations, 2 seeds.
- Seed 1 was picked on the 21-track test set (24.11 s vs 24.96 s mean lap; both seeds finished all 21).
- It was confirmed on 64 fresh tracks (700021-700084) against `runs/editions/tm2020/policy.json`. That old default was
  trained with population 96 for 250 generations.

| candidate - old default | mean (s) | 95% CI | tracks only one of them fails (candidate / old) |
|---|---|---|---|
| TM2020 nominal | **+0.93** | [+0.52, +1.35] | 0 / 0 |
| TM2020 latency DR | **+0.90** | [+0.29, +1.47] | 0 / 1 |
| harsh walls | +0.35 | [-1.23, +1.91] | 1 / 8 |

Verdict:
- Slower in the two main TM2020 conditions. The pre-registered rule keeps the old default.
- The candidate finishes far more harsh-wall tracks (it fails 1 that the old one finishes; the old one fails 8 that it
  finishes), but that does not outweigh being about 0.9 s slower.
- A likely cause, untested: the old default had 250 generations against 150. The recipe that won for TMNF does not
  carry over unchanged.

### Follow-up: 300 generations -> new TM2020 default `runs/editions/tm2020/policy_v3.json` (simulator only)
Setup:
- Same recipe as the 150-generation attempt, trained for 300 generations.
- Seed 1 was picked on the test set (24.45 s vs 24.83 s).
- Confirmed on a **new** fresh set (700085-700148) against the old default.

| candidate - old default | mean (s) | 95% CI | tracks only one of them fails (candidate / old) |
|---|---|---|---|
| TM2020 nominal | +0.44 | [-0.26, +0.89] | 0 / 1 |
| TM2020 latency DR | +0.20 | [-0.51, +0.78] | 0 / 1 |
| harsh walls | **-1.96** | [-3.33, -0.77] | 0 / 9 |

Verdict:
- The pre-registered rule is met: not significantly slower anywhere, significantly faster on harsh walls, and it never
  fails a track the old default finishes. It is now the TM2020 edition default. The old file is kept unchanged.

Honest caveats:
- On nominal and latency the point estimates lean slower (+0.44 s, +0.20 s), just not significantly. This is a
  **robustness** upgrade: it finishes 11 more track-conditions and is about 2 s faster when walls are grippy. It is not
  a raw-speed upgrade.
- This is the second attempt with this recipe (the 150-generation one lost). The confirmation tracks were new, but two
  tries make a lucky pass somewhat more likely.
- If laps in the real game show it slower than `policy.json` on clean runs, drive the old one instead by
  passing it to real-run: `real-run runs/editions/tm2020/policy.json ...`.
- Status: tested-in-sim, not verified on the real game.

## In-game optimisation for TMNF: `velocity real-optimise` (tested over the mock plugin protocol only)
The segment bruteforce used to run only in the simulator. `optimise/game_bruteforce.py` runs it **in the game** through
TMInterface's exact rewind (`TMNFGame.save_state/load_state`).

How it works:
- Start from a finished `real-run` lap.
- For each checkpoint segment: rewind to the segment's start, mutate the inputs there, and replay the rest of the lap.
- Keep a change only if the whole lap is at least one tick faster and the run passes the glitchless guard: no speed
  *gain* above 60 m/s² (losses are allowed, walls stop cars hard), no teleport, no lost checkpoint.
- A final replay from the start must reproduce the time exactly, or nothing is claimed.

Outputs: `inputs.npy`, `inputs.txt`, a TMInterface script export (format unverified), and `result.json`. `velocity
real-replay` drives saved inputs and logs them.

Dry run over the mock Linesight plugin (surrogate simulator, track 700001):
- The policy lap went from 27.09 s to 26.22 s with 15 tries per segment: 60 replays in 0.9 min.
- `real-replay` reproduced 26.22 s exactly, twice.
- This is NOT a game result. How much the real game gives, and how fast it runs at TMInterface speed 10, is unknown until
  someone runs it.

Tests: `tests/test_game_bruteforce.py`:
- improves a finished lap, and the replay matches exactly;
- save/rewind over the mock protocol is exact;
- the guard never accepts a fake glitch;
- every press in the script export has a matching release.

## In-game learning on one map (TMNF): `real-finetune`, `real-pipeline` (mock plugin only)
- From reset(), TMNF repeats a lap exactly, so evolution strategies can run directly on the game: one lap per candidate,
  and every measurement is exact.
- The policy's own network and the best network ever driven are kept. A final lap must reproduce the best time exactly.
- The result is a **map-specific** network, labelled as such. It never replaces an edition default.

Dry run over the mock Linesight plugin (surrogate simulator, track 700001, default TMNF policy). This is NOT a
real-game result:

| stage | lap |
|---|---|
| AI policy lap | 27.09 s |
| after in-game fine-tune (6 generations x 9 laps) | 25.83 s |
| after in-game input bruteforce (15 tries per segment) | 24.55 s |
| logged confirmation replay | 24.55 s (exact) |

## TMNF v3: 300 generations (sim; NOT promoted, recorded as a failed confirmation)
Recipe: pop384, wide walls, 300 generations, training seeds 10 and 11. Seed 0 was picked on the test set.
Pre-registered confirmation vs `policy_v2` on fresh tracks 700149-700212:

| condition | candidate - v2 | 95% CI | DNF only cand/v2 |
|---|---|---|---|
| nominal | -0.22 s | [-0.50, +0.03] | 0/1 |
| harsh walls | -1.55 s | [-3.45, +0.21] | 0/1 |
| latency | -0.27 s | [-0.60, +0.04] | 1/0 |

- Faster on average everywhere, but no interval excludes zero, so the rule says KEEP `policy_v2`.
- The networks are kept in `runs/editions/tmnf_v3/` and go back into selection in campaign round `tmnf_r4` (best of 4).

## Campaign round tm2020_r4: 2 more seeds of the 300-generation recipe (sim; nothing promoted)
| network | test tracks finished | mean lap |
|---|---|---|
| new seed 2 | 20/21 | 25.01 s |
| new seed 3 | 20/21 | 24.37 s |
| v3 seed 0 | 20/21 | 24.48 s |
| v3 seed 1 = current default `policy_v3` | **21/21** | 24.47 s |

- The current default ranked first, so the new seeds are not better.
- Selection picked the default itself, so the "confirmation" compared it with itself (+0.00 s): that comparison is invalid.
- `runs/campaign/round.py` now excludes the current default from selection and stops with KEEP when the default ranks first.

## Campaign round tmnf_r4: best of 4 runs of the 300-generation recipe (sim; nothing promoted)
Selection on the 21 test tracks:
- new seeds 2 and 3: 21/21 finished at 24.36 s, and 20/21 at 23.66 s;
- v3 seed 0: 21/21 at 23.60 s;
- **v3 seed 1: 21/21 at 23.56 s, picked.**

Confirmation vs `policy_v2` on fresh tracks 700341-700404:

| condition | candidate - v2 | 95% CI | DNF only cand/v2 |
|---|---|---|---|
| nominal | -0.16 s | [-0.44, +0.08] | 0/0 |
| harsh walls | -0.20 s | [-1.58, +1.10] | 1/1 |
| latency | -0.15 s | [-0.43, +0.10] | 0/0 |

- Not significant anywhere, so KEEP `policy_v2`.
- Together with TMNF v3: 300 generations give at most about 0.2 s over `policy_v2` (150 generations). Same-size
  networks look close to a plateau. The next round tests whether network size is the limit.

## Campaign round tm2020_wide: 128x128 network, twice as wide (sim; nothing promoted)
Selection on the 21 test tracks:
- **seed 0: 21/21 finished at 24.51 s, picked;**
- seed 1: 20/21 at 23.87 s.

Confirmation vs `policy_v3` (64x64) on fresh tracks 700405-700468:

| condition | candidate - v3 | 95% CI | DNF only cand/v3 |
|---|---|---|---|
| nominal | -0.11 s | [-0.33, +0.14] | 1/0 |
| latency DR | -0.40 s | [-0.92, +0.06] | 1/1 |
| harsh walls | +0.35 s | [-0.56, +1.34] | 1/2 |

- Not significant, so KEEP `policy_v3`.
- With twice the width, the result is no better than the same-size retraining runs: network size is not what limits
  TM2020 here.
- What limits it is more likely the simulator and its features (what the car can sense) than training effort.

## Campaign round tmnf_wide: 128x128 network (sim; nothing promoted)
Selection on the 21 test tracks:
- **seed 0: 21/21 finished at 23.66 s, picked;**
- seed 1: 21/21 at 23.69 s.

Confirmation vs `policy_v2` on fresh tracks 700277-700340:

| condition | candidate - v2 | 95% CI | DNF only cand/v2 |
|---|---|---|---|
| nominal | +0.16 s | [-0.05, +0.38] | 1/0 |
| harsh walls | -0.22 s | [-1.46, +1.09] | 1/0 |
| latency | +0.20 s | [-0.01, +0.40] | 1/0 |

KEEP `policy_v2`. The wide network trained 2.5x slower and is, if anything, slightly slower.

## 24-hour campaign summary (Dec 24-25; simulator only)
Five pre-registered rounds, each confirmed on its own 64 fresh tracks. **No promotion:**

| round | idea | best result vs default |
|---|---|---|
| tmnf_v3 | 300 generations | -0.22 / -1.55 / -0.27 s, not significant |
| tm2020_r4 | best of 4 seeds | the default ranked first |
| tmnf_r4 | best of 4 seeds | -0.16 / -0.20 / -0.15 s, not significant |
| tm2020_wide | 128x128 | -0.11 / -0.40 / +0.35 s, not significant |
| tmnf_wide | 128x128 | +0.16 / -0.22 / +0.20 s, not significant |

Conclusion:
- In this simulator, the current defaults are at a plateau. More generations, more seeds and a bigger network all move
  lap times by less than about 0.3 s.
- Further gains in the simulator would need new information for the policy, not more of the same training:
  - what the car can sense (features);
  - map geometry for real maps;
  - a better simulator.
- The largest expected gain is in the real game:
  - `real-finetune` / `real-pipeline` on TMNF learn directly from exact game laps;
  - real laps can calibrate the simulator.

Lesson recorded: round 2 compared the default with itself; `round.py` now excludes it.
Resumability was tested for real: a container restart killed tmnf_r4, and the queue resumed it with nothing lost
except its first minutes.
