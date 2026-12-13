# Start here: Project Velocity on your Mac (Intel, macOS Monterey, 2 CPU cores) with Trackmania 2020

## What this project is (and is not)
* It is **not an HTML file or a website**. It is a **Python program** (a folder of `.py` files) run from a terminal with
  commands like `python -m velocity ...`. It trains a neural-network driver in a built-in simulator and can drive
  **Trackmania 2020** (new) or **TrackMania Nations Forever** (TMNF) on a Windows PC.
* **Honest status:** the simulator side works and is tested. **Nothing has been run on a real game yet.** Both game
  connections are tested only against mock plugins written from the real plugins' source code. Your first real run is the
  milestone. The steps below get you there, and the logs it writes show what went wrong if it fails.
* Rules built into the engine: offline / single-player only. Never submit engine-driven runs to leaderboards. Nothing touches
  game memory or anti-cheat. A run that uses the engine's inputs is tool-assisted, whatever it finds.

## Your machine: what to expect
Your Mac has an **Intel** processor with **2 cores** and runs **macOS Monterey (12)**. That has three consequences:
1. **Trackmania 2020 needs Windows** for the engine's tools (Openplanet plugin + virtual gamepad driver). On an Intel Mac the
   best way is **Boot Camp**: Windows 10 installed next to macOS, chosen at start-up. Apple supports this on Intel Macs
   ([Apple: Install Windows 10 with Boot Camp Assistant](https://support.apple.com/102622)). Windows then gets the **whole**
   machine: both cores and the real graphics chip.
2. **A virtual machine (Parallels / VMware Fusion) is a poor fit on 2 cores.** The VM and macOS would share 2 cores, and the
   game would run on a virtual graphics card. AppleGamingWiki lists TM2020 as playable under Parallels with some stutter on
   unspecified hardware ([AppleGamingWiki](https://www.applegamingwiki.com/wiki/Trackmania_(2020))), but stutter matters
   here: the engine drives in real time.
3. **CrossOver** (runs Windows games on macOS without Windows) is reported to run TM2020 on Monterey
   ([CodeWeavers](https://codeweavers.com/compatibility/crossover/trackmania-2020)). However, the engine also needs the
   **ViGEmBus** virtual-gamepad driver, which is a Windows kernel driver, and that **cannot work under CrossOver**. Use
   CrossOver only to play, not for the engine.

**Performance warning.** Third-party listings give TM2020's minimum as roughly an Intel Core i5-2500K (4 cores) and a GTX 660
/ Radeon R9 270X graphics card with 2 GB VRAM ([SystemRequirementsLab](https://www.systemrequirementslab.com/requirements/trackmania/20104),
[gamesystemrequirements.com](https://gamesystemrequirements.com/game/trackmania)). Most 2-core Intel Macs are below that,
especially those with integrated Intel graphics. Expect lowest settings and a small window. If the game stutters, the
engine's decisions arrive late. `real-run` counts these late decisions as `overruns` in the log, so you will see it.
**TMNF is far lighter** (a 2008 game) and remains fully supported (see the end of this page). It is the safer first target
on this Mac.

## Step 1: check your Mac (30 seconds)
**Apple menu () -> About This Mac**: confirm "Processor: Intel" and "macOS Monterey". Note the graphics line: "Intel HD/Iris"
means integrated graphics (weak for TM2020); "Radeon" means a dedicated card (better). Boot Camp needs **64 GB or more
free disk space** (per Apple's article above).

## Step 2: install Windows 10 with Boot Camp
Open **Applications -> Utilities -> Boot Camp Assistant** and follow Apple's article
([support.apple.com/102622](https://support.apple.com/102622)). It downloads drivers, partitions the disk and restarts into
the Windows installer. Afterwards, **hold the Option (⌥) key while the Mac starts** to choose macOS or Windows. Back up the
Mac first (Time Machine): partitioning a disk is the one risky step here. Windows needs a licence for long-term use.

## Step 3: inside Windows, install the game and tools
1. **Trackmania** (free Starter Access) from Ubisoft Connect, Epic or Steam. Run it once and set **windowed mode** and the
   **lowest graphics settings**.
2. **Openplanet** for Trackmania (openplanet.dev). Install the **Visual C++ runtime** first. Windows may warn that the
   installer is unsigned ("More info" -> "Run anyway"). Steps per tmrl's install guide
   ([tmrl Install.md](https://github.com/trackmania-rl/tmrl/blob/master/readme/Install.md)).
3. **The telemetry plugin "TMRL grab data".** Easiest: `pip install tmrl` (step 4) copies `TMRL_GrabData.op` into
   `C:\Users\<you>\OpenplanetNext\Plugins\`. If `OpenplanetNext` does not exist yet, start Trackmania once after installing
   Openplanet. Then, in a map: press **F3** -> Openplanet log -> **Developer -> (Re)load plugin -> TMRL Grab Data**. The
   log should say it is waiting for a connection (per the same guide). The engine reads exactly this plugin's 11 numbers
   per frame on port 9000; the format was read from the plugin's own source code.
4. **Python 3.10+** from python.org (tick "Add python.exe to PATH"). Then **`pip install vgamepad`**: it installs the ViGEmBus
   driver, which creates the virtual Xbox 360 controller the engine steers with.
5. In Trackmania's control settings, check that the virtual controller works: **right trigger = accelerate, left trigger =
   brake, left stick = steer**. The engine restarts a run by tapping **B** (as tmrl does). If B does not restart the run on
   your setup, bind "Restart" to B. (This binding is UNVERIFIED in this project.)

## Step 4: put Project Velocity in Windows
From macOS, copy the project folder to a USB stick, or download it again inside Windows. Put it at `C:\velocity`, then open
**Command Prompt**:
```
cd C:\velocity
python -m pip install -e .
python -m pip install vgamepad tmrl
python -m pytest -q            (optional: should say all tests passed)
```

## Step 5: a flat test map, then let the engine drive (TM2020)
Use an **easy flat map** with a long straight after the start (build one in the editor). Load it, then in Command Prompt:
```
python -m velocity real-probe  --game tm2020 --out runs\real\frame2020.json
python -m velocity real-record --game tm2020 --frame runs\real\frame2020.json --halfw 8 --out runs\real\route2020.json
python -m velocity real-run runs\nn2\digitalC_s0\policy.json --game tm2020 --frame runs\real\frame2020.json --route runs\real\route2020.json --laps 10 --label first
python -m velocity real-compare runs\real\<the new folder>_first
python -m velocity speed-anomalies runs\real\<the new folder>_first --route runs\real\route2020.json
```
* `real-probe` drives straight, then turns left, to learn how the game's axes map to the engine's (needs ~120 m of free road).
* `real-record`: **you** drive one clean lap with your own keyboard or controller. The engine only watches; its virtual pad
  stays untouched. This lap becomes the route.
* `real-run` drives 10 laps. Lap times are **wall-clock estimates** (the plugin sends no race clock). Check them against the
  game's own time, and write the game's time into your notes or video: that is the official number.
* Keep Trackmania **in focus**, close other programs, and do not touch the controller while the engine drives.
* `speed-anomalies` looks for spots where the car gains speed that physics cannot explain, i.e. possible map imperfections
  (see "Map imperfections" in docs/LEARNING.md).

## Step 6: send the results back
Zip the `runs\real\` folder and send it, together with anything Command Prompt printed (especially errors).

## Training on the Mac itself (no game needed)
Training runs in macOS (no Windows needed). Open **Terminal**:
```
./scripts/setup_mac.sh
source .venv/bin/activate
python -m velocity learn2 --mode digital --popsize 96 --reverse 8 --recover --exact-rotation --out runs/nn2/my_policy
```
With 2 cores, `--workers` defaults to 2. Recipe C (`--popsize 96`, 300 generations) took about 16.5 s per generation on
the 4-core cloud machine used for development (3 workers). A 2-core laptop should need very roughly twice that, so plan on
about 3 hours (an estimate, not a measurement on your Mac). Run it overnight, plugged in. **Do not train and play at the same time**: both need the CPU. Copy the
resulting `policy.json` to Windows for step 5.

### Stronger PC? Use a bigger population
Training uses only the CPU (NumPy); a GPU does not help. On a PC with more cores, let the engine pick a preset:
```
python -m velocity hardware                  # shows the presets and which one your machine gets
python -m velocity learn2 --pc auto --mode digital --reverse 8 --recover --exact-rotation --wall-fric 0.1,0.9 --schedule cosine --contact-w 4 --out runs/nn2/my_policy
```
| preset | cores | population | workers | chunks per track | evidence (simulator only) |
|---|---|---|---|---|---|
| laptop2 | 2 | 96 | 2 | 1 | baseline (recipe C) |
| quad | 4 | 192 | 4 | 1 | faster than 96 on held-out tracks |
| desktop8 | 8 | 384 | 8 | 2 | faster than 96 on held-out tracks |
| workstation16 | 16 | 384 | 16 | 4 | population 768 was no faster than 384, so extra cores make training finish sooner |
| server32 | 32 | 384 | 32 | 8 | same, with more overhead per core |

Notes:
- "Chunks" splits each track's population into parallel tasks, so more than 4 cores can work at once. It costs about
  15% per core and changes the random noise streams, but never makes results depend on the worker count.
- Any flag you give explicitly (`--popsize`, `--workers`, `--chunks`) overrides the preset.
- `--wall-fric 0.1,0.9` is the wide wall-friction setting. It made harsh-wall laps faster in the efficiency test.

## The TMNF route (lighter game, original backend)
Everything above has a TMNF equivalent: TMNF (Steam app 11020) + TMLoader + TMInterface 2.1 + Linesight's `Python_Link.as`
plugin in `Documents\TMInterface\Plugins\`, launched with `/configstring="set custom_port 8478"`. Use the same commands
**without** `--game tm2020` (TMNF is the default). TMNF pauses the game while the engine decides and gives exact race times
and checkpoint events, so its results are cleaner than TM2020's real-time ones. Details: docs/REAL_GAME.md.
