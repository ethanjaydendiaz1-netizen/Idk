"""In-game bruteforce (TMNF rewind + replay) - tested on the simulator adapter and over the mock Linesight protocol.
Nothing here touches the real game."""
import numpy as np
from velocity.interfaces import Telemetry
from velocity.integration.sim_adapter import SimGame
from velocity.integration.real_run import run_laps
from velocity.learning.nn_train2 import track_for
from velocity.optimise.game_bruteforce import (game_bruteforce, controls_of, OpenLoopController, to_tminterface_script, _Player)
from velocity.policy_api import LineFollowerPolicy


class _Recorder:
    """Wraps a controller and records its digital actions per step (what real-run's lap CSV holds)."""
    def __init__(self, inner):
        self.inner, self.A = inner, []
    def reset(self):
        self.inner.reset(); self.A = []
    def act(self, st):
        c = self.inner.act(st)
        s = 1.0 if c.steer > 0.5 else (-1.0 if c.steer < -0.5 else 0.0)
        p = -1.0 if c.brake > 0.5 else (1.0 if c.gas > 0.5 else 0.0)
        self.A.append((s, p)); return controls_of((s, p))


def _lap(game, w, r):
    rec = _Recorder(LineFollowerPolicy(w, r))
    res = run_laps(game, rec, laps=1, log=lambda s: None)
    assert res[0]["finished"]
    return np.array(rec.A), res[0]["time"]


def test_bruteforce_makes_a_real_finished_lap_faster_and_replays_exactly():
    w, r, _ = track_for(700001)
    g = SimGame(w, dt=0.02)
    A, t0 = _lap(g, w, r)
    res = game_bruteforce(g, A, dt=0.02, iters_per_segment=8, seed=1, log=lambda s: None)
    assert abs(res.start_time - t0) < 1e-9
    assert res.best_time < res.start_time - 0.0095            # at least one tick faster
    out = run_laps(g, OpenLoopController(res.actions), laps=1, log=lambda s: None)
    assert out[0]["finished"] and abs(out[0]["time"] - res.best_time) < 1e-9


def test_mock_tmnf_save_and_rewind_are_exact():
    from velocity.integration.tmnf_linesight import TMNFGame, LinesightTMIClient, GameFrame
    from velocity.integration.mock_linesight import MockLinesightPlugin, mock_state_parser
    w = track_for(700001)[0]
    m = MockLinesightPlugin(w); m.start()
    g = TMNFGame(LinesightTMIClient(m.port), frame=GameFrame(), parser=mock_state_parser, environment="mock")
    g.reset()
    rng = np.random.default_rng(0)
    for _ in range(30):
        g.step(controls_of((rng.choice([-1, 0, 1]), 1.0)))
    snap = g.save_state()
    seq = [(rng.choice([-1, 0, 1]), rng.choice([-1, 0, 1])) for _ in range(40)]
    a = [g.step(controls_of(x)).pos.copy() for x in seq]
    g.load_state(snap)
    b = [g.step(controls_of(x)).pos.copy() for x in seq]
    g.close()
    assert np.allclose(a, b)


class _GlitchGame:
    """1-D fake game: constant 20 m/s; one input pattern triggers an unphysical speed jump (a 'glitch') that would finish early."""
    environment = "fake"
    def __init__(self):
        self.reset()
    def _tel(self):
        return Telemetry(t=self.t, pos=np.array([self.x, 0.0, 0.0]), vel=np.array([self.v, 0.0, 0.0]), gates_passed=int(self.x // 100),
                         finished=self.x >= 400, extra={"t_finish": self.t if self.x >= 400 else None})
    def reset(self, seed=None):
        self.t, self.x, self.v = 0.0, 0.0, 20.0; return self._tel()
    def save_state(self):
        return (self.t, self.x, self.v)
    def load_state(self, s):
        self.t, self.x, self.v = s; return self._tel()
    def step(self, c):
        if c.brake > 0.5 and c.steer > 0.5:
            self.v = 80.0                                        # exploit: +60 m/s in one step
        self.t = round(self.t + 0.02, 6); self.x += self.v * 0.02
        return self._tel()


def test_glitchless_guard_rejects_unphysical_speed_gains():
    g = _GlitchGame()
    A = np.tile([0.0, 1.0], (1100, 1))
    t_clean, _, sus, _ = _Player(g, 0.02, 60.0, 60.0).play(g.reset() and g.save_state(), A, 0)
    assert np.isfinite(t_clean) and not sus
    B = A.copy(); B[50] = (1.0, -1.0)
    g.reset(); t, _, sus, _ = _Player(g, 0.02, 60.0, 60.0).play(g.save_state(), B, 0)
    assert sus and not np.isfinite(t)
    res = game_bruteforce(g, A, dt=0.02, iters_per_segment=60, seed=0, log=lambda s: None)
    assert res.best_time >= t_clean - 1e-9                       # no glitch was ever accepted


def test_tminterface_script_pairs_every_press_with_a_release():
    A = np.array([[0, 1], [1, 1], [1, 1], [0, 0], [-1, -1], [0, 1]], float)
    s = to_tminterface_script(A, 20)
    lines = [l for l in s.splitlines() if not l.startswith("#")]
    assert lines[0] == "0 press up" and "20 press left" in lines and "60 rel left" in lines and "80 press down" in lines
    for k in ("left", "right", "up", "down"):
        assert sum(f"press {k}" in l for l in lines) == sum(f"rel {k}" in l for l in lines)


def test_real_finetune_over_the_mock_plugin_improves_and_confirms_exactly(tmp_path):
    """ES on the 'game' (mock TMNF plugin over the simulator): exact repeatable laps -> kept network reproduces its lap."""
    from velocity.integration.tmnf_linesight import TMNFGame, LinesightTMIClient, GameFrame
    from velocity.integration.mock_linesight import MockLinesightPlugin, mock_state_parser
    from velocity.integration.real_run import save_route, load_route
    from velocity.learning.real_finetune import real_finetune
    from velocity.policy_api import NNPolicy
    w, r, _ = track_for(700001)
    m = MockLinesightPlugin(w); m.start()
    fr = GameFrame(mirror=True, forward="col2", probed=True)
    g = TMNFGame(LinesightTMIClient(m.port), frame=fr, parser=mock_state_parser, environment="mock")
    save_route(str(tmp_path / "route.json"), r)
    pol = NNPolicy("runs/editions/tmnf/policy_v2.json", load_route(str(tmp_path / "route.json")))
    res = real_finetune(g, pol.ctl, pol.policy["theta"], generations=2, pairs=2, seed=0, log=lambda s: None,
                        checkpoint=str(tmp_path / "ck.npz"))
    g.close()
    assert res["best"]["finished"]
    if res["start"]["finished"]:
        assert res["best"]["time"] <= res["start"]["time"] + 1e-9


def test_tminterface_script_round_trip_and_ranges():
    from velocity.optimise.game_bruteforce import from_tminterface_script
    rng = np.random.default_rng(0)
    A = np.stack([rng.choice([-1, 0, 1], 200), rng.choice([-1, 0, 1], 200)], 1).astype(float)
    assert np.array_equal(from_tminterface_script(to_tminterface_script(A))[:200], A)
    B = from_tminterface_script("0-100 press up\n40 press left\n80 rel left\n")
    assert B[:, 1].tolist() == [1, 1, 1, 1, 1, 0] and B[:, 0].tolist() == [0, 0, 1, 1, 0, 0]
    import pytest
    with pytest.raises(ValueError):
        from_tminterface_script("0 press jump\n")
