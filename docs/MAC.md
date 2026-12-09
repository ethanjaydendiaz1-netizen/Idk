# Running Project Velocity on a Mac

**Honest status:** developed and tested on Linux. The engine is plain Python (NumPy + SciPy) and the portability issues I know of are fixed
(multiprocessing `spawn` start method, `__main__` guard, macOS memory units), but **I have never run it on a Mac**. Trackmania itself has no native macOS build.

## Engine (training, simulator, ML policy): native on macOS
```
./scripts/setup_mac.sh                 # needs Python 3.10+ (python.org or `brew install python`); creates .venv, installs, runs tests
source .venv/bin/activate
python -m velocity learn --out runs/my_policy        # learn a neural-network driver from scratch (minutes)
python -m velocity learn-eval runs/my_policy/policy.json
python -m velocity research runs/research --cycles 2 --workers 2
```
Apple silicon: NumPy/SciPy wheels are native arm64. Training is CPU/NumPy (batched); a PyTorch-MPS (Apple GPU) PPO/SAC port is **not implemented**.

## The game: no native Mac version
Players run it via **CrossOver (Wine)** or a **Parallels Windows VM** (AppleGamingWiki / CodeWeavers pages list both). Known tips from those pages: Trackmania 2020 under CrossOver needs shader quality High/Very high or textures break; TMNF under CrossOver needs Safe Mode unchecked.
Whether **TMInterface / Openplanet / a virtual gamepad** work under CrossOver is **unverified** (I found no confirmation). A Windows VM (or a separate Windows PC) is the safer host for those tools, but that is also unverified here.

## Update (2026-12-09): TMNF + Parallels route
You chose TMNF in a Windows VM. Linesight's `Python_Link.as` plugin listens on **127.0.0.1 inside the VM**, so the simplest setup is:
train on the Mac (`velocity learn2 ...`), copy `policy.json` into the VM, and run the `velocity real-*` commands **inside the VM**
(plain Python + NumPy + SciPy + `tminterface`). Alternatively run `velocity relay` in the VM and connect from the Mac.
Apple-silicon Parallels runs Windows 11 ARM; TMNF runs under x86 emulation there; TMInterface under that emulation is UNVERIFIED.
Full runbook: `docs/REAL_GAME.md`. The `TMInterfaceBridge` server below is the older, unverified JSON design and is not used by this route.

## Recommended architecture
```
Mac (host): Velocity engine + training  <--TCP-->  Windows VM / PC: Trackmania + TMInterface plugin (or Openplanet plugin)
```
`integration/tmi_bridge.py` is a TCP server (`TMInterfaceBridge(host="0.0.0.0", port=8478)`); the in-game plugin connects to the Mac's IP.
Training happens on the Mac in the simulator; the VM is only needed for calibration and validation, so VM time stays small.
Not done yet: the plugin side for either game, and map geometry import.

## Mac-specific notes
* `python -m velocity ...` is safe with parallel workers (macOS uses `spawn`; the CLI has the required `__main__` guard). If you write your own scripts, guard them with `if __name__ == "__main__":`.
* Rosetta (needed by CrossOver on Apple silicon) is reported by Macworld to be scheduled for retirement in a future macOS - check current status before relying on it.
