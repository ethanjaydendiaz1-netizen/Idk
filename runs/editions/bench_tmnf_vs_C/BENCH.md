# Neural-network benchmark (SURROGATE SIMULATOR ONLY: not Trackmania)

21 held-out test tracks x 8 scenarios; created 2026-12-09 17:05:10; reverse gear (reverse_a) 8.0. Per-track median completion time; 'mean median' averages over tracks the method finished (>= 50% of runs). Lower is better.

## Condition: nominal

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 99% | 24.82 | 43.8 |
| tmnf | 21/21 | 100% | 24.71 | 40.9 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.94 | 0.4 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.11 | 86.7 |

## Condition: perturbed

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 99% | 24.97 | 43.8 |
| tmnf | 21/21 | 100% | 24.68 | 43.6 |
| line_untuned | 21/21 | 100% | 28.37 | 0.5 |
| line_tuned_on_test_track | 21/21 | 100% | 26.07 | 0.9 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.31 | 91.3 |

## Condition: strict_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 98% | 27.37 | 63.7 |
| tmnf | 21/21 | 98% | 27.79 | 83.6 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.96 | 0.4 |
| line_tuned_on_test_track_keys | 18/21 | 86% | 38.85 | 636.8 |

## Condition: harsh_wall

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 95% | 29.74 | 48.5 |
| tmnf | 20/21 | 93% | 29.80 | 73.7 |
| line_untuned | 21/21 | 100% | 28.22 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 25.99 | 0.4 |
| line_tuned_on_test_track_keys | 15/21 | 78% | 38.23 | 832.8 |

## Condition: latency

| method | tracks finished | mean finish rate | mean median (s) | mean wall-contact ticks |
|---|---|---|---|---|
| digitalC_s0 | 21/21 | 99% | 24.87 | 42.6 |
| tmnf | 21/21 | 100% | 24.71 | 41.7 |
| line_untuned | 21/21 | 100% | 28.30 | 0.0 |
| line_tuned_on_test_track | 21/21 | 100% | 26.04 | 0.4 |
| line_tuned_on_test_track_keys | 21/21 | 100% | 30.46 | 94.8 |

## Paired differences (A - B, seconds; negative = A faster), bootstrap 95% CI over tracks both finished

| comparison | n | mean diff | 95% CI | A faster on | A-only DNF | B-only DNF |
|---|---|---|---|---|---|---|
| digitalC_s0 vs tmnf [nominal] | 21 | +0.11 | [-0.52, +0.69] | 9 | 0 | 0 |
| digitalC_s0 vs tmnf [perturbed] | 21 | +0.28 | [-0.32, +0.95] | 9 | 0 | 0 |
| digitalC_s0 vs tmnf [strict_wall] | 21 | -0.42 | [-1.97, +1.07] | 11 | 0 | 0 |
| digitalC_s0 vs tmnf [harsh_wall] | 20 | -1.30 | [-3.55, +0.90] | 11 | 0 | 1 |
| digitalC_s0 vs tmnf [latency] | 21 | +0.16 | [-0.66, +0.91] | 10 | 0 | 0 |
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
| tmnf vs line_untuned [nominal] | 21 | -3.52 | [-4.59, -2.33] | 20 | 0 | 0 |
| tmnf vs line_untuned [perturbed] | 21 | -3.68 | [-4.70, -2.59] | 20 | 0 | 0 |
| tmnf vs line_untuned [strict_wall] | 21 | -0.44 | [-1.99, +1.48] | 15 | 0 | 0 |
| tmnf vs line_untuned [harsh_wall] | 20 | +1.94 | [+0.17, +3.78] | 8 | 1 | 0 |
| tmnf vs line_untuned [latency] | 21 | -3.59 | [-4.66, -2.37] | 20 | 0 | 0 |
| tmnf vs line_tuned_on_test_track [nominal] | 21 | -1.23 | [-2.13, -0.06] | 16 | 0 | 0 |
| tmnf vs line_tuned_on_test_track [perturbed] | 21 | -1.39 | [-2.22, -0.32] | 18 | 0 | 0 |
| tmnf vs line_tuned_on_test_track [strict_wall] | 21 | +1.82 | [+0.08, +3.87] | 9 | 0 | 0 |
| tmnf vs line_tuned_on_test_track [harsh_wall] | 20 | +4.16 | [+2.02, +6.31] | 4 | 1 | 0 |
| tmnf vs line_tuned_on_test_track [latency] | 21 | -1.33 | [-2.23, -0.14] | 18 | 0 | 0 |
| tmnf vs line_tuned_on_test_track_keys [nominal] | 21 | -5.40 | [-7.22, -3.88] | 21 | 0 | 0 |
| tmnf vs line_tuned_on_test_track_keys [perturbed] | 21 | -5.63 | [-7.32, -4.11] | 21 | 0 | 0 |
| tmnf vs line_tuned_on_test_track_keys [strict_wall] | 18 | -13.51 | [-20.08, -7.39] | 17 | 0 | 3 |
| tmnf vs line_tuned_on_test_track_keys [harsh_wall] | 15 | -11.52 | [-19.35, -4.88] | 11 | 0 | 5 |
| tmnf vs line_tuned_on_test_track_keys [latency] | 21 | -5.75 | [-7.65, -4.13] | 21 | 0 | 0 |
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