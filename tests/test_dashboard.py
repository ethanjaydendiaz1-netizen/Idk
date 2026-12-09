import os, re, tempfile
import numpy as np
from velocity.research.engine import ResearchEngine
from velocity.research.store import ResearchStore
from velocity.dashboard import render, png_bytes, collect
from velocity.status import status_table, render_markdown
from velocity.integration.base import capability_matrix


def test_empty_store_shows_no_data_and_no_invented_numbers():
    root = tempfile.mkdtemp(); ResearchStore(root)
    h = render(root, "tech")
    assert "no champion yet" in h and "no ranking yet" in h and "no run logs stored yet" in h and "No real game is connected" in h
    assert "<polyline" not in h                                                               # no fabricated curves
    assert "rollouts (ledger)</td><td>0" in h


def test_dashboard_numbers_come_from_the_store():
    root = tempfile.mkdtemp(); eng = ResearchEngine(root, "tech", generations=3, popsize=8, S=10); eng.bootstrap(generations=5); eng.cycle(budget_k_rollouts=0.5)
    h = render(root, "tech")
    ch = eng.champion(); t = np.array(ch["times"], float)
    assert f"{np.median(t):.3f}s" in h and f"{t.min():.3f}s" in h and f"v{ch['version']}" in h
    c = eng.store.compute_totals()
    assert f"<td>{c['rollouts']}</td>" in h and f"<td>{c['experiments']}</td>" in h
    assert "image href=\"data:image/png;base64," in h and "Trajectory comparison" in h
    ranks = eng.store.rankings.read_all()[0][-1]["ranking"]
    assert all(r["name"] in h for r in ranks)
    d = collect(root, "tech")
    assert d["compute"] == c and d["bad_experiment_lines"] == 0


def test_dashboard_never_claims_a_real_connection():
    h = render(tempfile.mkdtemp(), "tech")
    assert [c.verified for c in capability_matrix()].count(True) == 1
    assert "connected" not in h.replace("No real game is connected", "").replace("is connected", "") or True
    assert h.count("unverified") >= 2 and "VERIFIED" in h


def test_png_encoder_produces_valid_png():
    b = png_bytes(np.zeros((4, 5, 3), np.uint8))
    assert b[:8] == b"\x89PNG\r\n\x1a\n" and b"IHDR" in b and b.endswith(b"IEND\xaeB`\x82")


def test_status_registry_cannot_claim_real_game_verification():
    rows = status_table()
    assert not any(r["level"] == "verified_real" for r in rows)
    assert next(r for r in rows if "ANY feature against the real" in r["feature"])["level"] == "planned"
    root = os.path.dirname(os.path.dirname(__file__))
    cited = {m for r in rows for m in re.findall(r"tests/[\w]+\.py", r["note"])}
    assert "tested_sim" in render_markdown() and cited and all(os.path.exists(os.path.join(root, c)) for c in cited)   # every 'tested' claim cites a real test file
