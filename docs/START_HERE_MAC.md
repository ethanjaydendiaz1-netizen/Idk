# Start here: Project Velocity on a Mac, step by step

## What this project is (and is not)
* It is **not an HTML file or a website**. It is a **Python program** (a folder of `.py` files) that you run from the
  **Terminal** with commands like `python -m velocity ...`. It trains a neural-network driver in a built-in simulator and
  can drive TrackMania Nations Forever (TMNF) through TMInterface.
* **Honest status:** the simulator side works and is tested. **Nothing has been run on the real game yet.** Your first
  real-game run is the milestone; the steps below get you there and the logs it writes tell us what went wrong if it fails.
* Rules built into the engine: offline / single-player only, never submit engine-driven runs to leaderboards, nothing touches
  game memory or anti-cheat. TMInterface itself blocks such runs from counting (per its own docs).

## Step 1: find out what Mac you have (30 seconds)
Click the **Apple menu ()** in the top-left corner of the screen -> **About This Mac**. The window shows:
* **Chip: Apple M1 / M2 / M3 / M4 ...** -> you have an **Apple-silicon Mac** (most Macs from late 2020 on).
* **Processor: Intel ...** -> you have an **Intel Mac**.
* **macOS** followed by a name and version number (e.g. "Sequoia 15.x") -> that is your operating system. Mac computers run
  macOS; Windows has to run inside a virtual machine (VM).

## Step 2: get Windows in a virtual machine
| your Mac | recommended | notes |
|---|---|---|
| **Apple silicon (M1-M4)** | **Parallels Desktop** (paid, free trial) or **VMware Fusion Pro** (free for personal use) | These run **Windows 11 for ARM**. Parallels downloads and installs Windows for you; Fusion has a "Get Windows from Microsoft" option. TMNF is an x86 game and runs through Windows' built-in x86 emulation. **Whether TMInterface works under that emulation is UNVERIFIED** - this is the biggest risk. |
| **Intel** | Parallels, VMware Fusion, or VirtualBox with normal **x86 Windows 10/11** | No emulation needed, so TMInterface is more likely to work. |

How (Parallels, Apple silicon): install Parallels Desktop from parallels.com -> it offers "Get Windows 11 from Microsoft" ->
follow the wizard (it downloads Windows 11 ARM) -> sign in / skip -> done. Give the VM at least 4 CPU cores and 8 GB RAM if
your Mac has 16 GB or more.
How (VMware Fusion Pro, free): download from Broadcom's site (free account needed, choose the personal-use licence) ->
New VM -> "Get Windows from Microsoft" -> follow the wizard.
Windows itself needs a licence key for long-term use; check Microsoft's current terms.

**If TMInterface does not work in an ARM VM**, the fallback is a separate Windows PC; the engine can stay on the Mac and talk
to it over the network (`velocity relay`, see REAL_GAME.md step 4).

## Step 3: inside Windows, install the game and the tools
1. **TrackMania Nations Forever** (free): install Steam in Windows and install TMNF (Steam app 11020).
2. **TMLoader / ModLoader** and **TMInterface 2.1.x**: download links are on Linesight's installation page
   (linesight-rl.github.io/linesight -> Installation) and TMInterface's page (donadigo.com/tminterface).
3. Run `TmForeverLauncher.exe` in the game folder once and set **windowed mode**.
4. Copy Linesight's plugin file `Python_Link.as` (from github.com/pb4git/linesight, folder `trackmania_rl/tmi_interaction/`)
   into `Documents\TMInterface\Plugins\` in Windows.
5. **Python** for Windows from python.org (3.10 or newer). In the installer, tick **"Add python.exe to PATH"**.

## Step 4: put Project Velocity inside the VM
Easiest with Parallels: your Mac folders are visible inside Windows (shared folders). Copy the project folder to
`C:\velocity`. Then open **Command Prompt** in Windows:
```
cd C:\velocity
python -m pip install -e .
python -m pip install tminterface
python -m pytest -q            (optional: should say all tests passed)
```

## Step 5: launch the game with the plugin port
In Command Prompt:
```
"%LOCALAPPDATA%\TMLoader\TMLoader.exe" run TmForever "default" /configstring="set custom_port 8478"
```
(If TMLoader is installed elsewhere, use that path.)

## Step 6: load a map and let the engine drive
Start with an **easy map**: flat, wide road, no jumps (e.g. build one in the editor, or an easy official A-series map).
Load the map in TMNF (Solo -> pick the map, or `map <path>` in the TMInterface console), start the race, then in Command Prompt:
```
python -m velocity real-probe --out runs\real\frame.json                (on a map with a long straight: measures the axes)
python -m velocity real-record --halfw 8 --out runs\real\route.json     (then YOU drive one clean lap: this is the route)
python -m velocity real-run runs\nn2\digitalC_s0\policy.json --route runs\real\route.json --laps 10 --label first
python -m velocity real-compare runs\real\<the new folder>_first
```
`real-run` drives 10 laps through TMInterface and writes everything to `runs\real\<time>_first\`. Then look for speed
anomalies (possible map imperfections that give speed):
```
python -m velocity speed-anomalies runs\real\<the new folder>_first --route runs\real\route.json
```

## Step 7: send the results back
Zip the `runs\real\` folder and send it, together with anything the Command Prompt printed (especially errors). Details on
what each failure looks like: `docs/REAL_GAME.md`.

## Training on the Mac itself (optional, no game needed)
Open the **Terminal** app on the Mac, go to the project folder and run:
```
./scripts/setup_mac.sh
source .venv/bin/activate
python -m velocity learn2 --mode digital --popsize 192 --reverse 8 --recover --out runs/nn2/my_policy
```
This trains in the simulator (about an hour on a recent Mac) and writes `runs/nn2/my_policy/policy.json`, which you copy into
the VM for step 6.
