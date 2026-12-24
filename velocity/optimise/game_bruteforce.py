"""In-game input bruteforce for a DETERMINISTIC game with save/rewind (TMNF through TMInterface + Linesight's plugin).

The simulator version (segment_bruteforce.py) searches the surrogate physics. This one searches the REAL game:
  1. replay a finished lap's exact inputs (e.g. the best AI lap from `velocity real-run`) from the race start;
  2. for one checkpoint segment at a time, rewind the game to the segment's start state, mutate the inputs inside that
     segment, and replay the REST OF THE LAP;
  3. keep a change only if the whole lap finishes faster, by at least one game tick, AND the run looks physically
     plausible (the glitchless guard below).
Because TMNF is deterministic and TMInterface rewinds to an exact state, an accepted change is a real improvement of that
input sequence IN THE GAME. It is not a policy: it is one map's input file.

Glitchless guard (the project only accepts glitchless results):
  a candidate lap is REJECTED, and logged as "suspect", if at any step
  * the speed INCREASES faster than `max_accel` m/s^2 (default 60, about 6 g; losses are allowed, walls stop cars hard), or
  * the position jumps further than physically possible for the current speed (teleport or respawn), or
  * the car loses a checkpoint (the count goes down).
  This guard is conservative: a strong booster can trigger it, which only costs search opportunities. Suspect runs are
  never used. A human still reviews the final run before calling it glitchless.

Rules: offline / single-player only. The result is TOOL-ASSISTED (a TAS) and is never submitted to leaderboards.

Each evaluation plays the rest of the lap in the game. Speed it up with TMInterface's game speed (`speed`, as Linesight
does): the game waits for the engine at every step, so a higher speed cannot make decisions late.
"""
from __future__ import annotations
import json, math, os, time
from dataclasses import dataclass, field
import numpy as np
from ..interfaces import Controls
from .segment_bruteforce import _mutate


def controls_of(a) -> Controls:
    """Digital action (steer in {-1,0,1}, pedal in {-1,0,1}) -> Controls. +steer = left (the engine's convention)."""
    s, p = float(a[0]), float(a[1])
    return Controls(steer=s, gas=1.0 if p > 0.5 else 0.0, brake=1.0 if p < -0.5 else 0.0)


def actions_from_lap_csv(path: str) -> np.ndarray:
    """A `real-run` lap log -> (T, 2) digital actions, exactly as the engine commanded them."""
    a = np.genfromtxt(path, delimiter=",", names=True)
    steer = np.where(a["steer"] > 0.5, 1.0, np.where(a["steer"] < -0.5, -1.0, 0.0))
    pedal = np.where(a["brake"] > 0.5, -1.0, np.where(a["gas"] > 0.5, 1.0, 0.0))
    return np.stack([steer, pedal], 1)


def load_actions(path: str, period_ms: int = 20) -> np.ndarray:
    """Starting inputs from any of: a real-run lap_NNN.csv, a TMInterface input script (.txt), or inputs.npy."""
    if path.lower().endswith(".csv"):
        return actions_from_lap_csv(path)
    if path.lower().endswith(".npy"):
        return np.load(path)
    with open(path, encoding="utf-8") as f:
        return from_tminterface_script(f.read(), period_ms)


def _finish_time(tel) -> float:
    tf = tel.extra.get("t_finish")
    return float(tf) if tf is not None and np.isfinite(tf) else float(tel.t)


@dataclass
class GameBruteforceResult:
    start_time: float
    best_time: float
    accepted: list = field(default_factory=list)      # (segment, iteration, old, new)
    per_segment_gain: dict = field(default_factory=dict)
    evaluations: int = 0
    suspect_rejected: int = 0
    wall_s: float = 0.0
    environment: str = "?"
    actions: np.ndarray | None = None

    def to_dict(self):
        return {"start_time": self.start_time, "best_time": self.best_time, "gain_s": self.start_time - self.best_time,
                "accepted": self.accepted, "per_segment_gain": self.per_segment_gain, "evaluations": self.evaluations,
                "suspect_rejected": self.suspect_rejected, "wall_s": self.wall_s, "environment": self.environment,
                "category": "tool-assisted input optimisation (TAS): offline only, never submit to leaderboards",
                "glitchless_guard": "runs with unphysical acceleration, teleports or checkpoint loss were rejected; human review still required"}


