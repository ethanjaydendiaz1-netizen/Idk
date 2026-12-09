import numpy as np

from velocity.learning.nn_train2 import track_for
from velocity.learning.geofield import GeoField
from velocity.discovery.shortcut_lab import ShortcutLab
from velocity import rules


def test_find_prunes_and_keeps_the_cut():
    w, _, _ = track_for("cut")
    lab = ShortcutLab(w, log=lambda s: None)
    cands = lab.find()
    off = [c for c in cands if c.kind == "offroad"]
    assert off, "the cut map has an off-road shortcut"
    best = min(off, key=lambda c: c.geometric_m)
    assert best.status == "untested" and best.geometric_m < best.reference_geometric_m - 100
    assert all(c.category == "route" for c in cands)


def test_lab_drives_cut_and_verdicts_need_enough_runs():
    w, _, _ = track_for("cut")
    lab = ShortcutLab(w, log=lambda s: None)
    lab.find()
    rep = lab.run(generations=6, popsize=8, S_confirm=4, combine=False)   # 4 < min_n=8: no verdict allowed
    tested = [c for c in rep["candidates"] if c["segment_time"] is not None]
    assert tested
    assert all(c["status"] in ("inconclusive", "abandoned") for c in tested)
    assert rep["environment"] == "sim" and rep["category"].startswith("glitchless")
    for rows in rep["ranking_per_segment"].values():
        assert rows[0]["segment_time"] is not None


def test_blocked_mask_removes_area_from_geofield():
    w, _, _ = track_for("cut")
    lab = ShortcutLab(w, log=lambda s: None)
    lab.find()
    open_g = GeoField(w)
    c = [c for c in lab.candidates if c.kind == "offroad"][0]
    c.status = "feasible_slower"
    mask = lab.blocked_mask()
    assert mask.any()
    blk = GeoField(w, block=mask)
    road = GeoField(w, corridor_only=True)
    # with the shortcut blocked the start-to-finish distance grows back towards the road-only value
    assert blk.total >= open_g.total + 50
    assert blk.total <= road.total + 1e-6 + 5


def test_rules_glitchless():
    assert rules.allowed("offroad") and rules.allowed("jump") and rules.allowed("airbrake")
    assert not rules.allowed("uberbug") and not rules.allowed("noseboost")
    assert not rules.allowed("speed_anomaly")            # needs human review first
    assert not rules.allowed("something_new")           # unknown is never assumed legal
    assert rules.allowed("uberbug", rules.ANY)
    assert rules.label_run(["offroad", "drift"]) == rules.GLITCHLESS
    assert rules.label_run(["offroad", "nosebug"]) == rules.ANY


def test_every_catalog_trick_has_a_category():
    from velocity.tricks.catalog import CATALOG
    assert all(t.key in rules.TRICK_CATEGORY for t in CATALOG)
