# Neural-network benchmark (SURROGATE SIMULATOR ONLY: not Trackmania)

21 held-out test tracks x 8 scenarios; created 2026-12-09 14:38:11; reverse gear (reverse_a) 8.0. Per-track median completion time; 'mean median' averages over tracks the method finished (>= 50% of runs). Lower is better.

## Condition: nominal

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 99% | 24.82 | 43.8 |
| digitalB_s0 | 20/21 | 98% | 24.56 | 44.6 |
| digital_s0 | 18/21 | 85% | 23.74 | 35.5 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.94 | 0.4 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.11 | 86.7 |

## Condition: perturbed

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 99% | 24.97 | 43.8 |
| digitalB_s0 | 21/21 | 99% | 24.66 | 46.5 |
| digital_s0 | 18/21 | 85% | 24.00 | 35.8 |
| line_untuned | 21/21 | 100% | 28.37 | 0.5 |
| line_tuned_on_test_track | 21/21 | 100% | 26.07 | 0.9 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.31 | 91.3 |

## Condition: strict_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 98% | 27.37 | 63.7 |
| digitalB_s0 | 17/21 | 83% | 26.75 | 103.1 |
| digital_s0 | 17/21 | 81% | 24.58 | 52.6 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.96 | 0.4 |
| line_tuned_on_test_track_keys | 18/21 | 86% | 38.85 | 636.8 |

## Condition: harsh_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 95% | 29.74 | 48.5 |
| digitalB_s0 | 12/21 | 61% | 23.58 | 90.6 |
| digital_s0 | 13/21 | 60% | 23.73 | 43.2 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.99 | 0.4 |
| line_tuned_on_test_track_keys | 15/21 | 78% | 38.23 | 832.8 |

## Condition: latency

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 99% | 24.87 | 42.6 |
| digitalB_s0 | 21/21 | 98% | 24.79 | 46.7 |
| digital_s0 | 18/21 | 85% | 23.98 | 37.1 |
| line_untuned | 21/21 | 100% | 28.30 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 26.04 | 0.4 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.46 | 94.8 |

## Paired differences (A - B, seconds; negative = A faster), bootstrap 95% CI over tracks both finished

