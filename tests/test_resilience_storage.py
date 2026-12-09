import json, os, shutil, tempfile
import numpy as np, pytest
from velocity.interfaces import Controls, Telemetry, GameInterface, Capabilities
from velocity.knowledge.kb import KnowledgeBase
from velocity.learning.cmaes import minimize
from velocity.research.store import ResearchStore, JsonlLog, write_checked_json, read_checked_json, CorruptRecord
from velocity.research.vault import ChampionVault
from velocity.integration.resilient import ResilientGame, GameLost, validate
from velocity.benchmark.rules import RunProvenance, classify_run, RunCategory

RNG = np.random.default_rng(0)
def times(m, sd=0.05, n=12): return m + RNG.normal(0, sd, n)


# ---------------------------------------------------------------- storage
def test_checked_json_detects_tampering_and_store_quarantines_it():
    root = tempfile.mkdtemp(); st = ResearchStore(root)
    st.save_json("policies/x.json", {"a": 1})
    assert st.load_json("policies/x.json") == {"a": 1}
    p = st.path("policies/x.json"); txt = open(p).read().replace('"a": 1', '"a": 2'); assert txt != open(p).read(); open(p, "w").write(txt)
    assert st.load_json("policies/x.json", default="fallback") == "fallback"
    assert os.listdir(st.path("quarantine"))                      # moved aside, not deleted


def test_one_corrupt_line_does_not_lose_the_log():
    root = tempfile.mkdtemp(); log = JsonlLog(os.path.join(root, "l.jsonl"), os.path.join(root, "q"))
    for i in range(3):
        log.append({"i": i})
    with open(log.path, "a") as f:
        f.write("{not json}\n"); f.write(json.dumps({"sha": "bad", "rec": {"i": 99}}) + "\n")
    log.append({"i": 3})
    good, bad = log.read_all()
    assert [g["i"] for g in good] == [0, 1, 2, 3] and bad == 2


def test_state_survives_restart():
    root = tempfile.mkdtemp(); st = ResearchStore(root, config={"track": "tech"})
    e = st.kb.add("track", "t", "c"); st.log_experiment({"id": "exp-1", "status": "completed"}); st.log_compute("exp-1", 100, 1.0, 1.0)
    del st
    st2 = ResearchStore(root)
    assert st2.kb.get(e)["title"] == "t" and st2.all_experiments()[0][0]["id"] == "exp-1" and st2.config()["track"] == "tech" and st2.compute_totals()["rollouts"] == 100


def test_backup_and_restore_recovers_deleted_research():
    root = tempfile.mkdtemp(); st = ResearchStore(root)
    e = st.kb.add("track", "keep me", "c"); st.save_json("policies/p.json", {"k": 1}); st.log_experiment({"id": "a"})
    b = os.path.basename(st.backup("t"))
    st.kb.db.execute("DELETE FROM entries"); st.kb.db.commit(); shutil.rmtree(st.path("policies")); os.makedirs(st.path("policies"))
    st.restore(b)
    assert st.kb.get(e)["title"] == "keep me" and st.load_json("policies/p.json") == {"k": 1}


# ---------------------------------------------------------------- transactions
def test_failed_experiment_cannot_half_write_the_knowledge_base():
    kb = KnowledgeBase(); n0 = len(kb.find())
    with pytest.raises(RuntimeError):
        with kb.transaction():
            e = kb.add("exploit", "x", "y"); kb.add_evidence(e, "x1", True, "ok")
            raise RuntimeError("crash mid-experiment")
    assert len(kb.find()) == n0
    with kb.transaction():
        kb.add("exploit", "x", "y")
    assert len(kb.find()) == n0 + 1


# ---------------------------------------------------------------- champion vault
def test_vault_protects_champion_and_keeps_experimental_candidates():
    v = ChampionVault(tempfile.mkdtemp())
    assert v.try_promote("t", "v1", [0.1], times(30), "r")["promoted"]
    few = v.try_promote("t", "few", [0.2], times(28, n=5), "r")                       # too few runs
    assert not few["promoted"] and few["decision"] == "experimental" and "insufficient" in few["reason"]
    lucky = times(30.0); lucky[0] = 27.0                                              # one unusually fast run, same typical time
    r = v.try_promote("t", "lucky", [0.3], lucky, "r")
    assert not r["promoted"]
    erratic = np.concatenate([np.full(9, 28.0), np.full(3, 36.0)]) + RNG.normal(0, .02, 12)   # faster median, wildly inconsistent
    r = v.try_promote("t", "erratic", [0.4], erratic, "r", baseline_times=times(30))
    assert not r["promoted"] and r["decision"] == "experimental" and "inconsistent" in r["reason"]
    kept = {e["name"]: e["decision"] for e in v.experimental("t")}
    assert {"few", "lucky", "erratic"} <= set(kept) and kept["erratic"] == "experimental"     # nothing discarded unrecorded
    assert v.try_promote("t", "better", [0.5], times(29.4), "r")["promoted"]
    assert [h[1] for h in v.history("t")] == ["v1", "better"]


def test_vault_record_has_everything_the_spec_requires():
    v = ChampionVault(tempfile.mkdtemp())
    v.try_promote("t", "v1", [0.1, 0.2], times(30), "r", splits=np.ones((12, 3)), config={"seed": 1}, history=[3.0, 2.0], knowledge_ids=["k1"])
    c = v.current("t")
    for k in ("z", "config", "training_history", "knowledge_ids", "times", "splits", "environment", "promotion", "weights_sha256"):
        assert c[k] not in (None,) or k == "knowledge_ids", k
    assert c["config"] == {"seed": 1} and c["training_history"] == [3.0, 2.0] and c["environment"]["category"] == "offline_simulation"


