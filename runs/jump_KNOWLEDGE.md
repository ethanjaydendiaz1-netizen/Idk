# Racing knowledge base

## Exploit knowledge (1)

- **Jump over 50 m gap** [fact, env=sim, conf=0.75, flags: observed, reproduced, valid_complete_run, performance_improving] Ramp (k=0.25) can clear the gap at >= 46.5 m/s (run-up reaches ~59 m/s); minimum possible airtime 1.12s. Saves ~161 m of ground route (audit units).
  - + exp-a01b509f: seed 101: finish 100%, median 10.86s vs baseline 19.38s (A_faster)
  - + exp-be3d03be: seed 202: finish 100%, median 10.83s vs baseline 19.38s (A_faster)
  - + exp-a02245f5: seed 303: finish 100%, median 10.87s vs baseline 19.38s (A_faster)
