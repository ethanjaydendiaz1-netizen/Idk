# Phase 2–3 — Intelligence architecture

## Overview

```
src/sim/        deterministic simulator (the "game")
  config.js     every physics / rule constant
  rng.js        seeded PRNG (mulberry32)
  maze.js       random maze (randomised Prim + extra openings), wall rectangles, cell graph
  geometry.js   swept circle vs. rectangle, reflection, ray casting
  world.js      tanks, projectiles, power-ups, step(), events
src/bots/       baseline opponents + the advanced agent
  baselines.js  stationary, random, aggressive, defensive, Laika-style "legacy"
  agent/        the advanced agent (modules below)
bench/          match runner, scenarios, metrics, reports
test/           unit and regression tests
```

The bot sees the full world state and returns `{drive, turn, fire}` each tick.

## Agent modules

```
              ┌───────────────┐
 observation →│ WorldModel    │ predicted bullet tracks, opponent model, flow fields
              └──────┬────────┘
       ┌─────────────┼──────────────┐
       ▼             ▼              ▼
 ThreatPredictor  ShotPlanner    Tactics (utility)
 (exact rollout   (angle sweep,  chooses goal: attack / hold /
  of projectiles)  bounce sim,    retreat / power-up / escape
       │           self-risk)        │
       └──────┬──────┴───────────────┘
              ▼
        MotionPlanner (receding-horizon search over action sequences)
              ▼
        Arbiter → {drive, turn, fire}
```

### A. Threat prediction — exact rollout, not ray approximation
The simulator is deterministic, and so is bullet motion: a bullet's future is
fully determined by position, velocity and walls. So the predictor re-uses the
simulator's own swept-collision code to roll each projectile forward over the
horizon (≈1.2 s) and stores its position per tick. This gives multi-bounce
ricochets, corners and time-to-impact for free, with no modelling error.
Uncertainty only exists for homing missiles (target can switch) and for bullets
that may be fired in future; those are handled by inflating the danger radius
and by the opponent threat field below.

### B. Dodging — receding-horizon search (sampled MPC)
Each tick the planner evaluates candidate action sequences — a first action
held for *k* ticks followed by a second action — over the horizon, using the
exact tank kinematics and wall collision. For each candidate, at every future
tick it measures the clearance to every predicted projectile at *that same
tick*. This is the time-aware version of velocity obstacles: a corridor a
bullet will pass through in 0.8 s is safe now.

Cost of a candidate:
- collision with a predicted projectile → huge cost scaled by how early it
  happens (later collisions are more uncertain and can still be fixed),
- clearance margin below a comfort distance (soft),
- escape room at the end state (free space around it, not cornered),
- progress toward the tactical goal (flow-field distance),
- turning toward the desired aim heading,
- switching from the previous plan (hysteresis against oscillation),
- movement while already safe and on goal (avoid unnecessary motion).

Why this and not the alternatives:
- *Potential fields*: cheap but get stuck in local minima in mazes and know
  nothing about time. Used only as a soft term (wall/escape room).
- *Velocity obstacles*: assume straight lines; bullets bounce. Our rollout is
  the bounce-aware generalisation.
- *Full beam search / MCTS*: higher cost, little gain with a 9-action space
  and short horizon; a two-segment sampled search covers the manoeuvres that
  matter (sidestep, turn-then-drive, reverse) at ~100 candidates.
- *Monte Carlo trajectory evaluation*: used for the opponent's future shots
  only (sampled, cheap), not for our own motion.

### C. Offensive — shot planner
For a sweep of candidate headings (current heading ± reachable turn), roll a
virtual bullet forward through its whole lifetime with bounces and test:
- **hit**: does it come within hit radius of the opponent's predicted
  position? The opponent is modelled as a set of reachable positions (constant
  velocity plus "could turn/brake" spread); a shot scores by the fraction of
  that set it covers, so shots that are trivially dodged score low;
- **self-risk**: does it come back through our own planned trajectory, or our
  current position, in its lifetime? Any risk vetoes the shot unless the hit
  is near-certain and early.
- **time to hit**: earlier is better (less time to dodge).
Ammo management: keep a reserve; low-quality shots are only fired when ammo is
full. The motion planner gets the best heading as a soft aim target, so the
tank lines up shots while dodging.

