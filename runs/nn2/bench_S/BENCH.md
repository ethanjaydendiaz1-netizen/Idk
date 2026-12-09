# Neural-network benchmark (SURROGATE SIMULATOR ONLY: not Trackmania)

13 held-out test tracks x 8 scenarios; created 2026-12-09 16:19:44; reverse gear (reverse_a) 8.0. Per-track median completion time; 'mean median' averages over tracks the method finished (>= 50% of runs). Lower is better.

## Condition: nominal

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| shortcutS_s0 | 12/13 | 91% | 28.18 | 72.5 |
| digitalC_s0 | 11/13 | 88% | 26.48 | 79.9 |
| line_untuned | 13/13 | 100% | 29.82 | 0.0 |
| line_tuned_on_test_track | 13/13 | 100% | 27.00 | 0.1 |
| line_tuned_on_test_track_keys | 11/13 | 88% | 31.62 | 395.7 |

## Condition: perturbed

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| shortcutS_s0 | 11/13 | 86% | 26.90 | 75.4 |
| digitalC_s0 | 12/13 | 91% | 26.15 | 70.3 |
| line_untuned | 13/13 | 100% | 29.91 | 0.3 |
| line_tuned_on_test_track | 13/13 | 100% | 27.08 | 1.3 |
| line_tuned_on_test_track_keys | 12/13 | 88% | 31.05 | 293.0 |

## Condition: strict_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| shortcutS_s0 | 12/13 | 92% | 29.29 | 79.4 |
| digitalC_s0 | 11/13 | 88% | 29.08 | 79.6 |
| line_untuned | 13/13 | 100% | 29.82 | 0.0 |
| line_tuned_on_test_track | 13/13 | 100% | 27.02 | 0.1 |
| line_tuned_on_test_track_keys | 10/13 | 79% | 45.97 | 1106.7 |

## Condition: harsh_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| shortcutS_s0 | 11/13 | 86% | 32.28 | 52.6 |
| digitalC_s0 | 10/13 | 82% | 31.72 | 55.8 |
| line_untuned | 13/13 | 100% | 29.82 | 0.0 |
| line_tuned_on_test_track | 13/13 | 100% | 27.05 | 0.1 |
| line_tuned_on_test_track_keys | 8/13 | 68% | 45.46 | 1005.3 |

## Condition: latency

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| shortcutS_s0 | 12/13 | 89% | 27.52 | 75.4 |
| digitalC_s0 | 11/13 | 90% | 26.23 | 69.5 |
| line_untuned | 13/13 | 100% | 29.91 | 0.0 |
| line_tuned_on_test_track | 13/13 | 100% | 27.10 | 0.1 |
| line_tuned_on_test_track_keys | 12/13 | 91% | 31.16 | 238.3 |

## Paired differences (A - B, seconds; negative = A faster), bootstrap 95% CI over tracks both finished

