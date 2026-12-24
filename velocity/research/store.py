"""Persistent research store (spec 7.2/7.3). Everything important lives under one root and survives restarts:

  root/kb/knowledge.sqlite        racing knowledge base (SQLite, transactional)
  root/experiments/records.jsonl  append-only experiment records, one checksummed line each
  root/experiments/ledger.jsonl   compute ledger (rollouts, wall time) per experiment
  root/vault/<track>/...          champion versions (see vault.py)          [weights + config + history]
  root/policies/pool.json         candidate-policy pool (competition)       [atomic, checksummed]
  root/rankings/history.jsonl     every ranking ever computed
  root/config/config.json         engine configuration
  root/backups/<ts>_<label>/      recoverable snapshots of everything above
  root/quarantine/                corrupted records are moved here, never silently deleted

Writes are atomic (temp file + fsync + os.replace). Reads verify SHA-256 and quarantine on mismatch.
"""
from __future__ import annotations
import hashlib, json, os, platform, shutil, sqlite3, sys, time
import numpy as np
from ..knowledge.kb import KnowledgeBase
from .. import __version__


class CorruptRecord(Exception):
    pass


def _canon(obj) -> str:
    return json.dumps(obj, sort_keys=True, default=_jd, separators=(",", ":"))


def _jd(o):
    if isinstance(o, (np.floating, np.integer)):
        return o.item()
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, float):
        return o
    return str(o)


def sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def atomic_write_bytes(path: str, data: bytes):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "wb") as f:
        f.write(data); f.flush(); os.fsync(f.fileno())
    os.replace(tmp, path)


def write_checked_json(path: str, obj):
    body = _canon(obj)
    atomic_write_bytes(path, json.dumps({"sha256": sha(body), "data": json.loads(body)}).encode())


def read_checked_json(path: str):
    try:
        with open(path) as f:
            env = json.load(f)
        body = _canon(env["data"])
        if sha(body) != env["sha256"]:
            raise CorruptRecord(f"checksum mismatch: {path}")
        return env["data"]
    except (ValueError, KeyError, OSError) as e:
        raise CorruptRecord(f"unreadable record {path}: {e}") from e


def environment_fingerprint(extra: dict | None = None) -> dict:
    """What 'environment version' means for reproducibility (spec 6.4)."""
    import scipy
    from ..sim.vehicle import SIM_MODEL_VERSION
    d = {"velocity": __version__, "sim_model": SIM_MODEL_VERSION, "python": sys.version.split()[0], "numpy": np.__version__,
         "scipy": scipy.__version__, "platform": platform.platform(), "game": None, "game_version": None}
    d.update(extra or {})
    return d


class JsonlLog:
    """Append-only log; each line carries its own checksum so one bad line never takes the log down."""

    def __init__(self, path, quarantine_dir):
        self.path, self.q = path, quarantine_dir
        os.makedirs(os.path.dirname(path), exist_ok=True)
        os.makedirs(quarantine_dir, exist_ok=True)

    def append(self, rec: dict):
        body = _canon(rec)
        line = json.dumps({"sha": sha(body), "rec": json.loads(body)}) + "\n"
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(line); f.flush(); os.fsync(f.fileno())

    def read_all(self):
        good, bad = [], 0
        if not os.path.exists(self.path):
            return good, bad
        with open(self.path) as f:
            for i, line in enumerate(f):
                try:
                    env = json.loads(line)
                    if sha(_canon(env["rec"])) != env["sha"]:
                        raise ValueError("checksum")
                    good.append(env["rec"])
                except (ValueError, KeyError):
                    bad += 1
                    with open(os.path.join(self.q, f"{os.path.basename(self.path)}.bad"), "a") as qf:
                        qf.write(line if line.endswith("\n") else line + "\n")
        return good, bad


class ResearchStore:
    def __init__(self, root: str, config: dict | None = None):
        self.root = os.path.abspath(root)
        for d in ("kb", "experiments", "vault", "policies", "rankings", "config", "backups", "quarantine", "logs"):
            os.makedirs(os.path.join(self.root, d), exist_ok=True)
        self.kb = KnowledgeBase(os.path.join(self.root, "kb", "knowledge.sqlite"))
        q = os.path.join(self.root, "quarantine")
        self.experiments = JsonlLog(os.path.join(self.root, "experiments", "records.jsonl"), q)
        self.ledger = JsonlLog(os.path.join(self.root, "experiments", "ledger.jsonl"), q)
        self.rankings = JsonlLog(os.path.join(self.root, "rankings", "history.jsonl"), q)
        self.config_path = os.path.join(self.root, "config", "config.json")
        if config is not None:
            write_checked_json(self.config_path, config)

    def path(self, *p):
        return os.path.join(self.root, *p)

    def config(self) -> dict:
        try:
            return read_checked_json(self.config_path)
        except CorruptRecord:
            return {}

    # ---- records
    def log_experiment(self, rec: dict):
        self.experiments.append(rec)

    def all_experiments(self):
        return self.experiments.read_all()

    def log_compute(self, exp_id, rollouts, wall_s, cpu_s, **kw):
        self.ledger.append({"experiment": exp_id, "rollouts": int(rollouts), "wall_s": float(wall_s), "cpu_s": float(cpu_s), "ts": time.time(), **kw})

    def compute_totals(self):
        recs, _ = self.ledger.read_all()
        return {"experiments": len(recs), "rollouts": sum(r["rollouts"] for r in recs), "wall_s": sum(r["wall_s"] for r in recs),
                "cpu_s": sum(r["cpu_s"] for r in recs)}

    def save_json(self, rel: str, obj):
        write_checked_json(self.path(rel), obj)

    def load_json(self, rel: str, default=None):
        try:
            return read_checked_json(self.path(rel))
        except CorruptRecord:
            p = self.path(rel)
            if os.path.exists(p):
                shutil.move(p, os.path.join(self.root, "quarantine", f"{int(time.time())}_{os.path.basename(p)}"))
            return default

    # ---- backups (recoverable)
    def backup(self, label="manual", keep=10) -> str:
        dest = self.path("backups", f"{time.strftime('%Y%m%d-%H%M%S')}_{label}")
        os.makedirs(dest)
        src = sqlite3.connect(self.path("kb", "knowledge.sqlite"))
        dst = sqlite3.connect(os.path.join(dest, "knowledge.sqlite"))
        src.backup(dst); dst.close(); src.close()
        for d in ("vault", "policies", "experiments", "rankings", "config"):
            if os.path.isdir(self.path(d)):
                shutil.copytree(self.path(d), os.path.join(dest, d))
        olds = sorted(os.listdir(self.path("backups")))
        for o in olds[:-keep]:
            shutil.rmtree(self.path("backups", o), ignore_errors=True)
        return dest

    def list_backups(self):
        return sorted(os.listdir(self.path("backups")))

    def restore(self, backup_name: str):
        """Restore vault/policies/experiments/rankings/config/KB from a backup. The current state is itself backed up first."""
        self.kb.db.close()
        self.backup("pre-restore")
        b = self.path("backups", backup_name)
        for d in ("vault", "policies", "experiments", "rankings", "config"):
            shutil.rmtree(self.path(d), ignore_errors=True)
            if os.path.isdir(os.path.join(b, d)):
                shutil.copytree(os.path.join(b, d), self.path(d))
        shutil.copy(os.path.join(b, "knowledge.sqlite"), self.path("kb", "knowledge.sqlite"))
        self.kb = KnowledgeBase(self.path("kb", "knowledge.sqlite"))
