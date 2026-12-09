"""TMNF backend (Linesight protocol) against a MOCK of the plugin. Passing says the client is consistent with our reading of
Python_Link.as and that the pipeline works; it says nothing about the real game (never run against it)."""
import json, os, socket, struct, tempfile, threading
import numpy as np, pytest
from velocity.interfaces import Controls
from velocity.sim import tracks
from velocity.sim.procedural import random_track_v2
from velocity.integration.base import IntegrationUnavailable
from velocity.integration.tmnf_linesight import Msg, LinesightTMIClient, TMNFGame, GameFrame, probe_frame, tminterface_state_parser
from velocity.integration.mock_linesight import MockLinesightPlugin, mock_state_parser
from velocity.integration.real_run import RunLogger, run_laps, run_header, record_reference, save_route, load_route, load_lap_logs, compare_to_sim, relay

ROOT = os.path.dirname(os.path.dirname(__file__))


def _game(world, **kw):
    m = MockLinesightPlugin(world, **{k: v for k, v in kw.items() if k in ("mirror", "forward_col")}); m.start()
    g = TMNFGame(LinesightTMIClient(m.port), parser=mock_state_parser, environment="mock")
    return m, g


def test_message_codes_match_linesight_plugin_enum_order():
    names = ["SCRunStepSync", "SCCheckpointCountChangedSync", "SCLapCountChangedSync", "SCRequestedFrameSync", "SCOnConnectSync", "CSetSpeed",
             "CRewindToState", "CRewindToCurrentState", "CGetSimulationState", "CSetInputState", "CGiveUp", "CPreventSimulationFinish", "CShutdown",
             "CExecuteCommand", "CSetTimeout", "CRaceFinished", "CRequestFrame", "CResetCamera", "CSetOnStepPeriod", "CUnrequestFrame",
             "CToggleInterface", "CIsInMenus", "CGetInputs"]                      # Python_Link.as, enum MessageType (values start at 1)
    assert [m.value for m in Msg] == list(range(1, 24)) and len(names) == len(Msg)
    norm = lambda s: s.replace("_", "").lower()
    assert all(norm(m.name) == norm(n) for m, n in zip(Msg, names))


def test_wire_format_bytes():
    a, b = socket.socketpair()
    c = LinesightTMIClient(0); c.sock = a
    c.set_input_state(True, False, True, False); c.set_on_step_period(20); c.execute_command("map x"); c.set_speed(0.5)
    a.close()
    data = b""
    while True:
        d = b.recv(4096)
        if not d:
            break
        data += d
    exp = struct.pack("<iBBBB", 10, 1, 0, 1, 0) + struct.pack("<ii", 19, 20) + struct.pack("<ii", 14, 5) + b"map x" + struct.pack("<if", 6, 0.5)
    assert data == exp


@pytest.mark.parametrize("mirror,col,expect", [(True, 2, "col2"), (False, 0, "col0")])
def test_probe_measures_the_frame_instead_of_assuming_it(mirror, col, expect):
    m, g = _game(tracks.get("proving_ground"), mirror=mirror, forward_col=col)
    fr = probe_frame(g, log=lambda s: None)
    assert fr.probed and fr.mirror == mirror and fr.forward == expect and fr.evidence["environment"] == "mock"
    p = os.path.join(tempfile.mkdtemp(), "frame.json"); fr.save(p)
    assert GameFrame.load(p).forward == expect
    tel = g.reset()
    tel = g.step(Controls(1.0, 1.0, 0.0))
    for _ in range(60):
        tel = g.step(Controls(1.0, 1.0, 0.0))
    assert tel.heading > 0.05                                      # with the probed frame, LEFT (steer>0) is counter-clockwise like the simulator
    g.close(); m.join(5); assert m.error is None


