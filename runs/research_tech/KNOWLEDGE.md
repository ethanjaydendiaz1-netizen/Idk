# Racing knowledge base

## Driving knowledge (4)

- **Re-optimise line s=570-600** [hypothesis, env=sim, conf=0.50, flags: -] Re-optimising the line/speed parameters near s=570-600 reduces lap time.
  - + exp-6c3aac1108: p=0.0001, median gain 0.893s
- **Re-optimise line s=30-60** [hypothesis, env=sim, conf=0.50, flags: -] Re-optimising the line/speed parameters near s=30-60 reduces lap time.
  - + exp-0ae388aa43: p=0.0001, median gain 0.388s
- **Re-optimise line s=600-630** [hypothesis, env=sim, conf=0.50, flags: -] Re-optimising the line/speed parameters near s=600-630 reduces lap time.
  - + exp-48dc2eb1b8: p=0.0001, median gain 0.714s
- **Re-optimise line s=90-120** [hypothesis, env=sim, conf=0.50, flags: -] Re-optimising the line/speed parameters near s=90-120 reduces lap time.
  - + exp-dedb3bd3ff: p=0.0001, median gain 0.324s

## Policy knowledge (1)

- **Transfer champion_v2->bootstrap on s=[352,643)** [hypothesis, env=sim, conf=0.50, flags: -] Using champion_v2's controller on this section improves bootstrap.
  - + exp-8555158453: helps: +0.780s (p=0.000)