| comparison | n | mean diff | 95% CI | A faster on | A-only DNF | B-only DNF |
|---|---|---|---|---|---|---|
| digitalC_s0 vs digitalB_s0 [nominal] | 20 | +0.31 | [-0.22, +0.99] | 11 | 0 | 1 |
| digitalC_s0 vs digitalB_s0 [perturbed] | 21 | +0.30 | [-0.25, +1.00] | 13 | 0 | 0 |
| digitalC_s0 vs digitalB_s0 [strict_wall] | 17 | +0.38 | [-0.68, +1.63] | 9 | 0 | 4 |
| digitalC_s0 vs digitalB_s0 [harsh_wall] | 12 | +0.17 | [-1.10, +1.78] | 7 | 0 | 9 |
| digitalC_s0 vs digitalB_s0 [latency] | 21 | +0.08 | [-0.45, +0.66] | 13 | 0 | 0 |
| digitalC_s0 vs digital_s0 [nominal] | 18 | +0.02 | [-0.38, +0.41] | 9 | 0 | 3 |
| digitalC_s0 vs digital_s0 [perturbed] | 18 | -0.12 | [-0.58, +0.35] | 9 | 0 | 3 |
| digitalC_s0 vs digital_s0 [strict_wall] | 17 | +0.63 | [-0.58, +1.81] | 6 | 0 | 4 |
| digitalC_s0 vs digital_s0 [harsh_wall] | 13 | +0.27 | [-1.25, +1.61] | 7 | 0 | 8 |
| digitalC_s0 vs digital_s0 [latency] | 18 | -0.13 | [-0.60, +0.34] | 10 | 0 | 3 |
| digitalC_s0 vs line_untuned [nominal] | 21 | -3.40 | [-4.30, -2.52] | 19 | 0 | 0 |
| digitalC_s0 vs line_untuned [perturbed] | 21 | -3.40 | [-4.33, -2.49] | 19 | 0 | 0 |
| digitalC_s0 vs line_untuned [strict_wall] | 21 | -0.86 | [-2.39, +1.16] | 16 | 0 | 0 |
| digitalC_s0 vs line_untuned [harsh_wall] | 21 | +1.52 | [-0.64, +4.23] | 11 | 0 | 0 |
| digitalC_s0 vs line_untuned [latency] | 21 | -3.43 | [-4.34, -2.53] | 20 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [nominal] | 21 | -1.12 | [-1.85, -0.29] | 17 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [perturbed] | 21 | -1.10 | [-1.87, -0.26] | 15 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [strict_wall] | 21 | +1.41 | [-0.25, +3.61] | 10 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [harsh_wall] | 21 | +3.76 | [+1.35, +6.70] | 6 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track [latency] | 21 | -1.17 | [-1.91, -0.39] | 16 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track_keys [nominal] | 21 | -5.29 | [-7.15, -3.78] | 21 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track_keys [perturbed] | 21 | -5.34 | [-7.21, -3.77] | 20 | 0 | 0 |
| digitalC_s0 vs line_tuned_on_test_track_keys [strict_wall] | 18 | -13.35 | [-19.46, -7.91] | 18 | 0 | 3 |
| digitalC_s0 vs line_tuned_on_test_track_keys [harsh_wall] | 15 | -11.85 | [-17.90, -6.62] | 14 | 0 | 6 |
| digitalC_s0 vs line_tuned_on_test_track_keys [latency] | 21 | -5.59 | [-7.74, -3.80] | 20 | 0 | 0 |
| digitalB_s0 vs digital_s0 [nominal] | 17 | +0.05 | [-0.37, +0.47] | 9 | 1 | 3 |
| digitalB_s0 vs digital_s0 [perturbed] | 18 | -0.11 | [-0.49, +0.26] | 9 | 0 | 3 |
| digitalB_s0 vs digital_s0 [strict_wall] | 14 | +0.27 | [-1.27, +1.56] | 5 | 3 | 3 |
| digitalB_s0 vs digital_s0 [harsh_wall] | 10 | -0.64 | [-4.11, +1.87] | 3 | 3 | 2 |
| digitalB_s0 vs digital_s0 [latency] | 18 | +0.08 | [-0.45, +0.60] | 8 | 0 | 3 |
| digitalB_s0 vs line_untuned [nominal] | 20 | -3.72 | [-4.40, -3.07] | 20 | 1 | 0 |
| digitalB_s0 vs line_untuned [perturbed] | 21 | -3.71 | [-4.42, -3.04] | 21 | 0 | 0 |
| digitalB_s0 vs line_untuned [strict_wall] | 17 | -1.35 | [-2.36, -0.07] | 14 | 4 | 0 |
| digitalB_s0 vs line_untuned [harsh_wall] | 12 | -1.25 | [-2.14, -0.27] | 9 | 9 | 0 |
| digitalB_s0 vs line_untuned [latency] | 21 | -3.51 | [-4.21, -2.83] | 21 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [nominal] | 20 | -1.46 | [-1.88, -1.07] | 19 | 1 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [perturbed] | 21 | -1.41 | [-1.87, -0.93] | 17 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [strict_wall] | 17 | +0.83 | [-0.44, +2.33] | 7 | 4 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [harsh_wall] | 12 | +0.26 | [-1.05, +1.68] | 6 | 9 | 0 |
| digitalB_s0 vs line_tuned_on_test_track [latency] | 21 | -1.25 | [-1.76, -0.72] | 17 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track_keys [nominal] | 20 | -5.73 | [-7.70, -4.06] | 20 | 1 | 0 |
| digitalB_s0 vs line_tuned_on_test_track_keys [perturbed] | 21 | -5.65 | [-7.62, -4.00] | 21 | 0 | 0 |
| digitalB_s0 vs line_tuned_on_test_track_keys [strict_wall] | 15 | -13.29 | [-20.75, -7.05] | 14 | 3 | 2 |
| digitalB_s0 vs line_tuned_on_test_track_keys [harsh_wall] | 11 | -10.85 | [-15.60, -6.04] | 11 | 4 | 1 |
| digitalB_s0 vs line_tuned_on_test_track_keys [latency] | 21 | -5.67 | [-7.79, -3.88] | 21 | 0 | 0 |
| digital_s0 vs line_untuned [nominal] | 18 | -3.80 | [-4.70, -2.97] | 18 | 3 | 0 |
| digital_s0 vs line_untuned [perturbed] | 18 | -3.68 | [-4.59, -2.88] | 18 | 3 | 0 |
| digital_s0 vs line_untuned [strict_wall] | 17 | -2.12 | [-3.33, -0.73] | 15 | 4 | 0 |
| digital_s0 vs line_untuned [harsh_wall] | 13 | -0.93 | [-2.59, +1.58] | 11 | 8 | 0 |
| digital_s0 vs line_untuned [latency] | 18 | -3.63 | [-4.54, -2.82] | 18 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track [nominal] | 18 | -1.54 | [-2.20, -0.87] | 16 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track [perturbed] | 18 | -1.40 | [-2.09, -0.70] | 14 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track [strict_wall] | 17 | +0.02 | [-1.13, +1.47] | 11 | 4 | 0 |
| digital_s0 vs line_tuned_on_test_track [harsh_wall] | 13 | +0.69 | [-1.12, +3.21] | 8 | 8 | 0 |
| digital_s0 vs line_tuned_on_test_track [latency] | 18 | -1.40 | [-2.12, -0.69] | 15 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track_keys [nominal] | 18 | -5.26 | [-7.34, -3.68] | 18 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track_keys [perturbed] | 18 | -4.99 | [-6.79, -3.56] | 18 | 3 | 0 |
| digital_s0 vs line_tuned_on_test_track_keys [strict_wall] | 16 | -12.31 | [-18.73, -6.76] | 15 | 2 | 1 |
| digital_s0 vs line_tuned_on_test_track_keys [harsh_wall] | 10 | -8.01 | [-13.25, -3.57] | 10 | 5 | 3 |
| digital_s0 vs line_tuned_on_test_track_keys [latency] | 18 | -5.26 | [-7.44, -3.55] | 18 | 3 | 0 |
| line_untuned vs line_tuned_on_test_track [nominal] | 21 | +2.29 | [+1.72, +2.89] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [perturbed] | 21 | +2.30 | [+1.73, +2.91] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [strict_wall] | 21 | +2.26 | [+1.70, +2.86] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [harsh_wall] | 21 | +2.24 | [+1.68, +2.83] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track [latency] | 21 | +2.26 | [+1.70, +2.86] | 0 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track_keys [nominal] | 21 | -1.89 | [-3.44, -0.66] | 16 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track_keys [perturbed] | 21 | -1.94 | [-3.56, -0.66] | 14 | 0 | 0 |
| line_untuned vs line_tuned_on_test_track_keys [strict_wall] | 18 | -12.05 | [-18.30, -6.31] | 17 | 0 | 3 |
| line_untuned vs line_tuned_on_test_track_keys [harsh_wall] | 15 | -12.82 | [-20.42, -6.30] | 14 | 0 | 6 |
| line_untuned vs line_tuned_on_test_track_keys [latency] | 21 | -2.16 | [-3.95, -0.75] | 15 | 0 | 0 |

Tuned baseline: CMA-ES on each test track; tuned params picked on 19/21 tracks (else untuned was better on its training scenarios).