| comparison | n | mean diff | 95% CI | A faster on | A-only DNF | B-only DNF |
|---|---|---|---|---|---|---|
| shortcutS_s0 vs digitalC_s0 [nominal] | 10 | +1.00 | [-1.41, +4.28] | 7 | 1 | 2 |
| shortcutS_s0 vs digitalC_s0 [perturbed] | 11 | +1.22 | [-1.31, +4.92] | 7 | 1 | 0 |
| shortcutS_s0 vs digitalC_s0 [strict_wall] | 11 | +0.77 | [-2.34, +4.35] | 7 | 0 | 1 |
| shortcutS_s0 vs digitalC_s0 [harsh_wall] | 9 | +0.24 | [-2.28, +3.05] | 6 | 1 | 2 |
| shortcutS_s0 vs digitalC_s0 [latency] | 10 | +0.36 | [-0.65, +1.87] | 6 | 1 | 2 |
| shortcutS_s0 vs line_untuned [nominal] | 12 | -1.17 | [-4.34, +2.46] | 9 | 1 | 0 |
| shortcutS_s0 vs line_untuned [perturbed] | 11 | -2.02 | [-4.70, +1.35] | 9 | 2 | 0 |
| shortcutS_s0 vs line_untuned [strict_wall] | 12 | -0.10 | [-2.53, +2.99] | 8 | 1 | 0 |
| shortcutS_s0 vs line_untuned [harsh_wall] | 11 | +3.05 | [+0.50, +5.67] | 4 | 2 | 0 |
| shortcutS_s0 vs line_untuned [latency] | 12 | -1.91 | [-4.22, +1.42] | 10 | 1 | 0 |
| shortcutS_s0 vs line_tuned_on_test_track [nominal] | 12 | +1.58 | [-1.64, +5.20] | 8 | 1 | 0 |
| shortcutS_s0 vs line_tuned_on_test_track [perturbed] | 11 | +0.80 | [-2.08, +4.46] | 7 | 2 | 0 |
| shortcutS_s0 vs line_tuned_on_test_track [strict_wall] | 12 | +2.78 | [+0.08, +6.12] | 6 | 1 | 0 |
| shortcutS_s0 vs line_tuned_on_test_track [harsh_wall] | 11 | +5.97 | [+2.93, +9.03] | 2 | 2 | 0 |
| shortcutS_s0 vs line_tuned_on_test_track [latency] | 12 | +0.81 | [-1.53, +4.05] | 7 | 1 | 0 |
| shortcutS_s0 vs line_tuned_on_test_track_keys [nominal] | 10 | -1.89 | [-5.19, +1.62] | 8 | 1 | 2 |
| shortcutS_s0 vs line_tuned_on_test_track_keys [perturbed] | 10 | -2.62 | [-5.31, +0.11] | 8 | 2 | 1 |
| shortcutS_s0 vs line_tuned_on_test_track_keys [strict_wall] | 9 | -13.61 | [-26.10, -4.28] | 8 | 1 | 3 |
| shortcutS_s0 vs line_tuned_on_test_track_keys [harsh_wall] | 7 | -14.38 | [-25.52, -4.54] | 6 | 1 | 4 |
| shortcutS_s0 vs line_tuned_on_test_track_keys [latency] | 11 | -2.92 | [-5.67, +0.16] | 10 | 1 | 1 |
| digitalC_s0 vs line_untuned [nominal] | 11 | -3.41 | [-4.69, -2.08] | 10 | 2 | 0 |
| digitalC_s0 vs line_untuned [perturbed] | 12 | -3.34 | [-4.40, -2.32] | 12 | 1 | 0 |
| digitalC_s0 vs line_untuned [strict_wall] | 11 | -0.81 | [-2.53, +1.06] | 8 | 2 | 0 |
| digitalC_s0 vs line_untuned [harsh_wall] | 10 | +1.90 | [-0.07, +4.37] | 4 | 3 | 0 |
| digitalC_s0 vs line_untuned [latency] | 11 | -3.75 | [-4.73, -2.89] | 11 | 2 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [nominal] | 11 | -0.49 | [-1.67, +0.84] | 8 | 2 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [perturbed] | 12 | -0.43 | [-1.32, +0.61] | 8 | 1 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [strict_wall] | 11 | +2.09 | [+0.32, +3.98] | 1 | 2 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [harsh_wall] | 10 | +4.72 | [+2.66, +7.18] | 0 | 3 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [latency] | 11 | -0.85 | [-1.57, -0.10] | 8 | 2 | 0 |
| digitalC_s0 vs line_tuned_on_test_track_keys [nominal] | 10 | -4.07 | [-6.92, -1.63] | 9 | 1 | 1 |
| digitalC_s0 vs line_tuned_on_test_track_keys [perturbed] | 11 | -3.85 | [-6.56, -1.70] | 11 | 1 | 1 |
| digitalC_s0 vs line_tuned_on_test_track_keys [strict_wall] | 9 | -12.92 | [-23.48, -4.39] | 8 | 1 | 2 |
| digitalC_s0 vs line_tuned_on_test_track_keys [harsh_wall] | 7 | -10.04 | [-22.76, +0.11] | 3 | 1 | 3 |
| digitalC_s0 vs line_tuned_on_test_track_keys [latency] | 10 | -4.59 | [-7.08, -2.45] | 10 | 2 | 1 |
| line_untuned vs line_tuned_on_test_track [nominal] | 13 | +2.83 | [+2.22, +3.47] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [perturbed] | 13 | +2.82 | [+2.21, +3.46] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [strict_wall] | 13 | +2.81 | [+2.21, +3.44] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [harsh_wall] | 13 | +2.78 | [+2.17, +3.42] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [latency] | 13 | +2.81 | [+2.21, +3.44] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track_keys [nominal] | 11 | -0.97 | [-3.04, +0.63] | 4 | 0 | 2 |
| line_untuned vs line_tuned_on_test_track_keys [perturbed] | 12 | -0.88 | [-2.83, +0.63] | 5 | 0 | 1 |
| line_untuned vs line_tuned_on_test_track_keys [strict_wall] | 10 | -15.05 | [-26.62, -5.10] | 6 | 0 | 3 |
| line_untuned vs line_tuned_on_test_track_keys [harsh_wall] | 8 | -15.10 | [-28.21, -3.69] | 4 | 0 | 5 |
| line_untuned vs line_tuned_on_test_track_keys [latency] | 12 | -0.99 | [-2.82, +0.48] | 5 | 0 | 1 |

Tuned baseline: CMA-ES on each test track; tuned params picked on 13/13 tracks (else untuned was better on its training scenarios).