### D. Tactics — utility selection with hysteresis
Each 0.25 s the tactical layer scores goals: attack (move to a cell with good
shot potential at a moderate distance), hold/ambush (stay if we have a
firing lane and are safe), retreat (opponent has ammo and line of fire, we
are empty), collect power-up (value × safety / distance, versus the
opponent's distance to it), and escape (danger high). The winner must beat the
current goal by a margin to switch. The goal is turned into a BFS flow
field over the cell graph that the motion planner follows.

### E. Emergency mode
If no candidate avoids a collision, the planner extends the search (more
candidate timings, three segments) and, failing that, picks the plan that
maximises the time until impact (best chance of the projectile expiring or
the next replan finding an out).

Added later, after measuring where storm deaths come from:

- **Long look-ahead with weaving.** From the end of the best few plans, a
  small beam search (control blocks of 10 ticks, merged by position, heading
  and speed) checks that some way through still exists for the shells
  predicted up to 2.5 s ahead (4 s for "Untouchable"). It can wait, turn and
  weave, unlike the earlier check, which only tried driving straight and so
  rejected real gaps between shells. A fast path tries holding each single
  control first. Plans whose every continuation dies are penalised by how
  soon.
- **Commitment.** The chosen plan plus the continuation that survives after
  it are kept as one control sequence and offered again, shifted by a tick,
  as a candidate on the next tick, so an escape found once is not lost.
- **Deep search.** When every plan collides, a beam search over control
  sequences that change every 5 ticks runs on the exact hitbox.
- **Upper bound.** A brute-force search with perfect knowledge of the storm
  (bench-side, not in the agent) shows that about 4%, 17% and 25% of the 6-,
  10- and 16-shell storms cannot be survived by any driving, because every
  shell is aimed at the tank from the start.

### F. Arbiter
One command per tick: drive and turn come from the first action of the best
plan; fire comes from the shot planner, and only if the current heading is
the planned heading and the shot passes the self-risk check against the
committed plan. This rules out contradictory commands.

## Baseline opponents for benchmarking
- **stationary**: never moves, never fires (dodging-free target).
- **random**: random actions held for random durations, fires randomly.
- **aggressive**: paths to the enemy, fires whenever roughly aimed.
- **defensive**: keeps distance, fires only on a clear direct line.
- **legacy** (Laika-style): reimplementation of the published official AI
  design (Section 4 of RESEARCH.md) at its hardest setting: 23-ray 230° arc
  with 2 bounces, timeless safe-spot dodge search, A* pursuit. This is the
  "existing bot" that the agent is compared against.

## Round 3 notes

- **Never parked:** after 0.75 s without moving and without a lined-up shot, a bot picks a nearby spot that is just as good for its current tactic (scored by goal, foresight heat, pockets, weapon danger, exposure, zone) and moves there.
- **Power-up pickup:** a box goal is scored on true distance, and a plan that drives *through* a box is credited with the pickup at that tick (plans that overshot used to look worse than stopping beside it).
- **King of the hill:** the hill outranks every other tactic, storm-hold never pulls a tank off the hill, spacing from other tanks is off inside it, and a holder sallies out (leashed to the hill) at a tank approaching it.
- **Shrinking zone:** the safe radius is predicted 3 s ahead with a cell-sized margin; outside it the cost follows the maze distance to the centre (a straight-line penalty trapped tanks against walls), and storm-hold and reposition spots are restricted to the safe circle.
- **Walls:** scraping a wall costs 40 per tick, so it is used only when nothing else works (time touching walls fell from ~9% to ~4%; storm survival unchanged).
- **Speed:** projectile rollouts are shared between ticks (shifted, exact), opponent hypotheses are recomputed every other tick, and calm planning uses the coarse timing set whenever no shell can reach the tank. Reduced planning applies from 6 tanks instead of 4.

## Round 4 notes

- Difficulty ladder (web/engine.js `DIFFICULTY`): every level uses the planning agent. Lower levels add reaction delay (`reactTicks` 26/15/6/0), aim error (`aimNoise`: the agent aims and judges shots off by a random angle) and a stricter trigger (`fireMul`). Untouchable is now a difficulty. Validated against human-proxy agents (a proxy, not real people): Rookie loses 2–20 to a skilled proxy, Normal is even, Hard wins 16–8, Insane 19–3; against a stronger proxy Insane wins 9–7 and Untouchable rounds last longest (51 s).
- Device profiles (`DEVICES`): low (2 cores: lighter planning from 3 tanks, no helper threads, DPR 1, no particles), mid, high. Auto picks from `navigator.hardwareConcurrency`.
- Personality traits: Sniper re-aims every frame and leads the target (`anticipate`); Vulture fires only in strike windows (target low on shells, turned away, frozen or busy); Ambusher picks a hidden cell that sees the target's route (`ambushSpot`); Defence plans deeper and counter-punches; Hunter remembers last sightings for 14 s; Balanced adapts to the opponent's chasing; Flexer dives into crossfire (`wHeat` −75) and switches to pure survival above 8 nearby shells.
- Duels: every style re-aims every tick when only two tanks are alive.
- Movement: the aim search now sticks with its current shot unless a new one is clearly better, and the aim cost has a small deadband. Turn-direction dithering fell about 63%.
- Chaos: with any chaos modifier, AIs use `CHAOS_FIRE` (very low trigger, no own-shell cap). Frenzy and Swarm use the lowest cooldown (0.008 s).
- Online (web/online.js): uses the page's `room` capability, presence only. Lobby presence holds name and queue state; the first queued peer (by peer label) hosts, opens a named room and runs the match; clients send inputs through presence and the host streams compact snapshots (about 1 KB) through presence at about 30 per second.
- Recording: record mode can save every round and its top three highlights as separate videos, with a 3-2-1 countdown before each round, scoreboard and callouts drawn into the video, and an optional facecam. New highlight kinds: shell weaves, clutch wins, counterattacks.

## Round 6 notes

- **Watch mode runs at full skill.** Since Round 4, Watch mode used the selected difficulty (default Hard, with a 6-tick perception delay), which nearly doubled Flexer's deaths (3.54 vs 1.60 per minute over 12 seeds). Watch now always uses Insane, or Untouchable when that is chosen.
- **Laser charge.** `laserCharge` (0.3 s): the tank freezes and shows a pink sight line before the beam fires. The threat model adds the beam path as static lanes during the charge, so agents step out of it. Measured over 6 seeds of laser-only rain: 92% of laser shots killed with instant fire, 19% with the charge.
- **Default rules.** 14 shells, 0.03 s cooldown (was 10 / 0.04).
- **Strict highlights.**
  - Removed: bounce trick shots and final blows.
  - Multi-kill: streak of 3 or more.
  - Counterattack: within 0.8 s of a near miss, after 3 or more dodges.
  - Weave: shell count scales with the shells in play.
  - Dodge chain: at least max(12, 8% of total shell capacity) within 2.5 s.
- **Flexer.**
  - Dare dice: 25% every 4 s to chase the storm for 3 s.
  - Safety 1, comfort 6, wClear 0.3. In-match deaths fell from 1.43 to 1.01 per minute (10 seeds, Insane). Storm survival unchanged.
- **Untouchable.** Aggression caps (no attack bias, retreat bias 0.3, 150 px minimum standoff). It now has the lowest or tied-lowest death rate for every personality.
- **Personalities.**
  - Vulture and Defence move to perch spots: hidden from every enemy, with a peek cell onto the target and two or more exits.
  - Ambusher spots avoid cells that other enemies can see.
  - Defence counter-fires (threshold ×0.55) for 1.5 s after a shell passes near.
  - Trapper floods a pocketed target: up to 5 own shells nearby, plus pressure shots into the pocket.

## Round 7 notes

- **Recording.**
  - Facecam removed.
  - Auto-record: 3-2-1 countdown, record the round, stop. Then every highlight of that round, in order, is replayed and saved as its own short file (up to 8 per round).
- **Full screen and mobile.**
  - A ⛶ button (or F) fills the screen without recording. Touch devices get an overlaid d-pad and fire button.
  - On small screens the kill feed overlay is hidden, the scoreboard and callouts are compact, and the exit control is a small ✕.
  - "Dodged by a hair" lines never appear on the overlay.
- **Dodging.** Defaults now use planner beam 10 and 320 emergency samples. Flexer uses 450 samples and the top 12 escapes. Storm survival at 14 shells (50 runs): default 35 → 37, Flexer 35 → 37. Most remaining failures are doomed from the first tick.
- **Specialities.**
  - Flexer: perfect dodging.
  - Sniper: perfect retreat. After a shot, or when an enemy is close, it moves to a covered cell 2–9 cells from the target.
  - Defence: shell barrier. It aims down the corridor toward each enemy within 6 cells and fires a rotating wall of shells (one every 0.3 s, up to 6 of its own nearby). It also counter-fires.
  - Trapper: works closer (standoff 85) and floods pockets.
  - Vulture: perfect timing from cover.
  - Ambusher: hidden spots.

## Round 8 notes: why bots stood still

- **Reverted.** The movement reward, the reversal penalty and the barrel-line experiment are removed. Forcing movement doubled Flexer's death rate. Flexer is back to its Round 5 parameters, and the planner defaults are back to Round 5 values.
- **Root cause.** After `maxIdle` ticks without moving, the bot picks a nearby spot to move to (the "nudge"). Two things stopped it moving there:
  - The nudge was skipped entirely while the bot held a decent aim or was an ambusher.
  - While holding aim, the planner cut the goal pull to 30% and charged for turning the barrel away. The nudge spot is a goal, so it lost to the aim cost and the bot stayed frozen with an active nudge.
- **Fix.**
  - The nudge fires after 30 idle ticks: 45 while aiming, 90 for ambushers.
  - While it is active, the goal pull is not reduced, aim weight is ×0.2 and exposure cost is ×0.5.
- **Results** (8 tanks, 2 × 2 min, counting ticks with no movement and no turning):

  | Mode | Frozen ticks: before → after | Stalls over 1 s: before → after |
  |---|---|---|
  | Plain | 31% → 27% | 30 → 23 |
  | Frenzy | 25% → 20% | 23 → 9 |

## Round 9 notes: old personalities, daring Flexer

- **Agent reset.** `index.js` and `tactics.js` are back to the Round 5 versions, so every personality plays as it did in Round 5.
- **Kept on top of Round 5:**
  - The stand-still fix from Round 8.
  - Laser charge timing for the 0.3 s charged laser.
  - Flexer `flexOnlyImpossible`: it always seeks the action (wHeat −75, no damping in big storms) and only switches to fleeing heat when the planner's last plan had no collision-free path.
- **Results:**
  - Flexer storm survival at K=16: 35/50 (unchanged).
  - Flexer at Insane: 0.95 deaths/min (8 seeds).
  - Stalls over 1 s with all 8 personalities: 10 in 2 × 2 min, down from 30.

## Round 10 notes

- **Flexer.** Unchanged. A "dive harder into fire" variant (wHeat −120, heat cap 5, bigger search) died more in 16-seed tests:

  | Mode | Current | Variant |
  |---|---|---|
  | Plain | 1.25 deaths/min | 1.44 deaths/min |
  | Frenzy | 0.77 deaths/min | 1.28 deaths/min |

  It also did not spend more time in thick fire. The heat cap is now a planner parameter (default 2.5).
- **Unrestricted bots.**
  - Storm-hold stays on (the default); turning it off was reverted.
  - Every bot keeps at least 85 px from its target (`minStandoff`, `tooCloseCost` 1.5) unless its personality sets its own distance.
- **Rookie** idle limit is 45 ticks (was 90), so the stand-still fix applies there too.
- **Chaos roulette.**
  - Runs every round, including round 1.
  - Never picks Power-up rain.
  - Always includes Bullet frenzy or Swarm. That mode is applied last, so its shell count is not overridden.
- **Mazes.**
  - New types: braid (no dead ends), spiral (rings), quarters (four mazes joined by doors), corridors (long lanes), islands (scattered walls).
  - New procedural generator: random algorithm (recursive backtracker, binary tree, recursive division, sparse, Prim's), random loop density, optional dead-end removal, rooms, ring and mirror.
  - "Truly random maze every round" uses the procedural generator. "Random map type every round" keeps the old behaviour.
  - Every type was connected on 200 seeds.

## Round 11 notes: original personalities plus later knowledge

- **Personalities.** Every block is back to the version where Flexer was first added (commit d5765c5).
- **Kept from later rounds (knowledge only):**
  - Sniper lead aiming (aimEvery 1, keepAim, anticipate 30, aimMaxT 4.5).
  - Vulture strike timing.
  - Ambusher smart spots.
  - Hunter search memory.
  - Balanced adaptivity.
  - Deeper dodge search for Flexer (horizon, k1/k2, maxTracks 120, emergencySamples 300, long and deep beams) and for Defence (long and deep beams).
- **Not kept:** Flexer's storm limits (flexMax, flexRetreat, dare) and its stronger heat pull. The original wHeat −26, comfort 5 and safety 0.9 are back.
- **Shared defaults.** Planner and defaults stay at their latest values, storm-hold on.
- **Flexer (Insane, 12 seeds):** 1.05 deaths/min plain, 0.47 in Frenzy. Storm survival at K=16: 36/50.

### Round 12: personality tournament

Every recorded version of each personality (taken from the git history of `STYLES`) played 8-tank Insane free-for-alls against the others, seats rotated each match. Round 1 ran 5 one-minute matches; the top versions then played a 12-match final; the winners then played the current version again on 14 new seeds. Each version is scored on its own field (attack/trapper/hunter/vulture/ambusher: kills per minute; defense: deaths per minute; sniper: accuracy; collector: pickups per minute; balanced: kill/death ratio) and on deaths.

Noise warning: the current Flexer and version f0348e3 have identical configs but scored 16/8 and 9/12 kills/deaths in the same final. Only differences that held across all rounds were applied.

- Changed: sniper back to its original config (no per-frame re-aim / anticipation); best accuracy in all three rounds (0.038, 0.026, 0.013 vs 0.006, 0.013, 0.012), slightly more deaths (24 vs 21).
- Changed: hunter without search memory; more kills in all three rounds (combined 31 vs 18 kills, similar deaths).
- Changed: vulture without strike timing; more kills (20 vs 15) and better kill/death (0.71 vs 0.60).
- Kept: attack (final 24/15 vs best old 14/15), ambusher, trapper, collector (identical config to the best old one), balanced (clear winner).
- Kept: defense. Version 55ad249 won the final (9/6 vs 6/9) but died almost twice as often on fresh seeds (12 vs 7), so it was not adopted.
- Flexer: current version won overall (46 kills / 38 deaths across plain, frenzy, rain, swarm vs 33/41, 33/39, 29/49). Scripted storms (16 and 24 shells, hallway of 14) did not separate any versions (15/20, 13–14/20, 20/20 for all); the two-attacker hallway test gave 6–10/20 survivals, current version 10/20 (tied best).
- Bug found by the tournament: the smart-ambush spot search crashed (missing parameter reference); fixed.

### Round 13: Flexer shrapnel deaths and thick fire

Test: 8-tank Insane matches with power-up rain where every box is a frag or a mine, Flexer in two seats, 24 matches (same seeds before and after).

- Bug (all bots): a mine dropped just inside the planner's hazard radius was dropped from the hazard list, so a bot could reverse onto its own mine once it armed. Now a mine the bot is already close to can only be moved away from. Before: 3 self-kills by own mine shrapnel in 24 matches; after: 0 in 36.
- Bug (all bots): before setting off its own frag, a bot now simulates the shrapnel (including wall bounces) instead of only checking line of sight to itself.
- Flexer (`blastPredict`): shrapnel is predicted as real threats for an enemy frag (its owner may set it off as soon as it is armed, not only when it runs out) and for a mine someone is standing on. Enemy frag shrapnel deaths: 2 in 24 matches before, 2 in 36 matches after (both at about 65 px, the edge of the blast).
- Overall in that test: 34 deaths in 24 matches before; 26 after the shrapnel prediction; 34 in 36 matches (0.94 per match vs 1.42) after the mine fix.
- Thick fire: the planner cut the pull toward fire to 35% when more than 12 shells were near. Removing that cut for Flexer made it worse (frenzy 0.44 → 0.71 and 0.63 → 1.18 deaths/min on two seed sets, fewer kills). Kept instead: the cut is skipped only while the planner's best path is clean (`thickDive: 'clean'`). Frenzy, 4 seed sets: 0.86 vs 0.71 deaths/min (within noise), 61 vs 54 kills, 44.9% vs 43.1% of time with 4+ shells within 90 px. Plain, 2 seed sets: 1.12 vs 1.38 deaths/min.
- Scripted storms unchanged (15/20, 14/20, 20/20); two-attacker hallway 12/20 (was 10/20).

### Round 14: reckless attack, stand-still in Untouchable

- Attack personality rewritten to be reckless: almost no exposure or fire-clearance cost, low comfort, lower fire thresholds, no pull away from shell heat. It only backs out of fire when the planner's best path still collides (`flexOnlyImpossible`). Minimum standoff 90 px is kept (out of ramming range).
- Shrapnel prediction (`blastPredict`) is now on for every bot, not only Flexer.
- Stand-still bug (worst in Untouchable): the planner scores a plan at the end of its horizon, so "wait, then move" cost the same as "move now" and the bot kept putting its reposition off (first control was "stand still" in every stalled case checked). While a reposition is due, each tick of waiting first now costs a little, and the reposition goal weight is at least 6 (Untouchable had 1, weaker than its exposure and crowding costs). Untouchable, 8 tanks, 2 matches: still (no move, no turn) 23% → 17%, stalls over 1 s 14 → 8; Insane is 16%. Remaining stalls are mostly ambush waits and shot timing.

### Round 15: Flexer dives through thick fire again

Flexer's movement config is back to the Round 5 diving version (commit 41e1538): heat pull -75 (was -26), comfort 3, safety 0.5, and it only backs out of fire when the planner's best path still collides (`flexOnlyImpossible`). Later additions stay (shrapnel prediction, own-mine fix, reposition fix, deep dodge search). 6 tanks, Insane, 14 matches × 2 seed sets: Bullet frenzy time with 4+ enemy shells within 90 px 52–57% (was 42–53%, avg 45%), deaths 1.12–1.39/min (was 0.34–1.28, avg 0.86), kills 25 (was 34 on the same seeds); plain deaths 0.77–1.79/min (was 1.09–1.15), kills 37 (was 24).

### Round 16: stand-stills in chaos

Checked and ruled out: chaos fire settings (on vs off: 19–21% still either way), the browser helper threads (4 runs each in a real browser with chaos roulette: 21.7% vs 20.7% still), and a regression since the old build (commit 0565420, from an old site zip: 46% still and 5.2 stalls over 1 s per tank-minute, vs 23% and 0.6 now, same 8-tank test).

Cause: in chaos there are always 8+ shells near, so gap timing is on almost all the time. Two problems made it freeze bots for 0.3–1 s:
- The gap grid is coarse (9-tick slices, a cell is unsafe for the whole slice if any shell crosses it), so in thick fire it often says "wait". Now it only makes the bot wait when the fine planner has no clean path either.
- When the gap plan said "go now", the fine planner still picked "stand 30–36 ticks, then move" (standing while shells pass has no comfort cost, and the plan is only scored at three checkpoints). Now, while the gap plan says go, each tick of standing first costs a little (same mechanism as the reposition fix).

8 tanks, 3 matches each, same seeds: very fast shells 19% → 17% still, stalls over 1 s 8 → 2, deaths 5.7 → 5.0/min; bullet frenzy 20% → 16%, stalls 13 → 5 (4 of them ambusher waits), deaths 4.7 → 5.3/min. Roulette, pauses of 0.3 s+: 212 → 156. The rest are mostly bots holding still inside heavy fire to let shells pass.

### Round 17: Flexer goes from storm to storm

No earlier version had an explicit storm goal: Flexer's storm-seeking was only the negative heat weight at the plan checkpoints (about 90 px of travel), capped at heat 2.5, so it never preferred the thickest storm or moved on to the next one, and in plain matches it spent less time in thick fire than Balanced or Trapper. Also, the idle reposition scored heat with `Math.abs(wHeat)`, so Flexer's repositions walked away from storms.

- `findStorm`: counts enemy shells near each 40 px cell about 8 ticks ahead, picks the thickest within 600 px (minus distance / 120), re-picked every 15 ticks; used as the goal while Flexer is not already in a storm (fewer than 6 shells within its storm radius) and the planner has a clean path.
- Heat cap 6 for Flexer (thicker fire keeps pulling harder); repositions now favour heat for negative heat weights.
- 8 tanks, 4 seed sets × 4 matches, old vs new Flexer: plain 4+ shells within 90 px 33% → 40%, 8+ 2.0% → 3.5%, deaths 1.35 → 1.04/min; frenzy 4+ 61% → 56%, 8+ 27% → 21%, deaths 1.72 → 1.61/min (within noise; fire is everywhere in frenzy).

### Round 18: why Flexer died in storms

Death audit (what the planner believed the tick before each death, 8 tanks, Flexer in 2 seats): in 36 of 39 deaths the planner already knew there was no clean path, in 28 of them 10+ ticks earlier, so shells were read correctly and the problem was getting trapped. In plain matches 9 of 11 killers were within 75 px (four within 50 px): storm-seeking pulled Flexer into close fights, where a shell arrives in about 0.1 s. In frenzy 6 of 18 deaths were its own shells (chaos fire lifts the own-shell limit).

- Flexer keeps its distance from other tanks: crowd cost 160 within 140 px (was 30 within 70 px), minimum standoff 120 px, too-close cost 4.
- The planner counts how many different first moves still have a clean path (`opts`); with 2 or fewer left Flexer backs out of the heat and drops the storm goal, instead of waiting for no path at all.
- Own-shell limit (`ownCap: 3`) that chaos fire does not lift; wider last-ditch search for Flexer (500 emergency samples, deep beam 150, long beam 20, 200 tracks, same as Untouchable).
- Frenzy, 4 seed sets: 4+ shells within 90 px 56% → 64.5%, 8+ 21% → 27%, deaths 1.61 → 0.90/min. Plain: 4+ 40% → 25.5% (fewer close fights), deaths 1.04 → 1.60/min (one seed set 3.42). Death audit: 21 → 16 (plain), 18 → 18 (frenzy). Scripted storms 16 shells 15 → 16/20, 24 shells 14 → 15/20 (first change to move these), hallway 20/20, two attackers in a hallway 8/20 (was 10–12).

### Round 19: Flexer back in the storms, mine-laying fix

- Undone from Round 18 (they pulled Flexer away from storms): the large crowd/standoff distance and the early back-out on few escape routes. Kept: own-shell limit in chaos and the wider last-ditch search. Flexer now keeps heading for thicker storms until 12 shells are around (was 6).
- Mine-laying bug (all bots): a mine is dropped 2 px outside the trigger range; when the bot was reversing or the mine was pushed off a wall it ended up next to the tank, the hazard rule stopped the tank getting closer, it stalled while the mine armed under it and set it off when it left. Mines are now only laid while driving forward at 60%+ speed with the drop spot clear of walls. Frag/mine-only rain test, 24 matches: 0 shrapnel deaths.
- 2 seed sets × 4 matches: frenzy 4+ shells within 90 px 65%, 8+ 26.5%, deaths 0.97/min; plain 4+ 37.5%, 8+ 4%, deaths 1.72/min.

### Round 20: Flexer in 24+ shell storms

Exhaustive check: storm shell paths recorded with the tank removed, then a beam search over tank controls (5-tick steps, 4000 states, the whole 4 s). That tells which storms can be survived at all. At 24 aimed shells, 30 of 40 storms are survivable (32: 8/20, 40: 5/20). Flexer survived 24–25 of the 40.

Tracing a survivable storm Flexer lost: for about 45 ticks before it was trapped, its long-range check found no way to stay alive past the 1 s plan (high escape cost), and the deep search could not find one either. The long check used 20 candidates every 10 ticks; the deep search kept its lowest-cost candidates, which bunch into one pocket.

- Flexer: long-range search 60 candidates every 6 ticks, deep search 1000 candidates every 4 ticks, beam kept spread out (best per 12 px patch first, `diverseBeam`), with a 60 ms per-decision budget (past it the beam narrows to 40 so it still finishes; `planMs`).
- 40 storms each, old → new: 16 shells 32 → 33, 24 shells 25 → 28 (30 possible; 30 without a time limit, slowest decision 841 ms), 32 shells 13 → 15. Slowest decision 137 → 133 ms; mean 8 → 12 ms at 24 shells. Hallway storm 20/20.

### Round 21: Flexer keeps its distance but still dives

Point-blank deaths came from fire around other tanks: shells are thickest next to the tank firing them, so the heat pull led Flexer to barrels. Now:
- Storm targets within 100 px of another tank are skipped, and heat within 100 px of another tank no longer attracts Flexer (fire, not barrels).
- Moderate keep-away while moving: crowd cost 180 within 110 px, minimum standoff 100 px.
- 2 seed sets × 4 matches vs the previous build: plain 4+ shells within 90 px 37.5% → 32%, deaths 1.72 → ~0.9/min; frenzy 65%/26.5% → 62.5%/25% (4+/8+), deaths 0.97 → ~1.1/min. Death audit: plain killers within 75 px 2 of 8. A 130 px gap halved storm time in plain, so 100 px was kept. Storm test, 24 shells: 29/40 (30 possible).

## Round 22: strict highlights for every personality, stronger storm pull

- Kill events now carry the shell's spawn point (`sx, sy`), age and, for shrapnel, its source (`frag` or `mine`).
- Highlights are strict. Each tank gets at most 2 per round. A trick shot needs 7+ bounces (trickster 4+). A counterattack needs a direct kill within 0.4 s of a near miss after 9+ near misses. The weave and dodge-chain thresholds were raised.
- Each personality has its own rare highlight. Sniper: a direct shot travelling at least 400 px. Vulture: kills a tank less than 1.5 s after that tank got a kill. Hunter: kills the round leader (2+ kills). Trapper: a booby trap kill, or a direct kill in a dead end. Ambusher: a direct kill after 2.5 s still. Defense: kills a charger within 120 px under fire. Attack: two kills in 2.5 s. Collector: two different power-up kills in one round. Trickster: 4+ bounces. Ghost: a 2+ bounce kill with no line of sight. Flexer: weave and dodge chain.
- Hunter targets the match score leader (scores are passed to the bots and the workers).
- Flexer storm pull: wGoal ×2.5 toward the storm, stormSeekBusy 18, range 800, stormMin 3, wHeat −90, heatCap 7. Plain matches: time in 4+ shells 29→36% and 16→26% on two seed sets. Frenzy: 71→73% (noise).

## Round 23: personalities restored from commit 2a7891c (the user's "improved Flexer" build)

- STYLES and the personality descriptions are byte-for-byte those of 2a7891c. The old Flexer runs with its own old search settings again (no time budget, no diverse beam, no storm seeking). Attack, defense and ambusher no longer carry the later retuning. Balanced loses the adaptive switch. Hunter targets by kills again.
- DEFAULT_PARAMS are 2a7891c's with two exceptions. blastPredict is on: shrapnel knowledge. maxIdle is 30: the stand-still fix.
- Knowledge kept from later rounds: charged-laser timing, aim stability, frag/mine shrapnel prediction, safe frag detonation, mine-laying only while driving clear of walls, the mine-hazard fix. Movement fixes kept: the idle nudge, delay cost and gap-timing override against stand-stills. The Flexer reposition no longer seeks heat, as in 2a7891c.
- Kept, because they do not change behaviour: strict highlights, kill metadata.

## Round 24: back to the 41e1538 build (the user's favourite Flexer), with a skill-only ladder

- Source restored from commit 41e1538: Round 5 personalities. Flexer dives into storms and backs off only when no way through exists.
- Difficulty is skill only. Reaction delay, aim noise, fire strictness and planning depth change by level. Personalities are never overridden. Untouchable is Insane plus re-aiming every other tick, longer target prediction and no quality lightening.
- Head-to-head checks (4 vs 4, 8 matches each): every level beats the one below. Insane vs Untouchable: 14/26 vs 28/19 kills/deaths.
- Ramming buffer in the planner. Other tanks are kept 60 px away, using their predicted position, every tick. Close passes fell from 2.0% to 0.1% of the time.
- Fire threshold ×0.85 outside chaos modes. Against the original code: 29/23 vs 24/31 kills/deaths, 49 vs 60 shots per kill.

## Round 25: stand-still reasons, shrapnel awareness, more chaos

- Stand-still knowledge. When a bot stops, it tags the reason: dodging a shell passing nearby, waiting for a gap, storm hold, lined-up shot or ambush. Useful stops may last 1.5–6× longer. A stop with no reason gets a reposition after 0.25 s. Audit: pointless still time 0–6% for most personalities (Ambusher's wait is its personality).
- Frag and mine bursts are predicted as threats. Mines are dropped only while driving forward, never pushed into walls. Detonation is checked with a simulated burst. A bot inside a mine's zone never moves closer.
- Chaos roulette: 2–3 modifiers every round, starting in round 1. Every 20–30 s one modifier swaps live (CHAOS SHIFT callout). New modifiers: Blitz, Bouncy shells, Railgun, Glacier. Bots read the live config every tick.
- Chaos own-shell cap: at most 4 own shells nearby (2 when tanks are slow). Frenzy own-shell deaths: 11 of 27 → 6 of 24 and 3 of 18 (two seeds), kills held. Glacier: 6 of 12 → 3 of 11 and 2 of 12.
- Ram cost uses squared distance first (planner hot path). 8 Insane bots in frenzy: about 6.7 ms per tick in Node.

## Round 26: doom boost (better last-second escapes)

- Death diagnosis (8 Insane bots, plain, frenzy, roulette): every shell death was a known trap. The planner saw the killing shell and knew it was stuck. Half of the traps start the moment the shell is fired; the other half start when a new shell closes the planned escape.
- Doom boost: while every plan collides, the planner runs one extra escape search with a 6× wider beam, finer steps and 6× more random samples (Hard 3×, Rookie and Normal off). Normal path choice is untouched, so personalities and Flexer's storm diving do not change.
- A/B (half the seats on, sides swapped, 32 matches): deaths 126 vs 128, kills 128 vs 88, own-shell deaths 13 vs 25. Average tick time unchanged; slowest 0.1% of ticks about 3–8 ms slower.
- Rejected: "ghost shots" (soft cost on enemy barrel lines). Deaths unchanged, kills fell sharply (Flexer 51 → 20).

## Round 27: no more pressure shots into walls, lower cooldown

- Shot audit (every bot shell traced 3 s with bounces): in plain matches 7% of shells never pass within 45 px of an enemy. In frenzy it was 51%, almost all "pressure shots". 8% of all frenzy shells were fired at a tank behind a wall and never got near anyone.
- Cause: pressure counted every tick a shell spent within 110 px of the target, ignoring walls. Now pressure counts only when no wall lies between shell and target, and chaos modes use a 70 px pressure radius.
- Frenzy waste 51% → 28–31%; wall shots 8% → 3–4%. A/B against the old rule (24 frenzy matches): kills 80 vs 70, deaths 92 vs 96.
- Cooldown between shots 0.03 s → 0.01 s (every tick); frenzy and swarm 0.05 → 0.03 s; Blitz 30 shells. Plain: kills/min 4.17 → 4.36, own-shell deaths unchanged.

## Round 28: personality highlights, Vulture strikes back, Sniper aim

- Shot calibration: bots predicted 95–99% hit chance on their aimed shots, but only 2–4% killed. Targets see the shell and dodge. Dodging of visible shells is close to perfect; deaths come from traps (see Round 26).
- Escape check: simulates the target's 81 control sequences against the new shell and the shells already flying. Shots with no escape hit 21% vs 1%. Used by Sniper only: its aim search favours angles that leave the fewest escapes and it fires at once on a trap. A/B vs old Sniper: 21/30 vs 16/28 kills/deaths. For everyone it did not help (32 matches: 113/138 vs 125/129), so it is off for other styles. A stricter Sniper that only fired near-traps was very accurate (5–13 shots per kill) but got fewer kills and died more; rejected.
- Sniper keeps its own fire discipline in chaos modes (no spray, no pressure shots): frenzy shots per kill 266 → about 50.
- Vulture strikes back: when an enemy shell is about to pass close by, it remembers who fired, targets that tank for 3.5 s and fires more readily at it.
- Personality highlights: sniper long shot / bank shot, vulture strikes back, trapper trap sprung / cornered, ambusher ambush (killing shell fired while still), ghost from the shadows, hunter hunted the leader, collector power play, trickster trick shot, defense holds the line, attack point blank, balanced one shot one kill, flexer kill in the storm. Every personality now gets highlights in test matches.
- A/A test (identical sides) shows kill totals can differ by up to 15 in one 8-match run, so single A/B runs are noisy; conclusions above use 16–32 matches.

## Round 29: Flexer point-blank zone

- Flexer deaths: about half of the killing shells were fired from 110 px or closer, and Flexer spent about 20% of its time within 110 px of an enemy in line of sight.
- New planner cost (Flexer only, wPB 400, 120 px): near an armed enemy (its predicted position), scaled by line of sight (1 or 0.4) and by where the enemy's barrel points ((1 + cos)/2 squared). In front of a barrel is avoided; behind or beside it is still the kill spot.
- Plain, 32 matches with Flexer in seat 0: deaths/min 0.97 → 0.50, kills/min about 1.6 → 1.23, kills per death 1.7 → 2.6; time at point-blank range in sight 20% → 5%. Without the facing factor kills halved (0.74/min), so it was rejected. Frenzy (8 matches): 0.86 → 0.59 deaths/min, 1.35 → 1.55 kills/min.
- Storm diving unchanged: time among 4+ shells 20% vs 21% plain, 38% vs 36% frenzy.

## Round 30: Flexer through the crossfire

- Point-blank zone made smaller: 120 → 100 px.
- Enemies locked in a duel (barrel lined up on another tank they can see) count only 20% in the zone: their shots are meant for someone else.
- Duel lanes (the middle 70% of the line between two dueling enemies) are added to Flexer's heat map (duelHeat 1.5), so it is drawn into crossfire like it is drawn into thick fire.
- New highlight "through the crossfire": shells from two enemies on opposite sides within 70 px for about 0.3 s.
- Crossfire crossings per minute (Flexer, 16 plain matches per setting): Round 29 zone 3.4, smaller zone without lanes 4.1, with lanes 5.0. Deaths/min within noise.

## Round 31: thinking budget for slow machines, Flexer slips between tanks

- Thinking budget (Low 6 ms, Mid 11 ms, wall clock on the player's machine; not used with the helper-thread pool): bots think in rotating order each tick; once the budget is spent the rest follow the plan they made a moment ago (no firing), never more than 2 ticks in a row, and the next tick starts with the first bot that coasted. The auto-quality system then sees cheaper frames and gives the saved time back as better thinking.
- Quality levels now also cover the newer features: doom boost ≤3× at level 1 and off from level 2; Sniper escape checks ≤2 at level 1, off from level 2.
- Browser test (built site, headless Chromium, 8-tank frenzy watch, Low profile, pinned to one CPU core): game speed 0.67× → 0.95× real time (no more slow motion); drawing 55 → 45 fps on that one core. On two cores both builds keep 60 fps and full speed on the test machine. Remaining spikes are only the first tick of a round.
- Flexer ram buffer 60 → 40 px at half weight: time among 4+ shells 19% → 25%, crossfire crossings 4.5 → 5.7 per minute, deaths/min within noise.
- Tried and rejected: a narrow barrel cone for Flexer's point-blank zone (fewer crossings, more deaths); the point-blank zone for other personalities (A/B 32 matches per group: kills 61 vs 85 and 66 vs 83, deaths equal).

## Round 32: full dodge search for every personality, stronger Untouchable

- Found: from 6 tanks up (Mid device) every bot got the LIGHT search (shorter look-ahead, beam 4, 120 escape samples, 64 tracked shells). Flexer's style overrides those keys, so only Flexer dodged with the full search.
- A/B, 32 matches, 8 non-Flexer personalities, full search vs LIGHT: kills 110 vs 95, deaths 106 vs 113, own-shell deaths 5 vs 9; 7 of 8 personalities equal or better. Cost: +5% per tick.
- Mid device no longer lightens by match size (lightAt 99); Low still does, protected by the thinking budget. Rookie and Normal keep LIGHT (difficulty ladder).
- Untouchable adds Flexer-grade dodge search and more: beam 10, 160 tracked shells, long beam 24, deep beam 160, escape top 10, foresee 180, re-plan every tick (no plan reuse, no calm skip).
- Insane vs Untouchable (4 vs 4, 4 runs): Insane 19 kills / 47 deaths, Untouchable 56 / 33. Cost: 8 Untouchable bots in frenzy about 16 ms per tick single-threaded (helper threads split this on Mid and High).

### Round 33: rule adapter, nudge fix, Flexer trick-shot highlights

- **Rule adapter** (`src/bots/agent/rules.js`, on for every bot): reads the live rules (custom sliders, chaos
  modifiers, chaos shifts) and computes a threat ratio, shell speed / tank speed (clamped 0.75–1.8). When the ratio
  is above 1, the planner's last-resort escape search (doom boost) scales up by it. A/B over fast, railgun and
  glacier, 8 runs × 8 matches: 304 kills / 298 deaths vs 245 / 315 without; Flexer 138 / 79 vs 82 / 101. No measured
  CPU cost (railgun, 8 bots: 6.2 vs 6.4 ms per tick).
- **Keeping more distance measured worse** in every form tried: linear, square root, distance-only, clearance-only,
  and Flexer's point-blank zone alone. Kills fell by up to a third while deaths barely moved, because the planner
  already simulates the real shell speed. It stays opt-in (`ruleDistance`).
- **Nudge fix** (no rewards or penalties): a nudge now lasts its full time instead of ending on arrival. Arriving
  counts as a hold, not a stand-still. Spots used in the last 8 s are skipped. Detours over 1.5 cells are skipped.
  The random term is gone, and spots that peek at the opponent are preferred. Plain: nudges per bot-minute
  17.0 → 10.7, back where it started after 3 s 29% → 22%, pointless stills 7.1% → 4.0%.
- **Flexer trick shots:** about half of Flexer's kills are already 2+ bounce bank shots. An extra aim bonus did not
  add more, so none was added. Flexer kills now get highlights: "no-look trick shot" (banked kill while facing away),
  "trick shot ×N" (3+ bounces) and "trick shot mid-dodge" (bank with 2+ shells nearby), plus the storm kill.

### Round 34: Sniper caught mode

- **Sniper caught mode** (`caughtMode`, `caughtClose`): when a shell nearly hits the Sniper, or an enemy gets within
  130 px with line of sight, the Sniper targets that enemy for 3 s. For those 3 s it closes in (standoff 100), stops
  retreating and fires on looser shots. Then it goes back to the long game. Pooled over 2 seeds plus frenzy (36
  matches with the Sniper in seat 0): 27 kills / 28 deaths vs 23 / 23 without, and 15+ "caught and countered"
  highlights. More kills, about even kills per death.
- Sniper "long shot" highlight now starts at 220 px. Kills at 260+ px almost never happen, because a shell takes
  1.5 s to get there and insane bots dodge it. Median Sniper kill distance is 130–190 px vs about 110 for the
  others.
- Measured and rejected (noise-level or worse): flat doomBoost 10 (plain 16/28 vs 27/21), wEscape 1500 for all
  (deaths 77 vs 79 over 4 runs, fewer kills), wHeat 30 for all, Ambusher first-strike threshold (fewer kills),
  Vulture close-range revenge trigger (even), Sniper without pressure shots, Sniper standoff 300, trapAim 6,
  lower Sniper exposure weight.

### Round 35: thinking like the shooter (kill boxes, phantom shells, strike first)

- **Kill box** (`killBox`): the bot runs its own trap-shot check against itself. For each enemy in range with ammo,
  it tries the direct angle plus angles the enemy's barrel can reach in 0.35 s. If any shot fired now would leave
  the spot with no escape, the spot is a kill box. It is predictive: 70–83% of shell deaths had a kill box in the
  second BEFORE the killing shell was fired, vs 10% for any 1 s window. Each check costs about 0.6 ms.
- **Phantom shell**: the enemy's trap shot is added to the dodge planner as if fired 16 ticks after it was
  spotted, as a soft threat (cost 600, not a hit). The planner keeps the bot dodgeable if the shot does come.
- **Strike first** (`kbStrike` 0.6): an enemy holding a trap shot is about to fire, so the bot's shot threshold
  against that enemy drops to 0.6×.
- Measured (A/B, 10 runs × 8 matches, plain and frenzy): deaths 264 vs 283 (−7%), kills 255 vs 255, ahead in 7 of
  10 runs. Rejected: escaping kill boxes by goal (87/116 vs 107/98, and time in kill boxes did not drop), heavy
  phantoms (cost 3000: 81/107 vs 110/103; bots stopped attacking).
- On for Hard, Insane and Untouchable. Off for Rookie and Normal, and when a weak device lightens to quality
  level 2+. CPU: +12% with 8 bots.

### Round 36: cheaper kill boxes, face the trapper

- **Cheaper check:** a trap shot is only simulated if its shell passes within driving range of the spot. A shot
  that never gets close can't trap the bot on its own. Check cost 0.64 → 0.32 ms; kill boxes stay predictive (61%
  of deaths vs a 9% base rate). CPU vs no kill boxes, 8 bots: 6.41 vs 6.57 ms per tick (the +12% is gone).
- **Face the trapper** (`kbTarget`): an enemy holding a trap shot becomes the bot's target, so its barrel is already
  on it and strike-first fires sooner.
- **Shorter phantom fuse** (`kbDelay` 16 → 10).
- Measured (A/B vs no kill-box features, 5 runs × 8 matches, plain and frenzy): 144 kills / 125 deaths vs 111 /
  157, ahead in 4 of 5. Face the trapper alone: 104 / 107 vs 95 / 109. Rejected: stronger strike-first (kbStrike
  0.4: 42 / 52 vs 54 / 51), skipping enemies dueling someone else (22 / 28 vs 23 / 23).

### Round 37: lag on 2-core machines

- **Page:** the side panel was rewritten 60 times a second even when nothing changed, forcing layout and paint
  every frame. HTML is now written only when it changes (`setHTML`). Headless Chrome with the page CPU throttled
  6×: 30 → 59 fps.
- **Navigation grid:** walls are bucketed by area, clearance is capped at 64 px (it only decides whether a tank
  fits), and openness comes from a summed-area table. Output is identical on 70,000 cells; build time
  134 → 15 ms over the same mazes.
- **Shared distance fields:** NavGrid caches fields by source cell (96 entries, shared by all bots on a maze).
- **Round start:** a bot with no plan waits a tick when the thinking budget is spent (nothing is flying yet), so
  first thinks spread over several frames. Worst tick in the first 30 ticks of a round: about 160 ms → 9–21 ms
  (48 ms in the very first round, JIT warm-up).

## Round 38: Untouchable in chaos, danger-first thinking

Diagnosis (Untouchable, 8 tanks, chaos roulette, 12 matches): 2 of 75 deaths came without warning. In most, the
bot's planner had already found no clean escape 20-60 ticks earlier: arenas packed with long-life, many-bounce
shells (longlife, swarm, frenzy, glacier and momentum mixes). On a 2-core laptop there is a second cause: the
thinking budget. Simulated at 1/2.5 of this machine's speed, 57% of bot ticks were spent coasting on an old plan,
handed out by plain rotation, so a bot with a shell inches away coasted as often as a calm one.

- Danger-first budget (engine step + Agent.danger): bots think in order of danger (3 no clean escape, 2 shell near,
  1 shells around, 0 calm); calm bots coast up to 4 ticks, shell-near 2, doomed 1, and no bot coasts past a shell
  fired near it since its last think. Deterministic slow-laptop clock, 9 matches: 62 -> 49 deaths (-21%),
  about the same as unlimited thinking.
- tickCost box test before the segment distance: identical results, about 12% less planner time in packed arenas.
- Tried and dropped: a work cap on the long-escape search (no reliable CPU saving: it changes the game it
  measures) and chaos fire restraint (maxClutter 5 / maxOwnNear 2 won 16 matches, lost the next 24; 85/94 vs 99/101
  overall). Self-play trainer (tools/train.mjs): 80 one-setting changes, none beat the original under validation.

## Round 39: learned danger (off by default)

tools/learn-risk.mjs records, at every third think in self-play, 16 features of the end of the bot's chosen plan
(shells near at three ranges, nearest shell, closing and fast shells, shells near 15 and 30 ticks later, openness,
shell/tank speed ratio, shell count, nearest armed foe, foes with a clear line, foes aiming here, foes close) and
whether the bot died 20 to H+40 ticks later. Six scenarios incl. every chaos mod with maxed custom rules.
A 16-12-1 network (risk.js, weights in risk-model.js) reaches held-out AUC 0.76 (best single feature 0.61).
The planner can add wLearn * risk to the escape candidates (P.wLearn, default off).
A/B, Untouchable, roulette + maxed, half the seats: 1000 -6, 3000 -1, 8000 +12 then 0, 20000 +3 then -3
(56 matches; deaths 52 vs 52 in the last 16). No reliable gain, so it ships switched off.
Also tried and dropped: preferring plans with more surviving controls in packed arenas (33/42 vs 42/37).
