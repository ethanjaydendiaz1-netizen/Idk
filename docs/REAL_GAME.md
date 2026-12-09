# First real-game run: TMNF + TMInterface + Linesight's plugin, game in a Windows VM on a Mac

**Status: NOTHING in this file has been run against the real game.** Every step was dry-run against a *mock* of the plugin
(`--mock`), which drives the surrogate simulator. The milestone ("a logged real-game run where a policy drives a full lap
through the GameInterface") is **not** reached until you run steps 5-8 on your machine and the logs come back.

## Rules (unchanged, enforced in code where possible)
* Offline / single-player only. Engine inputs are tool-assisted: never submit to leaderboards (`header.json` says so for every run).
* No game-memory writes or anti-cheat interaction: TMInterface's own plugin API is the only channel; we only send keys and
  TMInterface commands that Linesight sends (give up, rewind to a saved state, prevent finish, set step period).
* Nothing here upgrades a status. A human reviews a run and copies it to `docs/real_game_evidence/`; only then may
  `velocity/status.py` rows say `verified_real`.

## Where the protocol came from
Linesight (github.com/pb4git/linesight, commit `f6e7822`): `trackmania_rl/tmi_interaction/Python_Link.as` (the plugin) and
`tminterface2.py` (its Python client). Read, not guessed. Consequences that shaped the code:
1. **The plugin listens on 127.0.0.1** and Python connects to it. So either run the `velocity real-*` commands *inside the
   Windows VM* (recommended), or run `velocity relay` inside the VM and connect from the Mac.
2. **Keys only** (left / right / accelerate / brake). That is why the new policies are trained in `digital` mode.
3. The plugin **blocks the game** until we answer each step, so the policy's compute time is not physics latency.
4. Resets: give up once, save the state at race time 0, then rewind to it (repeatable starts).
5. State is parsed with the `tminterface` pip package (GPL-3; install it yourself, it is not vendored).

## Known unknowns (each one can sink the first run; the logs are designed to show which)
* Apple-silicon Macs run Windows 11 **ARM** in Parallels; TMNF is x86 and runs under Windows' x86 emulation. Whether
  TMInterface (which hooks the game) works under that emulation is **unverified**. If it does not, use a separate x86 Windows PC.
* Whether inputs set during `OnRunStep` apply in the same tick or the next one (training randomises a 1-decision delay to cover it).
* The car's forward axis and whether the ground plane is mirrored: **measured** by `real-probe`, never assumed.
* Speeds, grip, steering response: the surrogate is not Trackmania. `real-calibrate` fits the surrogate's parameters; the
  surrogate's *structure* (no gears, no drift, simple tyres) stays wrong.
* Road width: TMNF block geometry is not imported (no GBX import yet), so the policy's walls are only known through YOUR
  half-width estimate on the recorded reference lap (training randomises perceived width +-20% for this reason).

## Steps
0. **Dry run on the Mac first** (no game needed): `pip install -e .` then
   ```
   python -m velocity real-probe --mock proving_ground --out /tmp/v/frame.json
   python -m velocity real-record --mock 700001 --frame /tmp/v/frame.json --halfw 8 --out /tmp/v/route.json
   python -m velocity real-run runs/nn2/<best>/policy.json --mock 700001 --frame /tmp/v/frame.json --route /tmp/v/route.json --laps 3 --root /tmp/v
   python -m velocity real-compare /tmp/v/<timestamp>_policy
   ```
1. **VM**: install TMNF (Steam app 11020), TMLoader/ModLoader and TMInterface 2.1.x (Linesight's installation page links
   all three). Set the game to **windowed mode** in `TmForeverLauncher.exe`.
2. Copy `Python_Link.as` from Linesight (pinned commit above) to `%USERPROFILE%\Documents\TMInterface\Plugins\`.
3. Launch exactly as Linesight does, so the plugin gets its port at start-up:
   `"%LOCALAPPDATA%\TMLoader\TMLoader.exe" run TmForever "default" /configstring="set custom_port 8478"`
4. **Engine in the VM** (recommended): install Python 3.10+, copy this repo, `pip install -e .` and `pip install tminterface`.
   (Alternative: engine on the Mac, `python -m velocity relay --listen 0.0.0.0:8479 --target 127.0.0.1:8478` in the VM, and
   `--host <vm-ip> --port 8479` on every `real-*` command. `tminterface` must then be installed on the Mac.)
5. **Probe map**: in the TMNF editor build a flat map with >=150 m of straight road after the start. Start a race on it, then
   `python -m velocity real-probe --out runs/real/frame.json`. It accelerates 2 s, holds LEFT 1 s, and saves the frame only if
   the evidence is strong (forward-axis alignment >= 0.95, clear heading change). Keep `frame.json`.
6. **(Recommended) calibration** on a flat open map: `python -m velocity real-calibrate --out runs/real/calibration.json`.
   Look at `poorly_identified`. Then on the Mac: `python -m velocity learn2 --vehicle runs/real/calibration.json --wall-fric 0.3,0.9 --wall-e 0,0.3 --contact-w 4 --schedule cosine --out runs/nn2/calibrated`.
7. **Reference lap** on the target map (an easy map first: flat, no jumps, wide road): start a race, run
   `python -m velocity real-record --halfw <your estimate in m> --out runs/real/route.json` and drive one clean lap yourself.
8. **Policy laps**: `python -m velocity real-run runs/nn2/<best>/policy.json --route runs/real/route.json --laps 10 --label first`
   then `python -m velocity real-compare runs/real/<timestamp>_first`.

## What to send back
The whole `runs/real/<timestamp>_<label>/` folder (header.json, summary.json, lap_NNN.csv, sim_compare.json), `frame.json`,
`calibration.json` if made, and the console output (especially errors). From those I can tell which known unknown failed.

## Expected failure modes and what they look like
| symptom | likely cause |
|---|---|
| `No TMInterface Python_Link plugin listening` | plugin not loaded, game not launched with `custom_port`, wrong port, or engine outside the VM without the relay |
| probe: "car did not move" | inputs not applied (window focus? not in a race?) |
| probe: weak evidence | not enough straight road, or the car hit something |
| laps DNF early with constant steering one way | wrong frame (re-probe), or steering sign; check `left`/`right` columns in lap CSVs |
| laps finish but `real-compare` median errors are large | the surrogate's dynamics are off: calibrate, then retrain around the fitted vehicle |
| socket timeout | plugin's 2 s response timeout exceeded (relay over a slow network?) |