class _Player:
    """Plays inputs through a game that has save_state()/load_state() and reports finish time, checkpoint ticks, suspect flag."""

    def __init__(self, game, dt: float, max_accel: float, max_lap_s: float):
        self.g, self.dt, self.max_accel, self.max_lap_s = game, dt, max_accel, max_lap_s

    def play(self, snap, A, start_tick, deadline=math.inf, save_at=()):
        """Rewind to `snap` (taken at `start_tick`), apply A[start_tick:], stop early once slower than `deadline`.
        Returns (finish time or inf, {tick: checkpoint count}, suspect, saved states {tick: state})."""
        tel = self.g.load_state(snap)
        saves, gates_at, suspect = {}, {}, False
        if start_tick in save_at:
            saves[start_tick] = snap
        g0 = tel.gates_passed or 0
        prev_p = np.asarray(tel.pos, float)[:2]
        prev_v = float(np.hypot(*tel.vel[:2])) if tel.vel is not None else None
        for t in range(start_tick, len(A)):
            tel = self.g.step(controls_of(A[t]))
            p = np.asarray(tel.pos, float)[:2]
            v = float(np.hypot(*tel.vel[:2])) if tel.vel is not None else None
            if v is not None and prev_v is not None and (v - prev_v) / self.dt > self.max_accel:   # only GAINS: wall hits brake hard legally
                suspect = True
            if np.hypot(*(p - prev_p)) > (max(v or 0.0, prev_v or 0.0) + 30.0) * self.dt * 2.0:
                suspect = True
            g = tel.gates_passed or 0
            if g < g0:
                suspect = True
            if g > g0:
                gates_at[t + 1] = g
                g0 = g
            prev_p, prev_v = p, v
            if suspect:
                return math.inf, gates_at, True, saves
            if tel.finished:
                return _finish_time(tel), gates_at, False, saves
            if tel.failed or tel.t > min(deadline, self.max_lap_s):
                return math.inf, gates_at, False, saves
            if t + 1 in save_at:
                saves[t + 1] = self.g.save_state()
        return math.inf, gates_at, False, saves


def game_bruteforce(game, actions, dt: float = 0.02, iters_per_segment: int = 60, max_len: int = 12, seed: int = 0,
                    max_accel: float = 60.0, max_lap_s: float = 180.0, pad_s: float = 5.0, min_gain_s: float = 0.0095,
                    log=print, checkpoint_path: str | None = None) -> GameBruteforceResult:
    """actions: (T, 2) digital inputs of a FINISHED lap from the race start. One evaluation = one rewind + replay.
    min_gain_s: smallest accepted gain (one 10 ms game tick, minus rounding), so float noise can never count as progress."""
    t_start = time.time()
    rng = np.random.default_rng(seed)
    A = np.array(actions, float)
    A = np.concatenate([A, np.repeat(A[-1:], int(round(pad_s / dt)), 0)])
    game.reset()
    s0 = game.save_state()
    pl = _Player(game, dt, max_accel, max_lap_s)
    t_best, gates_at, suspect, _ = pl.play(s0, A, 0)
    if suspect or not np.isfinite(t_best):
        raise ValueError("the given inputs do not finish the lap cleanly when replayed (desync or a suspect run): "
                         "record a fresh lap with real-run and use its lap_NNN.csv")
    env = getattr(game, "environment", "sim")
    res = GameBruteforceResult(t_best, t_best, environment=str(env))
    log(f"replayed the given lap: {t_best:.3f}s with {len(gates_at)} checkpoint crossings")
    seg_ticks = [0] + sorted(gates_at)
    for seg in range(len(seg_ticks) - 1):
        lo, hi = seg_ticks[seg], seg_ticks[seg + 1]
        _, _, _, saves = pl.play(s0, A, 0, save_at={lo})
        snap = saves.get(lo, s0)
        before = t_best
        for it in range(iters_per_segment):
            C = _mutate(rng, A, lo, hi, True, max_len)
            t, g_at, sus, _ = pl.play(snap, C, lo, deadline=t_best)
            res.evaluations += 1
            res.suspect_rejected += int(sus)
            if t < t_best - min_gain_s:
                res.accepted.append((seg, it, t_best, float(t)))
                A, t_best = C, float(t)
                log(f"  segment {seg} iteration {it}: {res.accepted[-1][2]:.3f}s -> {t_best:.3f}s")
        res.per_segment_gain[seg] = before - t_best
        log(f"segment {seg}/{len(seg_ticks) - 2}: {before:.3f}s -> {t_best:.3f}s ({res.evaluations} evaluations, "
            f"{res.suspect_rejected} suspect rejected)")
        _, g_new, _, _ = pl.play(s0, A, 0)                       # checkpoint ticks after this segment may have moved
        seg_ticks = [0] + sorted(g_new)
        if checkpoint_path:
            np.save(checkpoint_path, A)
    t_check, _, sus, _ = pl.play(s0, A, 0)                        # final confirmation replay from the race start
    if sus or abs(t_check - t_best) > 1e-6:
        raise RuntimeError(f"final replay gave {t_check:.3f}s (suspect={sus}) instead of {t_best:.3f}s: the game is not "
                           "replaying deterministically; nothing is claimed")
    res.best_time, res.wall_s = t_best, time.time() - t_start
    res.actions = A[: int(round(t_best / dt)) + 2]
    return res