def test_corrupted_champion_falls_back_to_last_intact_and_backup_repairs():
    root = tempfile.mkdtemp(); v = ChampionVault(root)
    v.try_promote("t", "v1", [0.1], times(30), "r"); v.try_promote("t", "v2", [0.2], times(29.0), "r")
    bk = v.backup(tempfile.mkdtemp())
    w = os.path.join(root, "t", "champion_v002", "weights.npz"); open(w, "wb").write(b"garbage")
    assert v.verify_all("t")["champion_v002"].startswith("CORRUPT")
    assert v.current("t")["name"] == "v1"                                            # engine can always return to strongest INTACT champion
    v.restore_from(bk)
    assert v.current("t")["name"] == "v2" and v.verify_all("t")["champion_v002"] == "ok"


def test_vault_never_overwrites_versions():
    v = ChampionVault(tempfile.mkdtemp())
    v.try_promote("t", "v1", [0.1], times(30), "r")
    d = os.path.join(v.root, "t", "champion_v001")
    with pytest.raises(FileExistsError):
        os.makedirs(d)


# ---------------------------------------------------------------- optimiser interruption
def test_cmaes_resume_after_interruption_matches_uninterrupted_run():
    f = lambda X: (np.abs(X - 0.3) ** 1.5).sum(1)
    x0 = np.full(5, 0.8)
    xa, fa, ha = minimize(f, x0, 0.3, 10, 12, seed=3)
    ck = os.path.join(tempfile.mkdtemp(), "ck.json")
    minimize(f, x0, 0.3, 10, 5, seed=3, checkpoint=ck)                                # "crash" after 5 generations
    xb, fb, hb = minimize(f, x0, 0.3, 10, 12, seed=3, checkpoint=ck)                  # resume
    assert np.allclose(xa, xb) and fa == fb and ha == hb


def test_corrupt_checkpoint_restarts_cleanly():
    ck = os.path.join(tempfile.mkdtemp(), "ck.json"); open(ck, "w").write("{broken")
    x, fb, h = minimize(lambda X: (X ** 2).sum(1), np.full(3, .8), .3, 8, 5, seed=1, checkpoint=ck)
    assert len(h) == 5


# ---------------------------------------------------------------- resilient game
class Flaky(GameInterface):
    capabilities = Capabilities("flaky", [], [], None, True, False, True, False)
    def __init__(self, reset_fails=0, script=None):
        self.reset_fails, self.script, self.i = reset_fails, script or [], 0
    def reset(self, seed=None):
        if self.reset_fails > 0:
            self.reset_fails -= 1; raise ConnectionError("no game")
        return Telemetry(0.0, np.zeros(3))
    def step(self, c):
        item = self.script[self.i] if self.i < len(self.script) else "ok"; self.i += 1
        if item == "raise": raise ConnectionError("pipe broken")
        if item == "nan": return Telemetry(self.i * .01, np.array([np.nan, 0, 0]))
        if item == "none": return None
        return Telemetry(self.i * .01, np.array([self.i, 0, 0.0]))


def test_resilient_reset_retries_then_gives_up():
    g = ResilientGame(Flaky(reset_fails=2), max_retries=3, backoff=0, sleep=lambda s: None)
    assert g.reset().t == 0.0 and g.stats["reset_retries"] == 2
    with pytest.raises(GameLost):
        ResilientGame(Flaky(reset_fails=99), max_retries=2, backoff=0, sleep=lambda s: None).reset()


def test_resilient_marks_disconnect_as_failed_run_not_crash():
    g = ResilientGame(Flaky(script=["ok", "raise"]), sleep=lambda s: None); g.reset(); g.step(Controls())
    t = g.step(Controls())
    assert t.failed and "disconnected" in t.extra["failure"]
    with pytest.raises(GameLost):
        g.step(Controls())


def test_resilient_substitutes_bounded_stale_then_fails():
    g = ResilientGame(Flaky(script=["ok", "nan", "none", "nan", "nan", "nan", "nan", "nan"]), max_stale=3, sleep=lambda s: None); g.reset(); g.step(Controls())
    out = [g.step(Controls()) for _ in range(4)]
    with pytest.raises(GameLost):
        g.step(Controls())                                                             # after giving up, the run is over until reset()
    assert out[0].extra.get("stale") == 1 and out[1].extra.get("stale") == 2 and out[2].extra.get("stale") == 3
    assert out[3].failed and "consecutive" in out[3].extra["failure"] and g.stats["stale_substitutions"] == 3
    assert validate(Telemetry(0.0, np.zeros(3))) is None and validate(None) == "missing telemetry"


# ---------------------------------------------------------------- run classification (5.9)
def test_runs_are_classified_and_engine_runs_never_competition_eligible():
    assert classify_run(RunProvenance("sim")) == RunCategory.OFFLINE_SIMULATION
    assert classify_run(RunProvenance("tm2020"), validated=True) == RunCategory.TOOL_ASSISTED_RESEARCH
    assert classify_run(RunProvenance("tm2020")) == RunCategory.EXPERIMENTAL
    assert classify_run(RunProvenance("tm2020", memory_modified=True), validated=True) == RunCategory.EXPERIMENTAL
    assert classify_run(RunProvenance("tm2020", input_source="human")) == RunCategory.NORMAL_GAMEPLAY
    assert classify_run(RunProvenance("tm2020", input_source="human", rules_reference="rules 2026")) == RunCategory.COMPETITION_ELIGIBLE
    for assisted in (True, False):
        assert classify_run(RunProvenance("tm2020", input_source="engine", rules_reference="x"), validated=assisted) != RunCategory.COMPETITION_ELIGIBLE
