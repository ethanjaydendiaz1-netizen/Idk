# Trackmania technique research (hypotheses, not verified mechanics)

Sources are community guides/quizzes/tooling pages; none are vendor documentation. Every entry needs in-game verification.

## Reduce airtime
- category: trajectory; games: TM2020 (general); status: community-reported, unverified
- Time in the air is mostly lost: the car only accelerates on the ground. Avoid jumps, take a lower jump line, and slow down over crests/walls so you don't leave the ground at the top.
- surrogate-sim support: **modelled**
- how to verify: Compare ground vs airborne trajectory speed/time on the same section with TMInterface/telemetry; measure speed delta across a jump vs. equal-length ground run.
- engine hook: discovery.airtime (AirtimePolicy, study_jump), fitness airtime tax
- sources: https://sessiom.github.io/TrackmaniaSkills, https://racinggames.gg/misc/trackmania-beginners-guide-skills-to-master-tips-tricks-drifting-airbrake-diagonal-bugslide/, https://trackmania.exchange/s/tr/143855

## Air brake
- category: trajectory; games: TM2020 (not TM DS per a TMDS strat guide); status: community-reported, unverified
- Braking while airborne levels the car so it lands on all four wheels, softening the landing and keeping speed.
- surrogate-sim support: **partial**
- how to verify: Log pitch/landing speed with and without brake in the air on a fixed jump; check wheel-contact timing at landing.
- engine hook: LinePolicy.airbrake parameter; surrogate models it as pitch-error decay (an ASSUMPTION)
- sources: https://sessiom.github.io/TrackmaniaSkills, https://gamesfuze.com/guides/trackmania-how-to-improve-at-all-surfaces-guide/, https://www.highgroundgaming.com/trackmania-beginners-guide-tips/, https://www.speedrun.com/tmds/guides/elvdt

## Brake drift
- category: cornering; games: TM2020; status: community-reported, unverified
- Steer into the corner and tap/hold brake to start a drift; community guides say it works above roughly 180 km/h and is often faster than slowing down for the turn; it does not work on dirt/grass/ice.
- surrogate-sim support: **partial**
- how to verify: Sweep entry speed/brake duration on a fixed corner, log exit speed and yaw; find real speed threshold.
- engine hook: Add a drift action mode to the controller once telemetry shows the slip dynamics
- sources: https://sessiom.github.io/TrackmaniaSkills, https://racinggames.gg/misc/trackmania-beginners-guide-skills-to-master-tips-tricks-drifting-airbrake-diagonal-bugslide/

## Speedslide
- category: speed gain; games: TM2020, TMNF; status: community-reported, unverified
- Sliding that gains speed. Reported to be initiated by driving over particular block edges (a famous TM Nations shortcut needed it initiated from the right-hand edge).
- surrogate-sim support: **none**
- how to verify: Replay/ghost analysis of speed vs time on known slide spots; reproduce in TMInterface.
- engine hook: Physics Knowledge; needs real-game model
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks, https://www.gamestar.de/artikel/trackmania-legendaere-abkuerzung,3369622.html

## Bugslide
- category: cornering; games: TMNF, TM2020; status: community-reported, unverified
- Landing or drifting at ~90 degrees makes the car turn sharply as if around a circle (nose toward the pivot); used to take tight corners fast.
- surrogate-sim support: **none**
- how to verify: Controlled 90-degree entry sweep; measure turn radius and exit speed.
- engine hook: Corner specialist policy (future)
- sources: https://sessiom.github.io/TrackmaniaSkills, https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks, https://gamesfuze.com/guides/trackmania-how-to-improve-at-all-surfaces-guide/, https://wiki.riteme.site/wiki/User:Humulator/sandbox

## Uberbug
- category: speed gain; games: TM2020 (and TMNF-era variants); status: community-reported, unverified
- Bugslide into a wall that gains speed; sometimes launches the car.
- surrogate-sim support: **none**
- how to verify: Wall-contact angle/speed sweep with telemetry; log speed before/after contact.
- engine hook: Wall/boundary interaction experiments (phase 3.2)
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks, https://wiki.riteme.site/wiki/User:Humulator/sandbox

## Nosebug
- category: cornering; games: TMNF, TM2020; status: community-reported, unverified
- Turning sharply while the car is on its nose.
- surrogate-sim support: **none**
- how to verify: Needs landing-pitch control to reproduce; observe via replay.
- engine hook: Jump landing specialist (future)
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks

