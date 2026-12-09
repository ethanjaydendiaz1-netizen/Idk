import json, socket, threading
import numpy as np, pytest
from velocity.interfaces import Controls
from velocity.integration.tmi_bridge import TMInterfaceBridge
from velocity.integration.openplanet_adapter import OpenplanetAdapter
from velocity.integration.base import IntegrationUnavailable, render_report, capability_matrix
from velocity.tricks.catalog import CATALOG, RESEARCH_GAPS, hypotheses_for_kb
from velocity.knowledge.kb import KnowledgeBase
from velocity.control.mpc import drive
from velocity.sim import tracks
from velocity.sim.vehicle import VehicleParams
from velocity.track.route import Route


def test_bridge_protocol_against_mock_plugin():
    b = TMInterfaceBridge(port=0); port = b.listen(5)
    def plugin():
        s = socket.create_connection(("127.0.0.1", port)); f = s.makefile("rw")
        f.write(json.dumps({"t": 0.0, "pos": [0, 0, 0], "vel": [0, 0, 0], "heading": 0.0}) + "\n"); f.flush()
        for i in range(3):
            c = json.loads(f.readline())
            f.write(json.dumps({"t": 0.01 * (i + 1), "pos": [c["gas"], 0, 0], "vel": [c["gas"], 0, 0], "heading": 0.0, "finished": i == 2}) + "\n"); f.flush()
        s.close()
    th = threading.Thread(target=plugin); th.start(); b.accept()
    tel = b.reset(); assert tel.t == 0.0
    for _ in range(3):
        tel = b.step(Controls(0.0, 0.7, 0.0))
    assert tel.finished and abs(tel.pos[0] - 0.7) < 1e-9
    th.join(); b.close()


def test_openplanet_adapter_fails_loudly_without_a_game():
    with pytest.raises(IntegrationUnavailable):
        OpenplanetAdapter(port=1).reset()


def test_only_the_simulator_is_marked_verified():
    caps = capability_matrix()
    assert [c.verified for c in caps].count(True) == 1 and "UNVERIFIED" in render_report().upper()


def test_trick_catalogue_is_unverified_and_seeds_kb_as_hypotheses():
    kb = KnowledgeBase(); ids = hypotheses_for_kb(kb)
    assert len(ids) == len(CATALOG) >= 10 and RESEARCH_GAPS
    assert all(e["status"] == "hypothesis" and e["environment"] == "real_game" for e in kb.find(kind="exploit"))
    assert all(t.sim_support in ("modelled", "partial", "none") and t.evidence for t in CATALOG)


def test_mpc_makes_progress_without_falling():
    w = tracks.get("tech")
    prog, fin, t, fell = drive(w, Route.intended(w), VehicleParams(), seconds=4.0)
    assert prog > 90 and not fell
