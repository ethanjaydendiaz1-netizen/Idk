# Neural-network benchmark (SURROGATE SIMULATOR ONLY: not Trackmania)

21 held-out test tracks x 8 scenarios; created 2026-12-09 13:56:37; reverse gear (reverse_a) 0.0. Per-track median completion time; 'mean median' averages over tracks the method finished (>= 50% of runs). Lower is better.

## Condition: nominal

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalB_s0 | 20/21 | 98% | 24.56 | 44.6 |
| digital_s0 | 18/21 | 85% | 23.74 | 28.2 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.94 | 0.4 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.11 | 86.7 |

## Condition: perturbed

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalB_s0 | 21/21 | 99% | 24.66 | 46.5 |
| digital_s0 | 18/21 | 85% | 24.00 | 31.0 |
| line_untuned | 21/21 | 100% | 28.37 | 0.5 |
| line_tuned_on_test_track | 21/21 | 100% | 26.07 | 0.9 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.31 | 91.3 |

## Condition: strict_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalB_s0 | 17/21 | 83% | 26.75 | 103.1 |
| digital_s0 | 17/21 | 81% | 24.58 | 41.3 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.96 | 0.4 |
| line_tuned_on_test_track_keys | 18/21 | 86% | 38.85 | 636.8 |

## Condition: harsh_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalB_s0 | 12/21 | 62% | 23.58 | 106.0 |
| digital_s0 | 15/21 | 68% | 24.89 | 46.5 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.99 | 0.4 |
| line_tuned_on_test_track_keys | 15/21 | 78% | 38.38 | 832.8 |

## Condition: latency

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalB_s0 | 21/21 | 98% | 24.79 | 46.7 |
| digital_s0 | 18/21 | 85% | 23.98 | 30.3 |
| line_untuned | 21/21 | 100% | 28.30 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 26.04 | 0.4 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.46 | 94.8 |

## Paired differences (A - B, seconds; negative = A faster), bootstrap 95% CI over tracks both finished

| comparison | n | mean diff | 95% CI | A faster on | A-only DNF | B-only DNF |
|---|---|---|---|---|---|---|
| digitalB_s0 vs line_untuned [nominal] | 20 | -3.72 | [-4.40, -3.07] | 20 | 1 | 0 |
| digitalB_s0 vs line_untuned [perturbed] | 21 | -3.71 | [-4.42, -3.04] | 21 | 0 | 0 |
| digitalB_s0 vs line_untuned [strict_wall] | 17 | -1.35 | [-2.36, -0.07] | 14 | 4 | 0 |
| digitalB_s0 vs line_untuned [harsh_wall] | 12 | -1.24 | [-2.15, -0.27] | 9 | 9 | 0 |
| digitalB_s0 vs line_untuned [latency] | 21 | -3.51 | [-4.21, -2.83] | 21 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [nominal] | 20 | -1.46 | [-1.88, -1.07] | 19 | 1 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [perturbed] | 21 | -1.41 | [-1.87, -0.93] | 17 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [strict_wall] | 17 | +0.83 | [-0.44, +2.33] | 7 | 4 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [harsh_wall] | 12 | +0.27 | [-1.02, +1.59] | 6 | 9 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [latency] | 21 | -1.25 | [-1.76, -0.72] | 17 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track_keys [nominal] | 20 | -5.73 | [-7.70, -4.06] | 20 | 1 | 0 |
| digitalB_s0 vs line_tuned_on_test_track_keys [perturbed] | 21 | -5.65 | [-7.62, -4.00] | 21 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track_keys [strict_wall] | 15 | -13.29 | [-20.75, -7.05] | 14 | 3 | 2 |
| digitalB_s0 vs line_tuned_on_test_track_keys [harsh_wall] | 11 | -10.92 | [-15.71, -6.10] | 11 | 4 | 1 |
| digitalB_s0 vs line_tuned_on_test_track_keys [latency] | 21 | -5.67 | [-7.79, -3.88] | 21 | 0 | 0 |
| digital_s0 vs line_untuned [nominal] | 18 | -3.80 | [-4.70, -2.97] | 18 | 3 | 0 |
| digital_s0 vs line_untuned [perturbed] | 18 | -3.68 | [-4.59, -2.88] | 18 | 3 | 0 |
| digital_s0 vs line_untuned [strict_wall] | 17 | -2.12 | [-3.33, -0.73] | 15 | 4 | 0 |
| digital_s0 vs line_untuned [harsh_wall] | 15 | -0.87 | [-2.58, +1.31] | 12 | 6 | 0 |
| digital_s0 vs line_untuned [latency] | 18 | -3.63 | [-4.54, -2.82] | 18 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track [nominal] | 18 | -1.54 | [-2.20, -0.87] | 16 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track [perturbed] | 18 | -1.40 | [-2.09, -0.70] | 14 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track [strict_wall] | 17 | +0.02 | [-1.13, +1.47] | 11 | 4 | 0 |
| digital_s0 vs line_tuned_on_test_track [harsh_wall] | 15 | +1.04 | [-0.72, +3.31] | 8 | 6 | 0 |
| digital_s0 vs line_tuned_on_test_track [latency] | 18 | -1.40 | [-2.12, -0.69] | 15 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track_keys [nominal] | 18 | -5.26 | [-7.34, -3.68] | 18 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track_keys [perturbed] | 18 | -4.99 | [-6.79, -3.56] | 18 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track_keys [strict_wall] | 16 | -12.31 | [-18.73, -6.76] | 15 | 2 | 1 |
| digital_s0 vs line_tuned_on_test_track_keys [harsh_wall] | 11 | -7.97 | [-13.03, -3.68] | 11 | 4 | 4 |
| digital_s0 vs line_tuned_on_test_track_keys [latency] | 18 | -5.26 | [-7.44, -3.55] | 18 | 3 | 0 |
| line_untuned vs line_tuned_on_test_track [nominal] | 21 | +2.29 | [+1.72, +2.89] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [perturbed] | 21 | +2.30 | [+1.73, +2.91] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [strict_wall] | 21 | +2.26 | [+1.70, +2.86] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [harsh_wall] | 21 | +2.24 | [+1.68, +2.83] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [latency] | 21 | +2.26 | [+1.70, +2.86] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track_keys [nominal] | 21 | -1.89 | [-3.44, -0.66] | 16 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track_keys [perturbed] | 21 | -1.94 | [-3.56, -0.66] | 14 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track_keys [strict_wall] | 18 | -12.05 | [-18.30, -6.31] | 17 | 0 | 3 |
| line_untuned vs line_tuned_on_test_track_keys [harsh_wall] | 15 | -12.97 | [-20.56, -6.47] | 14 | 0 | 6 |
| line_untuned vs line_tuned_on_test_track_keys [latency] | 21 | -2.16 | [-3.95, -0.75] | 15 | 0 | 0 |

Tuned baseline: CMA-ES on each test track; tuned params picked on 19/21 tracks (else untuned was better on its training scenarios).