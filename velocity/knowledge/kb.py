"""Persistent, versioned racing knowledge base (SQLite, stdlib only).

Rules enforced in code, not by convention:
  * Facts and hypotheses are different statuses. Everything starts as a hypothesis.
  * A hypothesis becomes a fact only with >= MIN_SUPPORT supporting evidence rows from distinct experiments
    and no more contradicting than supporting evidence. Contradiction >= 2x support refutes it.
  * Evidence carries an environment. Findings from environment 'sim' can never become facts about the real game.
  * Exploit flags (observed / reproduced / valid_complete_run / rule_compliant / performance_improving) are
    tracked independently; rule_compliant can only be set with a rules reference and never in 'sim'.
  * Nothing is deleted: every change appends a history snapshot.
  * driving_rules() returns only facts, so uncertain findings can never silently become driving rules.
"""
from __future__ import annotations
import json, sqlite3, time, uuid
from contextlib import contextmanager
from dataclasses import dataclass

KINDS = ("track", "physics", "driving", "exploit", "failure", "policy")
FLAGS = ("observed", "reproduced", "valid_complete_run", "rule_compliant", "performance_improving")
MIN_SUPPORT = 3


class KnowledgeBase:
    def __init__(self, path=":memory:"):
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self._depth = 0
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY, kind TEXT, title TEXT, claim TEXT, status TEXT,
            environment TEXT, track TEXT, confidence REAL, version INTEGER, flags TEXT, data TEXT, created REAL, updated REAL);
        CREATE TABLE IF NOT EXISTS evidence(id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT, experiment_id TEXT,
            supports INTEGER, environment TEXT, summary TEXT, metrics TEXT, created REAL);
        CREATE TABLE IF NOT EXISTS history(entry_id TEXT, version INTEGER, snapshot TEXT, ts REAL);
        CREATE TABLE IF NOT EXISTS experiments(id TEXT PRIMARY KEY, created REAL, record TEXT);
        """)

    # ---- transactions: everything inside `with kb.transaction():` is committed together or not at all
    def _commit(self):
        if self._depth == 0:
            self.db.commit()

    @contextmanager
    def transaction(self):
        self._depth += 1
        try:
            yield self
        except BaseException:
            self._depth -= 1
            self.db.rollback()
            raise
        else:
            self._depth -= 1
            self._commit()

    # ---- entries
    def add(self, kind, title, claim, environment="sim", track=None, data=None, entry_id=None) -> str:
        assert kind in KINDS, kind
        eid = entry_id or f"{kind[:3]}-{uuid.uuid4().hex[:8]}"
        now = time.time()
        flags = {f: False for f in FLAGS}
        self.db.execute("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (eid, kind, title, claim, "hypothesis", environment, track, 0.0, 1, json.dumps(flags), json.dumps(data or {}), now, now))
        self._hist(eid)
        self._commit()
        return eid

    def get(self, eid) -> dict:
        r = self.db.execute("SELECT * FROM entries WHERE id=?", (eid,)).fetchone()
        if r is None:
            raise KeyError(eid)
        d = dict(r); d["flags"] = json.loads(d["flags"]); d["data"] = json.loads(d["data"])
        return d

    def find(self, kind=None, status=None, track=None, environment=None) -> list[dict]:
        q, a = "SELECT id FROM entries WHERE 1=1", []
        for col, v in (("kind", kind), ("status", status), ("track", track), ("environment", environment)):
            if v is not None:
                q += f" AND {col}=?"; a.append(v)
        return [self.get(r["id"]) for r in self.db.execute(q + " ORDER BY created", a)]

    def _hist(self, eid):
        e = self.get(eid)
        self.db.execute("INSERT INTO history VALUES(?,?,?,?)", (eid, e["version"], json.dumps(e), time.time()))

    def history(self, eid):
        return [json.loads(r["snapshot"]) for r in self.db.execute("SELECT snapshot FROM history WHERE entry_id=? ORDER BY version", (eid,))]

    # ---- evidence & status
    def add_evidence(self, eid, experiment_id, supports: bool, summary, metrics=None, environment=None):
        e = self.get(eid)
        self.db.execute("INSERT INTO evidence(entry_id,experiment_id,supports,environment,summary,metrics,created) VALUES(?,?,?,?,?,?,?)",
                        (eid, experiment_id, int(supports), environment or e["environment"], summary, json.dumps(metrics or {}), time.time()))
        self._commit()
        return self.reevaluate(eid)

    def evidence(self, eid):
        return [dict(r) for r in self.db.execute("SELECT * FROM evidence WHERE entry_id=? ORDER BY id", (eid,))]

    def reevaluate(self, eid) -> str:
        ev = self.evidence(eid)
        e = self.get(eid)
        sup = {x["experiment_id"] for x in ev if x["supports"] and x["environment"] == e["environment"]}
        con = [x for x in ev if not x["supports"]]
        status = e["status"]
        if len(con) >= 2 * max(len(sup), 1) and len(con) >= 2:
            status = "refuted"
        elif len(sup) >= MIN_SUPPORT and len(con) <= len(sup) // 2:
            status = "fact"
        else:
            status = "hypothesis"
        conf = len(sup) / (len(sup) + len(con) + 1.0)
        if status != e["status"] or abs(conf - e["confidence"]) > 1e-9:
            self.db.execute("UPDATE entries SET status=?, confidence=?, version=version+1, updated=? WHERE id=?", (status, conf, time.time(), eid))
            self._hist(eid)
            self._commit()
        return status

    def set_flag(self, eid, flag, value=True, rules_reference: str | None = None):
        assert flag in FLAGS
        e = self.get(eid)
        if flag == "rule_compliant" and value:
            if e["environment"] == "sim":
                raise ValueError("rule_compliant can never be set from simulator evidence")
            if not rules_reference:
                raise ValueError("rule_compliant requires a rules_reference (document + date)")
            e["data"]["rules_reference"] = rules_reference
        e["flags"][flag] = bool(value)
        self.db.execute("UPDATE entries SET flags=?, data=?, version=version+1, updated=? WHERE id=?",
                        (json.dumps(e["flags"]), json.dumps(e["data"]), time.time(), eid))
        self._hist(eid)
        self._commit()

    def update_data(self, eid, **kv):
        e = self.get(eid); e["data"].update(kv)
        self.db.execute("UPDATE entries SET data=?, version=version+1, updated=? WHERE id=?", (json.dumps(e["data"]), time.time(), eid))
        self._hist(eid); self._commit()

    # ---- queries used by the engine
    def driving_rules(self, environment=None) -> list[dict]:
        return [e for e in self.find(kind="driving", status="fact", environment=environment)]

    def record_failure(self, title, claim, experiment_id, track=None, environment="sim", metrics=None):
        eid = self.add("failure", title, claim, environment, track)
        self.add_evidence(eid, experiment_id, True, claim, metrics)
        return eid

    def record_experiment(self, exp_id, record: dict):
        self.db.execute("INSERT OR REPLACE INTO experiments VALUES(?,?,?)", (exp_id, time.time(), json.dumps(record, default=_jd)))
        self._commit()

    def experiments(self):
        return [json.loads(r["record"]) for r in self.db.execute("SELECT record FROM experiments ORDER BY created")]

    def export_markdown(self) -> str:
        out = ["# Racing knowledge base", ""]
        for kind in KINDS:
            es = self.find(kind=kind)
            if not es:
                continue
            out += [f"## {kind.title()} knowledge ({len(es)})", ""]
            for e in es:
                fl = ", ".join(k for k, v in e["flags"].items() if v) or "-"
                out += [f"- **{e['title']}** [{e['status']}, env={e['environment']}, conf={e['confidence']:.2f}, flags: {fl}] {e['claim']}"]
                for ev in self.evidence(e["id"])[:3]:
                    out += [f"  - {'+' if ev['supports'] else '-'} {ev['experiment_id']}: {ev['summary']}"]
            out += [""]
        return "\n".join(out)


def _jd(o):
    import numpy as np
    if isinstance(o, (np.floating, np.integer)):
        return o.item()
    if isinstance(o, np.ndarray):
        return o.tolist()
    return str(o)
