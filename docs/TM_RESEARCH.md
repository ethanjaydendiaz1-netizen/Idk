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

## AI vs world record: what exists (for content videos)
* **Yosh's TM2020 A01 AI.** A YouTuber's multi-year reinforcement-learning project on Trackmania 2020's first campaign map.
  Coverage: [PC Gamer](https://www.pcgamer.com/one-mans-years-long-quest-to-train-an-unbeatable-trackmania-ai-may-have-finally-crossed-the-line),
  [GamesRadar](https://www.gamesradar.com/it-took-3-years-to-build-an-unbeatable-racing-ai-for-the-wildest-driving-game-in-the-world),
  [The Autopian](https://theautopian.com/how-a-youtuber-spent-years-teaching-ai-how-to-beat-him-at-virtual-racing).
  Dexerto reports the AI ran 23.75 and then 23.64 against a 23.79 human record. The 23.64 reportedly came from **a tiny
  misaligned road seam that pops the car into the downhill jump earlier**. Dexerto also reports a human (Rollin) set 23.78
  in August 2025 ([Dexerto](https://jamtest.dexerto.com/gaming/youtuber-uses-ai-to-shatter-trackmanias-untouchable-record-3246676),
  [Shazoo, RU](https://shazoo.ru/2025/09/08/172673/iskusstvennyi-intellekt-smog-pobit-legendarnyi-rekord-trackmania-posle-dvux-let-gospodstva)).
  These are press reports, not verified leaderboard entries. Note also that the run used tools, so it is a different
  category from the human record.
* **Linesight (TMNF).** Its documentation reports its agents beating many TMNF records
  ([Linesight docs](https://linesight-rl.github.io/linesight/build/html)).
* **Why the seam story matters here:** it is exactly the "micro stud / imperfection" case. The engine treats such a spot as
  **review**, not automatically allowed (`velocity/rules.py`): it is map geometry, but whether a seam pop counts as a glitch is
  a community judgement. `speed-anomalies` finds candidates; a human labels them before a run is called glitchless.
* **Video workflow the engine supports honestly:** sim training clips -> real-game `real-run` logs (lap times are estimates on
  TM2020, so show the game's own timer or replay) -> compare with a world-record time **that you supply with its source URL
  and date** (the engine never hardcodes records) -> label the run "tool-assisted / AI" and its category (glitchless or not).

## Glitchless vs glitched (what "must not abuse a bug" means)
There is no single official definition. Speedrun communities set the line per game and per leaderboard. Common ground:
"glitchless" means only intended or normal game behaviour, while "glitched"/any% allows exploiting bugs. Some communities use
"No Major Glitches" or "restricted/unrestricted" instead, and some (e.g. TASVideos) dropped the split because no objective
definition exists ([speedrun.com forum](https://www.speedrun.com/posts/lmfxn), [speedrun.com: The Issue of "Glitchless"](https://www.speedrun.com/posts/o4c9z),
[TASVideos forum](https://tasvideos.org/Forum/Posts/523922)). For Trackmania TAS, TMTAS's "Vanilla" category excludes
uberbugs, noseboosts and TP-slides ([TMTAS FAQ](https://tmtas.exchange/faq)).
**Engine policy** (`velocity/rules.py`, conservative): taking a different path through the map's geometry while crossing every
checkpoint = **route** (allowed). Normal driving technique = **technique** (allowed). Known physics bugs (uberbug, nosebug,
noseboost, bugslide, TMNF-only quirks) = **glitch** (excluded from glitchless). Unexplained speed spots and anything
unknown = **review** (excluded until a person classifies it). The shortcut lab only ever generates route candidates.

## Mac (Intel, Monterey) and TM2020 facts used in docs/START_HERE_MAC.md
* Boot Camp installs Windows 10 on Intel Macs; it needs 64 GB+ free space and does not exist on Apple silicon
  ([Apple](https://support.apple.com/102622)).
* TM2020 minimum (third-party listings, not Ubisoft's page): i5-2500K / FX 6100, GTX 660 / R9 270X with 2 GB VRAM; RAM listed
  as 4 or 8 GB depending on source ([SystemRequirementsLab](https://www.systemrequirementslab.com/requirements/trackmania/20104),
  [gamesystemrequirements.com](https://gamesystemrequirements.com/game/trackmania)).
* CrossOver lists TM2020 as working on macOS 12; a user reported launch problems after a 2023 update
  ([CodeWeavers](https://codeweavers.com/compatibility/crossover/trackmania-2020), [tips](https://www.codeweavers.com/compatibility/crossover/tips/trackmania-2020)).
  AppleGamingWiki lists it as playable under Parallels with some stutter ([AppleGamingWiki](https://www.applegamingwiki.com/wiki/Trackmania_(2020))).
* tmrl install: Visual C++ runtime, Openplanet, `TMRL_GrabData.op` in `OpenplanetNext\Plugins`, F3 -> Developer -> (Re)load
  plugin ([tmrl Install.md](https://github.com/trackmania-rl/tmrl/blob/master/readme/Install.md)). The wire format used by
  `integration/tm2020_grabdata.py` was read from the plugin's `main.as` (tmrl 0.7.1 release resources) and tmrl's Python
  client, not from these pages.

## Not researched yet
Current TMNF world-record times/holders (the engine never hardcodes them: a Benchmark needs a user-supplied source URL + date),
exact per-surface grip values, the gear/engine model, and how TMNF checkpoints are validated for cut routes in every case.