def test_reset_uses_give_up_once_then_repeatable_rewinds_and_finish_uses_the_game_timer():
    m, g = _game(tracks.get("proving_ground"))
    g.frame = GameFrame(mirror=True, forward="col2", probed=True)
    starts, times = [], []
    for lap in range(3):
        tel = g.reset(); starts.append(tel.pos[:2].copy())
        assert tel.t == 0.0 and not tel.finished
        while not tel.finished:
            tel = g.step(Controls(0.0, 1.0, 0.0))
        times.append(tel.extra["t_finish"])
    assert m.n_give_up == 1 and m.n_rewind == 2 and "set autorewind false" in m.commands
    assert np.allclose(starts, starts[0]) and len(set(times)) == 1 and 15 < times[0] < 40        # deterministic straight-line run
    assert tel.gates_passed == 1 and tel.extra["keys"] == {"left": False, "right": False, "accelerate": True, "brake": False}
    g.close(); m.join(5); assert m.error is None


def test_logged_laps_reference_recording_relay_and_sim_comparison():
    w = tracks.get("proving_ground")
    m = MockLinesightPlugin(w); m.start()
    port = socket.socket(); port.bind(("127.0.0.1", 0)); lp = port.getsockname()[1]; port.close()
    th = threading.Thread(target=relay, args=("127.0.0.1", lp, "127.0.0.1", m.port), kwargs={"once": True, "log": lambda s: None}, daemon=True); th.start()
    import time; time.sleep(0.3)
    g = TMNFGame(LinesightTMIClient(lp), parser=mock_state_parser, environment="mock")     # through the relay, like Mac -> VM
    g.frame = GameFrame(mirror=True, forward="col2", probed=True)

    class Straight:
        idx = None
        def reset(self): pass
        def act(self, st): return Controls(0.0, 1.0, 0.0)
    root = tempfile.mkdtemp()
    lg = RunLogger(root, "mock", run_header(g))
    res = run_laps(g, Straight(), laps=2, logger=lg, log=lambda s: None)
    assert all(r["finished"] for r in res)
    h = json.load(open(os.path.join(lg.dir, "header.json")))
    assert h["environment"] == "mock" and h["run_category"] == "offline_simulation" and not h["backend_verified"]
    logs = load_lap_logs(lg.dir)
    assert len(logs) == 2 and logs[0]["accelerate"].min() == 1
    route, info = record_reference(g, halfw=10.0, controller=Straight())
    tel = g.reset(); x0 = tel.pos[0]
    m.inputs = (False, False, True, False)                       # a "human" holds accelerate; the engine only observes
    for _ in range(100):
        tel = g.step_passive()
    assert tel.pos[0] - x0 > 20 and tel.extra["keys"]["accelerate"] is None and m.inputs == (False, False, True, False)
    assert info["environment"] == "mock" and 1150 < route.length < 1300
    p = os.path.join(root, "route.json"); save_route(p, route); assert np.allclose(load_route(p).pts, route.pts)
    cmp = compare_to_sim(logs, dt=0.02, H=10, fit_generations=4)
    assert cmp["windows"] > 20 and cmp["default_params_mean_abs_err_at_horizon"]["u_mps"] < 1.0      # mock IS the simulator
    g.close(); m.join(5); assert m.error is None


def test_without_game_or_parser_the_backend_fails_loudly():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); free = s.getsockname()[1]; s.close()
    g = TMNFGame(LinesightTMIClient(free, timeout_s=0.5), parser=mock_state_parser)
    g.c.connect = lambda retry_s=0.0, _c=g.c: LinesightTMIClient.connect(_c, retry_s=0.0)
    with pytest.raises(IntegrationUnavailable):
        g.reset()
    try:
        import tminterface  # noqa: F401
    except ImportError:
        with pytest.raises(IntegrationUnavailable):
            tminterface_state_parser(b"\x00" * 16)
    with pytest.raises(ValueError):
        TMNFGame(LinesightTMIClient(free), action_period_ms=15)


def test_a_stuck_car_is_stopped_by_the_policy_agnostic_stall_check():
    m, g = _game(tracks.get("proving_ground"))
    g.frame = GameFrame(mirror=True, forward="col2", probed=True)

    class Idle:
        def reset(self): pass
        def act(self, st): return Controls(0.0, 0.0, 0.0)
    res = run_laps(g, Idle(), laps=1, stall_s=2.0, log=lambda s: None)
    assert res[0]["stalled"] and not res[0]["finished"] and res[0]["last_t"] < 3.0
    g.close(); m.join(5); assert m.error is None