def to_tminterface_script(actions, period_ms: int = 20) -> str:
    """Inputs -> a TMInterface input script ("<ms> press|rel <key>" lines, race time from 0) to load in TMInterface and
    save a replay. The syntax follows TMInterface's documented script format; it is NOT verified in this project:
    check the first lines against TMInterface's own exported scripts before relying on it."""
    keys = ("left", "right", "up", "down")
    state = dict.fromkeys(keys, False)
    lines = ["# Project Velocity optimised inputs - TOOL-ASSISTED (TAS): offline only, never submit to leaderboards"]
    for i, (s_, p_) in enumerate(np.asarray(actions)):
        want = {"left": s_ > 0.5, "right": s_ < -0.5, "up": p_ > 0.5, "down": p_ < -0.5}
        for k in keys:
            if want[k] != state[k]:
                lines.append(f"{i * period_ms} {'press' if want[k] else 'rel'} {k}")
                state[k] = want[k]
    end = len(actions) * period_ms
    lines += [f"{end} rel {k}" for k in keys if state[k]]
    return "\n".join(lines) + "\n"


def from_tminterface_script(text: str, period_ms: int = 20) -> np.ndarray:
    """A TMInterface input script ("<ms> press|rel <key>" and "<from>-<to> press <key>" lines) -> (T, 2) digital actions.
    Keys: up/down/left/right (also "accelerate"/"brake"/"steer left"-style aliases are NOT guessed: unknown lines are an error,
    so a misread script cannot silently become a different lap). Times are rounded down to the decision period."""
    alias = {"up": "up", "down": "down", "left": "left", "right": "right"}
    events = []                                      # (ms, key, pressed)
    for n, raw in enumerate(text.splitlines(), 1):
        line = raw.split("#", 1)[0].strip().lower()
        if not line:
            continue
        parts = line.split()
        if len(parts) != 3 or parts[1] not in ("press", "rel") or parts[2] not in alias:
            raise ValueError(f"line {n}: cannot read {raw!r} (expected '<ms> press|rel up|down|left|right')")
        t, act, key = parts
        if "-" in t:
            if act != "press":
                raise ValueError(f"line {n}: a time range needs 'press'")
            a_, b_ = (int(float(x)) for x in t.split("-", 1))
            events += [(a_, alias[key], True), (b_, alias[key], False)]
        else:
            events.append((int(float(t)), alias[key], act == "press"))
    if not events:
        raise ValueError("no inputs in the script")
    end = max(e[0] for e in events)
    T = end // period_ms + 1
    held = {k: np.zeros(T, bool) for k in ("up", "down", "left", "right")}
    state = dict.fromkeys(held, False)
    events.sort(key=lambda e: (e[0], not e[2]))
    i = 0
    for step in range(T):
        while i < len(events) and events[i][0] <= step * period_ms:
            state[events[i][1]] = events[i][2]; i += 1
        for k in held:
            held[k][step] = state[k]
    steer = np.where(held["left"] & ~held["right"], 1.0, np.where(held["right"] & ~held["left"], -1.0, 0.0))
    pedal = np.where(held["down"], -1.0, np.where(held["up"], 1.0, 0.0))
    return np.stack([steer, pedal], 1)


class OpenLoopController:
    """Replays fixed inputs through run_laps (same interface as a policy): `velocity real-replay`."""

    def __init__(self, actions):
        self.A, self.i = np.asarray(actions, float), 0

    def reset(self):
        self.i = 0

    def act(self, _state) -> Controls:
        a = self.A[min(self.i, len(self.A) - 1)] if self.i < len(self.A) else (0.0, 0.0)
        self.i += 1
        return controls_of(a)


def save_result(out_dir: str, res: GameBruteforceResult, header: dict, period_ms: int = 20):
    os.makedirs(out_dir, exist_ok=True)
    np.save(os.path.join(out_dir, "inputs.npy"), res.actions)
    with open(os.path.join(out_dir, "inputs.txt"), "w", encoding="utf-8") as f:   # human-readable, one line per 20 ms step
        f.write("# step steer(+1=left) pedal(+1=gas,-1=brake)  - TOOL-ASSISTED, offline only, never submit\n")
        for i, (s, p) in enumerate(res.actions):
            f.write(f"{i} {int(s)} {int(p)}\n")
    with open(os.path.join(out_dir, "tminterface_inputs.txt"), "w", encoding="utf-8") as f:
        f.write(to_tminterface_script(res.actions, period_ms))
    json.dump({**header, **res.to_dict()}, open(os.path.join(out_dir, "result.json"), "w", encoding="utf-8"), indent=1, default=str)
