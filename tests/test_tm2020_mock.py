import struct
import numpy as np
import pytest

from velocity.integration.tm2020_grabdata import (TM2020Game, GrabDataClient, parse_frame, pack_frame, FRAME_BYTES, FIELDS,
                                                  probe_frame_tm2020)
from velocity.integration.mock_grabdata import MockGrabDataPlugin, MockPad, ScaledClock
from velocity.integration.tmnf_linesight import GameFrame
from velocity.integration.base import IntegrationUnavailable
from velocity.interfaces import Controls


def test_frame_layout_matches_plugin_source():
    assert FRAME_BYTES == 44 and len(FIELDS) == 11
    raw = struct.pack("<11f", *range(11))
    d = parse_frame(raw)
    assert d["speed"] == 0 and d["x"] == 2 and d["y"] == 3 and d["z"] == 4 and d["finish"] == 8 and d["rpm"] == 10
    assert pack_frame(d) == raw


def _setup(track="tech", scale=4.0, mirror_known=True):
    from velocity.learning.nn_train2 import track_for
    w, r, _ = track_for(track)
    clock, pad = ScaledClock(scale), MockPad()
    m = MockGrabDataPlugin(w, pad, clock); m.start()
    psi0 = float(np.arctan2(*(r.pts[1] - r.pts[0])[::-1]))
    g = TM2020Game(GrabDataClient(port=m.port, clock=clock), pad=pad, frame=GameFrame(mirror=True, probed=True) if mirror_known else None,
                   environment="mock", initial_heading=psi0, max_race_s=90.0)
    return w, r, m, g


def test_line_follower_finishes_a_lap_on_mock_tm2020():
    from velocity.integration.real_run import run_laps
    from velocity.policy_api import LineFollowerPolicy
    w, r, m, g = _setup()
    try:
        res = run_laps(g, LineFollowerPolicy(w, r), laps=1, log=lambda s: None)
    finally:
        m.stop = True; g.close()
    assert m.error is None
    assert res[0]["finished"], res[0]
    true_t = m.finish_time
    # wall-clock lap estimate (GO = first motion under held gas) vs the mock's own clock: frame + scheduling jitter
    assert abs(res[0]["time"] - true_t) < 0.25, (res[0]["time"], true_t)


def test_probe_finds_mirror_on_mock():
    w, r, m, g = _setup("proving_ground", mirror_known=False)
    try:
        fr = probe_frame_tm2020(g)
    finally:
        m.stop = True; g.close()
    assert fr.probed and fr.mirror is True, fr.evidence


def test_no_plugin_fails_loudly():
    import socket
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    g = TM2020Game(GrabDataClient(port=port), pad=MockPad())
    with pytest.raises(IntegrationUnavailable):
        g.c.connect(retry_s=0.0)


def test_passive_record_never_touches_the_pad():
    """A 'human' (here: a second pad writer) drives; the engine only observes and starts the clock at first motion."""
    import threading, time
    from velocity.integration.real_run import record_reference
    from velocity.integration.mock_grabdata import MockPad
    w, r, m, g = _setup("proving_ground")
    human = m.pad
    g._pad = MockPad()                     # the engine's own pad is disconnected from the mock: any use would do nothing
    g.passive = True
    stop = threading.Event()

    def drive():
        time.sleep(0.3)
        while not stop.is_set():
            human.apply(0.0, 1.0, 0.0); time.sleep(0.01)
    th = threading.Thread(target=drive, daemon=True); th.start()
    try:
        g.c.connect(); g.connected = True
        tel = g.reset()
        assert tel.extra["go_source"].startswith("first motion")
        for _ in range(40):
            tel = g.step_passive()
        assert tel.pos[0] - r.pts[0][0] > 5 or abs(tel.pos[1] - r.pts[0][1]) > 5
        assert g._pad.taps == [] and g._pad.gas == 0.0
    finally:
        stop.set(); m.stop = True; g.close()
