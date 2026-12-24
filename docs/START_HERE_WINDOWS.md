# Start here: Project Velocity on a Windows laptop

On a Windows PC the engine and the game run **on the same machine**. You need no virtual machine, no Boot Camp and no
relay; this is the simplest setup.

**Status: no step in this guide has been run against the real game yet.** Every connection was tested only against mock
plugins in the simulator. Your first run is the first real evidence. Send the logs back (step 8).

Rules that always apply:
- Play offline / single-player only.
- Engine-driven runs are tool-assisted. Never submit them to leaderboards.
- The engine never reads or writes game memory and never touches anti-cheat. It only talks to the plugins named below.

## What laptop
- Training uses only the **CPU**; a graphics card does not speed it up. More cores means faster training (step 4).
- The **game** needs a reasonable GPU. TMNF (2008) runs on almost anything. Trackmania 2020 wants a dedicated graphics
  card or a recent integrated one.
- Windows 10 or 11, **x64** (Intel or AMD). Avoid Windows-on-ARM laptops (Snapdragon): TMInterface hooks the x86 game,
  and whether that works under emulation is unknown.

## Step 1: Python (5 minutes)
1. Install **Python 3.12** from [python.org/downloads/windows](https://www.python.org/downloads/windows/).
2. **Tick "Add python.exe to PATH"** on the installer's first screen.

## Step 2: the project
1. Unzip `project-velocity.zip` to **`C:\velocity`**.
2. Avoid Desktop/Documents if OneDrive syncs them: syncing can lock files while training writes checkpoints.
3. Double-click **`C:\velocity\scripts\setup_windows.bat`**. It:
   - creates `.venv` and installs everything;
   - installs both game connectors: `tminterface` for TMNF, and `vgamepad` for TM2020 (accept the ViGEmBus driver
     window that opens);
   - runs a quick self-test, then `velocity doctor`.

## Step 3: the check
Open **Command Prompt**, then:
```
cd C:\velocity
velocity doctor
```
`doctor` lists every problem with the fix next to it. It only reads; it changes nothing.
- "Ready for training." means steps 4 and 5 work.
- A "nothing listening on 127.0.0.1:..." warning only matters once you start the game (steps 6 and 7).

## Step 4: training on the laptop (optional; good defaults are included)
The included AIs (simulator-trained):
- TMNF: `runs\editions\tmnf\policy_v2.json`
- TM2020: `runs\editions\tm2020\policy_v3.json`

To train your own with the best recipe found so far:
```
velocity hardware                                          (shows the preset your laptop gets and a time estimate)
velocity --edition tmnf learn2 --pc auto --wall-fric 0.1,0.9 --contact-w 4 --schedule cosine --generations 300 --seed 0 --out runs\my_tmnf_s0
velocity --edition tmnf learn2 --pc auto --wall-fric 0.1,0.9 --contact-w 4 --schedule cosine --generations 300 --seed 1 --out runs\my_tmnf_s1
```
For TM2020, use `--edition tm2020`.

Notes:
- **Train two seeds.** The same recipe gave one clearly better AI and one that was not.
- Training resumes where it stopped if interrupted: run the same command again.
- Plug the laptop in and set Windows **power mode to "Best performance"**. On battery, laptops slow the CPU down a lot.
- **Do not train and play at the same time.** Both need the CPU, and late decisions in the game ruin lap times.

## Step 5: dry run without the game (2 minutes)
This drives the simulator through the same code path the game uses, and shows the command sequence:
```
velocity real-probe  --mock proving_ground --out runs\dry\frame.json
velocity real-record --mock 700001 --frame runs\dry\frame.json --halfw 8 --out runs\dry\route.json
velocity real-run runs\editions\tmnf\policy_v2.json --mock 700001 --frame runs\dry\frame.json --route runs\dry\route.json --laps 3 --root runs\dry
```

## Step 6: TMNF in the real game (recommended first: deterministic, exact times)
Install:
1. **TrackMania Nations Forever** (free, Steam app 11020). Run it once. In `TmForeverLauncher.exe` choose **windowed mode**.
2. **TMLoader** and **TMInterface 2.1.x**. Linesight's installation page links both:
   [linesight-rl.github.io](https://linesight-rl.github.io/linesight/build/html/installation.html).
3. Copy **`Python_Link.as`** from Linesight (`trackmania_rl/tmi_interaction/Python_Link.as`, commit `f6e7822`) to
   `%USERPROFILE%\Documents\TMInterface\Plugins\`.

Start the game exactly like this (Win+R or Command Prompt), so the plugin gets its port:
```
"%LOCALAPPDATA%\TMLoader\TMLoader.exe" run TmForever "default" /configstring="set custom_port 8478"
```
Run `velocity doctor` again: it should now say `tmnf: game plugin listening on 127.0.0.1:8478`.

Then:
1. **Probe.** In the editor, build a flat map with at least 150 m of straight road after the start. Start a race on it, then:
   `velocity --edition tmnf real-probe --out runs\real\frame.json`
2. **Calibrate (recommended).** On a flat open map:
   `velocity --edition tmnf real-calibrate --out runs\real\calibration.json`
3. **Reference lap.** On an easy target map (flat, wide, no jumps), start a race and drive one clean lap yourself:
   `velocity --edition tmnf real-record --frame runs\real\frame.json --halfw 8 --out runs\real\route.json`
   `--halfw` is your estimate of half the road width in metres.
4. **AI laps:**
   `velocity --edition tmnf real-run runs\editions\tmnf\policy_v2.json --frame runs\real\frame.json --route runs\real\route.json --laps 10 --label first`
5. **Compare with the simulator:** `velocity real-compare runs\real\<new folder>_first`

TMNF pauses the game while the engine decides, so the lap times are exact.

### Step 6b: make the AI's lap faster IN THE GAME (TMNF only)
TMNF replays inputs identically and TMInterface can rewind to an exact state. So the engine can take the AI's best lap
and improve it inside the real game, like TMInterface's own bruteforce:
1. Pick a finished lap from step 6.4, e.g. `runs\real\<folder>_first\lap_003.csv` (`summary.json` lists the times).
2. Run:
   `velocity --edition tmnf real-optimise runs\real\<folder>_first\lap_003.csv --iters 60 --speed 10 --out runs\real\opt1`
3. Watch the progress: one line per checkpoint segment, with the lap time getting lower.
   - `--speed 10` runs the game 10x faster during the search. The game still waits for every decision.
   - Ctrl+C stops it. The best inputs so far are kept in `inputs_partial.npy`.
4. Watch the optimised run, logged like real-run:
   `velocity --edition tmnf real-replay runs\real\opt1\inputs.npy --laps 1`
5. `runs\real\opt1\tminterface_inputs.txt` holds the same inputs as a TMInterface input script, to load in TMInterface and
   save a replay for videos. The script format is unverified: check its first lines against a script TMInterface itself
   exports.

How it works:
- It only keeps changes that make the whole lap faster by at least one game tick (10 ms).
- A final replay from the start must reproduce the time exactly, otherwise nothing is claimed.
- **Glitchless guard:** any attempt with an unphysical speed gain, a teleport or a lost checkpoint is thrown away.
  Still look at the final run yourself before calling it glitchless.
- The result is **tool-assisted (a TAS)**: fine for videos labelled as AI/TAS, never for leaderboards.

### Step 6c: everything in one command, plus learning on your map (TMNF only)
`real-pipeline` does it all in one go:
1. the AI drives one lap;
2. the AI **trains on this map inside the game** (`real-finetune`);
3. the inputs bruteforce runs on top of the new lap (`real-optimise`);
4. a logged confirmation replay checks the result.
```
velocity --edition tmnf real-pipeline runs\editions\tmnf\policy_v2.json --route runs\real\route.json --speed 10 --finetune-generations 20 --iters 60 --out runs\real\pipeline1
```
At the end it prints the lap time after each stage. Everything is saved in `--out`:
- `finetuned_policy.json`: a network for THIS map only;
- `inputs.npy`, `tminterface_inputs.txt` and `pipeline.json`.

Why training in the game works on TMNF:
- From the same start, the same network drives exactly the same lap, so every lap is an exact measurement.
- So the AI can learn on your map with no simulator in between. Each candidate network costs one lap: 20 generations x
  17 laps = 340 laps, which takes minutes at `--speed 10`.

To start the optimiser from another lap, give `real-optimise` a TMInterface input script (`.txt`) instead of a
`lap_NNN.csv`. For example, your own best run exported from TMInterface. Unknown lines are refused, never guessed.

## Step 7: Trackmania 2020 in the real game
Install:
1. **Trackmania** (free Starter Access) from Ubisoft Connect, Epic or Steam. Set **windowed mode** and modest graphics.
2. **Openplanet** ([openplanet.dev](https://openplanet.dev)). Install the Visual C++ runtime first. Start Trackmania once
   afterwards.
3. Run `.venv\Scripts\pip install tmrl`. It copies the **"TMRL grab data"** plugin into `%USERPROFILE%\OpenplanetNext\Plugins\`.
4. In a map: **F3 -> Developer -> (Re)load plugin -> TMRL Grab Data**.
5. Run `velocity doctor`: it should now say `tm2020: game plugin listening on 127.0.0.1:9000`.
6. Check in Trackmania's control settings that the virtual pad works: **right trigger = accelerate, left trigger = brake,
   left stick = steer**. The engine restarts by tapping **B**; if that does nothing, bind "Restart" to B (unverified).

Then use the same sequence as TMNF, with `--edition tm2020` and the TM2020 AI:
```
velocity --edition tm2020 real-probe  --out runs\real\frame2020.json
velocity --edition tm2020 real-record --frame runs\real\frame2020.json --halfw 8 --out runs\real\route2020.json
velocity --edition tm2020 real-run runs\editions\tm2020\policy_v3.json --frame runs\real\frame2020.json --route runs\real\route2020.json --laps 10 --label first
```
Notes:
- TM2020 runs in **real time**, so lap times are wall-clock estimates. The game's own time on the end screen is the
  official number; write it down.
- Keep the game window in focus and do not touch the controller while the engine drives.
- If clean laps are slower with `policy_v3.json` than with the older `runs\editions\tm2020\policy.json`, use the older
  one. The v3 gain was robustness, not raw speed.

## Step 8: send the results back
Zip `runs\real\` and send it with everything Command Prompt printed, especially errors. Include `frame*.json` and
`calibration.json`.

From the first logs I can tell:
- whether the coordinate frame, the inputs and the timing work;
- how far the simulator is from the real car;
- what to fix first.

## If something fails
| symptom | likely cause / fix |
|---|---|
| `'python' is not recognized` | Python is not on PATH. Re-run its installer, choose "Modify", tick "Add to PATH". |
| `velocity` is not recognized | You are not in `C:\velocity`. Run `cd C:\velocity` first. |
| `No TMInterface Python_Link plugin listening` | The game was not started with the TMLoader command above, or `Python_Link.as` is not in the Plugins folder. |
| doctor: `vgamepad` not usable | Re-run `.venv\Scripts\pip install vgamepad` and accept the ViGEmBus installer; reboot. |
| many `overruns` in the run log | The PC is too busy: close other programs, lower the graphics, stop any training. |
| the car steers the wrong way / drives off at once | Run `real-probe` again on a straight flat road; send `frame.json`. |