## Neoslide / neodrift
- category: cornering; games: TM2020; status: community-reported, unverified
- Drifting at speeds under ~200 km/h (the quiz definition); a French tutorial groups neodrift, grass slide and ice glide.
- surrogate-sim support: **none**
- how to verify: Sweep drift entry speed 100-200 km/h; compare exit speed to no-drift.
- engine hook: Drift mode (future)
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks, https://www.dexerto.fr/jeux-video/tutoriel-derapages-de-trackmania-2020-neodrift-grass-slide-ice-glide-1263763/

## Ice slide
- category: surface; games: TM2020; status: community-reported, unverified
- 90-degree angle slide on ice.
- surrogate-sim support: **partial**
- how to verify: Ice corner sweep (surrogate has an ice surface with low grip but no slide-speed mechanic).
- engine hook: SURFACE ICE in surrogate
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks

## Noslide / quantum slide
- category: surface; games: TM2020; status: community-reported, unverified
- Turning on dirt/grass/plastic without sliding (noslide); doing it while speedsliding is called a quantum slide.
- surrogate-sim support: **none**
- how to verify: Telemetry slip-angle on dirt with/without steering input timing.
- engine hook: Surface Knowledge
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks

## No steering during gear shifts (dirt/ice/grass)
- category: surface; games: TM2020; status: community-reported, unverified
- A beginner guide says steering while the car shifts gears drastically slows it on dirt/ice/grass; it lists shift speeds of 0/100/160/235/341 (km/h).
- surrogate-sim support: **none**
- how to verify: Log speed loss when steering across a shift speed on dirt; verify the thresholds.
- engine hook: Controller: suppress steering around shift speeds on loose surfaces
- sources: https://sessiom.github.io/TrackmaniaSkills, https://gamesfuze.com/guides/trackmania-how-to-improve-at-all-surfaces-guide/

## Overwall
- category: route; games: TM2020/TMNF; status: community-reported, unverified
- Climbing over a wall (route bypass).
- surrogate-sim support: **none**
- how to verify: Geometry audit for low/short walls; validate with finish rules.
- engine hook: discovery.audit (wall-height needs 3D data)
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks

## Unintended cuts / mapper mistakes
- category: route; games: all; status: community-reported, unverified
- Unexpected connections, missing checkpoints or open wall sections that let you skip route. Must still satisfy checkpoint/finish rules.
- surrogate-sim support: **modelled**
- how to verify: Run the audit on real map geometry (GBX/Openplanet block data), then validate by driving.
- engine hook: discovery.audit + ExploitEngine
- sources: https://www.gamestar.de/artikel/trackmania-legendaere-abkuerzung,3369622.html, https://www.gamestar.de/artikel/trackmania-rueckwaerts-abkuerzung,3368229.html

## TMNF-only quirks: Rammstein bug, bugfin, landing bug
- category: route/finish; games: TMNF only; status: community-reported, unverified
- Rammstein bug: clip a road edge and jump. Bugfin: finish by hitting the side/bottom of the finish block. Landing bug: jump on a landing.
- surrogate-sim support: **none**
- how to verify: TMNF + TMInterface only.
- engine hook: n/a for TM2020 targets
- sources: https://www.jetpunk.com/user-quizzes/2004862/trackmania-tricks

## TAS bruteforce modes (wallhugger, speed-drift railgun)
- category: tooling; games: TMNF/TMUF via TMInterface; status: community-reported, unverified
- Community TMInterface plugins include bruteforce modes named 'Wallhugger' and 'SD Railgun'; these are TAS search heuristics, indicating wall-hugging and speed-drift are exploitable behaviours.
- surrogate-sim support: **none**
- how to verify: Read plugin docs; use as inspiration for search objectives. TAS-class: results are not human-leaderboard eligible.
- engine hook: Search objectives for wall/drift experiments
- sources: https://sai-moen.github.io/TMInterface-AS-SaiMoen/distributions

## Research gaps (not covered)

- TM2020 effect blocks (turbo/turbo2, engine off, slow-motion, fragile, cruise, reactor boost, no-steer/no-brake) were not researched.
- Per-car differences (Stadium/Snow/Rally/Desert) and their physics were not researched.
- Exact drift/bugslide/speedslide mechanics have no vendor documentation; numbers above are community-quoted.
- Gear/engine model, tyre model and collision model of the real game are not modelled; they must be identified from telemetry (physics.calibration).
- Surface list (dirt, grass, ice, plastic, wood, ...) grip values are unknown and must be fitted per surface.
