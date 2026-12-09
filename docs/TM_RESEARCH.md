# Trackmania / world-record research notes (2026-12-09)

Collected from web searches for this project. Community wikis and glossaries, not vendor documentation: every mechanic
below is a **hypothesis** for the engine until it is measured in the real game. Sources are listed per claim.

## How world records are made in TMNF (relevant to what the engine should search for)
* **Routes, not only driving.** Records regularly leave the intended road while still crossing every checkpoint: cuts across
  scenery, gaps between blocks, missing checkpoints on a hairpin. New ones are still found on old official maps
  (e.g. D06-Obstacle and D03-Acrobatic shortcuts reported in 2024/2025:
  [GamePressure](https://gamepressure.com/newsroom/trackmania-shortcut-in-d06-obstacle-found-after-13-years/zf3138),
  [PC Gamer](https://pcgamer.com/players-demolish-trackmanias-impossible-skip-and-fly-over-the-finish-line-in-reverse),
  [GameStar](https://www.gamestar.de/artikel/trackmania-legendaere-abkuerzung,3369622.html)).
  -> Engine: `learning/geofield.py` (progress = shortest drivable distance through remaining checkpoints, not route
  arclength), `features="v3"` (wall/void rays + shortest-path direction) and `random_track_v3` (training maps with gaps and
  infield grass). `discovery/audit.py` already finds unguarded cuts geometrically.
* **Tool-assisted search.** TMInterface is the standard TAS tool for TMNF/TMUF; its bruteforce mode searches input changes on
  a replay for a better time ([TMInterface](https://donadigo.com/tminterface/),
  [docs](https://github.com/FelicianPutz/TMInterfacePublic/blob/master/docs.md),
  [input extraction](https://donadigo.com/tminterface/input-extraction)). A university project runs beam search over TMNF
  physics through TMInterface ([trackmania-search](https://github.com/AitchEm-bot/trackmania-search)).
  TMInterface's docs say it is not meant for cheating and it includes protections; TAS runs belong on TAS boards
  ([TMTAS Exchange](https://tmtas.exchange/faq)), never on human leaderboards. The engine enforces the same.
* **Low-Input Strategy (LIS):** records found by TAS bruteforce of keyboard inputs; banned from Trackmania Exchange boards
  per a wiki ([trackmania.wiki](https://www.trackmania.wiki/w/index.php?title=Low-Input_Strategy); the wiki's 2024 claim is unsourced).
* **Learned drivers:** Linesight trains TMNF agents with reinforcement learning (IQN) through TMInterface and the
  `Python_Link.as` plugin this engine talks to ([Linesight docs](https://linesight-rl.github.io/linesight/build/html)).
  A fork proposes explicit shortcut rewards (3D "air corridors") as future work, not a result
  ([rulka roadmap](https://artyomzemlyak.github.io/rulka/experiments/pretrain_replay_roadmap.html)).

## Speed-gain mechanics (unverified, catalogued in `velocity/tricks/catalog.py`)
| name | what sources say | sources |
|---|---|---|
| Bugslide | landing sideways while drifting gives a very sharp turn | [Liquipedia glossary](https://liquipedia.net/trackmania/Glossary), [GameStar](https://www.gamestar.de/artikel/trackmania-legendaere-abkuerzung,3369622.html) |
| Nosebug | throws the car in one direction; needs landing on the nose / bugslide inputs on the nose (sources disagree on the trigger) | [Liquipedia](https://liquipedia.net/trackmania/Glossary), [TMTAS FAQ](https://tmtas.exchange/faq) |
| Uberbug | physics exploit during a bugslide that gives massive speed | [TMTAS FAQ](https://tmtas.exchange/faq) |
| Noseboost | chaining several nosebugs gives a massive boost; precise angle and timing | [TMTAS FAQ](https://tmtas.exchange/faq) |
| Wallbang | deliberately hitting a wall to turn sharply; costs speed | [Liquipedia](https://liquipedia.net/trackmania/Glossary), [dictionary](https://dictionary.xjk.yt/) |
| "Vanilla" TAS | excludes uberbugs, noseboosts and TP-slides | [TMTAS FAQ](https://tmtas.exchange/faq) |

**Small map imperfections (seams, studs, bumps) giving a short boost:** the searches did **not** find a documented TMNF
seam/bump boost. The closest documented effects are the landing/nose tricks above. So the engine treats this as something to
**measure**, not assume: `velocity speed-anomalies` scans logged real laps for map spots where the car gains speed the
calibrated model cannot explain, on several laps at the same place, and proposes a controlled trial for each.
In the simulator it finds an injected boost of 0.2 m/s (0.7 km/h) per pass from 6 laps with no false alarms; the real
sensitivity depends on how good the calibration is.

The 2.5D surrogate has no pitch/roll, no wheel-level contact and no block meshes, so nosebugs, uberbugs and seam effects
**cannot be learned in the simulator**. They can only be found in the real game (telemetry scan, then TMInterface tests).

## Mac / VM facts used in docs/START_HERE_MAC.md
* Parallels is a Microsoft-authorised way to run Windows 11 Arm on Apple-silicon Macs; Windows on Arm runs x86/x64 apps
  through built-in emulation, with varying compatibility; Parallels supports DirectX up to 11
  ([Parallels](https://www.parallels.com/en/windows-11-arm-apple-m-series/), [KB 128796](https://kb.parallels.com/en/128796),
  [KB 129497](https://kb.parallels.com/ru/129497/)). Nothing found confirms TMInterface under that emulation.
* VMware Fusion Pro is free for personal use (since 2024) and can download Windows 11 Arm
  ([TechRadar](https://techradar.com/computing/mac-os/good-news-for-mac-users-wanting-to-run-windows-apps-vmware-fusion-pro-13-is-now-free-for-personal-use),
  [9to5Mac](https://9to5mac.com/2024/08/24/how-to-install-windows-11-arm-apple-silicon-mac-free-vmware-fusion-13-pro-video)).
* Linesight setup: TMNF, TMLoader/ModLoader, TMInterface, game in windowed mode, plugin in `Documents\TMInterface\Plugins`
  ([Linesight installation](https://linesight-rl.github.io/linesight/build/html/installation.html)).

## Not researched yet
Current TMNF world-record times/holders (the engine never hardcodes them: a Benchmark needs a user-supplied source URL + date),
exact per-surface grip values, the gear/engine model, and how TMNF checkpoints are validated for cut routes in every case.
