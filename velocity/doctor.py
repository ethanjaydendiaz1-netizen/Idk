"""`velocity doctor`: checks a machine before the first real-game run and says what is missing, in plain words.

It only READS: it imports packages, loads the default policies, and tries a TCP connection to the game plugins' ports
on 127.0.0.1 (that connection is closed again at once; nothing is sent). It never starts or touches the game.
"""
from __future__ import annotations
import importlib, os, platform, socket, sys

OK, WARN, FAIL = "OK  ", "WARN", "FAIL"
PORTS = {"tmnf": 8478, "tm2020": 9000}


def _port_open(port: int, host: str = "127.0.0.1", timeout: float = 0.5) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def checks(root: str | None = None, probe_ports: bool = True) -> list[tuple[str, str, str]]:
    """Returns (status, check, advice) rows."""
    root = root or os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    rows = []
    v = sys.version_info
    rows.append((OK if v >= (3, 10) else FAIL, f"Python {v.major}.{v.minor}.{v.micro}",
                 "" if v >= (3, 10) else "install Python 3.10 or newer from python.org (tick 'Add python.exe to PATH')"))
    win = sys.platform.startswith("win")
    rows.append((OK, f"OS: {platform.system()} {platform.release()} ({platform.machine()})",
                 "" if win else "the real-game commands need the game on the same machine; on Windows that is this laptop"))
    for mod in ("numpy", "scipy"):
        try:
            m = importlib.import_module(mod)
            rows.append((OK, f"{mod} {getattr(m, '__version__', '?')}", ""))
        except ImportError:
            rows.append((FAIL, f"{mod} missing", "run the setup script again (scripts\\setup_windows.bat)"))
    from .learning import hardware
    t = hardware.auto_tier()
    rows.append((OK, f"CPU cores: {hardware.cores()} -> training preset '{t.key}' (population {t.popsize}, {t.workers} workers)",
                 "train with: velocity learn2 --pc auto ..."))
    for name, pkg, why in (("TMNF", "tminterface", "pip install tminterface  (reads the car state from TMInterface; GPL-3, installed by you)"),
                           ("TM2020", "vgamepad", "pip install vgamepad  (virtual Xbox pad; its installer adds the ViGEmBus driver)")):
        try:
            importlib.import_module(pkg)
            rows.append((OK, f"{name}: python package '{pkg}' installed", ""))
        except Exception:                                   # vgamepad raises non-ImportError off Windows / without ViGEmBus
            rows.append((WARN, f"{name}: python package '{pkg}' not usable", why + ("" if win else "  [Windows only]")))
    from .editions import EDITIONS
    from .learning.nn2 import load_any_policy
    for key, ed in EDITIONS.items():
        p = os.path.join(root, ed.policy)
        try:
            pol = load_any_policy(p)
            rows.append((OK, f"{key}: default policy loads ({os.path.relpath(p, root)}, {pol['spec'].n_params} weights)", ""))
        except Exception as e:                              # noqa: BLE001 - report any load problem as advice
            rows.append((FAIL, f"{key}: default policy does not load ({ed.policy})", f"{type(e).__name__}: {e}"))
    if probe_ports:
        for key, port in PORTS.items():
            up = _port_open(port)
            how = ("TMNF: start the game with TMLoader and /configstring=\"set custom_port 8478\", Python_Link.as in "
                   "Documents\\TMInterface\\Plugins" if key == "tmnf" else
                   "TM2020: start the game, Openplanet loaded, plugin 'TMRL grab data' enabled (F3 -> Openplanet -> Plugins)")
            rows.append((OK if up else WARN, f"{key}: game plugin listening on 127.0.0.1:{port}" if up else
                         f"{key}: nothing listening on 127.0.0.1:{port}", "" if up else how + " (only needed for real-* commands)"))
    return rows


def report(rows) -> str:
    out = [f"[{s}] {c}" + (f"\n        -> {a}" if a else "") for s, c, a in rows]
    n_fail = sum(s == FAIL for s, _, _ in rows)
    n_warn = sum(s == WARN for s, _, _ in rows)
    out.append("")
    out.append("Ready for training." if n_fail == 0 else f"{n_fail} problem(s) to fix before anything works.")
    if n_fail == 0 and n_warn:
        out.append(f"{n_warn} warning(s): only matter for the game you have not set up yet.")
    return "\n".join(out)
