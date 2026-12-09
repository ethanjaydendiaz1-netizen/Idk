"""Champion vault (spec 5.5). Drop-in for ChampionRegistry (same current/try_promote/history) with the extras the spec requires:

  per champion version:  weights (npz, checksummed)  +  record.json (checksummed) containing
     configuration, training history, associated knowledge ids, verified completion times, checkpoint splits,
     experimental environment/provenance, and the statistics that justified promotion.
  protection:  promotion needs enough repeated runs, a significant median gain, a no-worse finish rate AND consistency;
     an unusually fast single run or an erratic candidate is kept in `experimental/` instead of promoting.
  recovery:   `current()` verifies checksums and falls back to the newest intact version if the latest is corrupted;
     `backup()` / `restore()` snapshot the whole vault. Versions are never overwritten or deleted.
"""
from __future__ import annotations
import io, json, os, shutil, time
import numpy as np
from .stats import compare
from .store import write_checked_json, read_checked_json, CorruptRecord, atomic_write_bytes, sha, environment_fingerprint


class ChampionVault:
    def __init__(self, root: str, min_runs: int = 12, max_cv_ratio: float = 2.0, max_outlier: float = 0.03):
        self.root, self.min_runs, self.max_cv_ratio, self.max_outlier = root, min_runs, max_cv_ratio, max_outlier
        os.makedirs(root, exist_ok=True)

    # ---- layout
    def _tdir(self, track):
        d = os.path.join(self.root, track); os.makedirs(d, exist_ok=True); return d

    def _versions(self, track):
        d = self._tdir(track)
        return sorted(x for x in os.listdir(d) if x.startswith("champion_v") and os.path.isdir(os.path.join(d, x)))

    @staticmethod
    def _cv(t):
        t = np.asarray(t, float); f = t[np.isfinite(t)]
        return float(f.std() / f.mean()) if len(f) > 1 else float("inf")

    # ---- load / verify
    def _load(self, track, vname):
        d = os.path.join(self._tdir(track), vname)
        rec = read_checked_json(os.path.join(d, "record.json"))
        with open(os.path.join(d, "weights.npz"), "rb") as f:
            raw = f.read()
        if sha(raw.hex()) != rec["weights_sha256"]:
            raise CorruptRecord(f"weights checksum mismatch in {d}")
        w = np.load(io.BytesIO(raw))
        rec = dict(rec); rec["z"] = w["z"].tolist(); rec["zs"] = w["zs"].tolist()
        rec["times"] = _decode(rec["times"]); rec["splits"] = _decode(rec["splits"])
        return rec

    def verify_all(self, track):
        out = {}
        for v in self._versions(track):
            try:
                self._load(track, v); out[v] = "ok"
            except (CorruptRecord, OSError, KeyError, ValueError) as e:
                out[v] = f"CORRUPT: {e}"
        return out

    def current(self, track):
        """Newest INTACT champion. A corrupted latest version is reported, never trusted, and never deleted."""
        for v in reversed(self._versions(track)):
            try:
                return self._load(track, v)
            except (CorruptRecord, OSError, KeyError, ValueError):
                continue
        return None

    def history(self, track):
        out = []
        for v in self._versions(track):
            try:
                r = self._load(track, v)
                out.append((r["version"], r["name"], float(np.median(r["times"]))))
            except Exception:
                out.append((int(v.split("_v")[1]), "<corrupt>", float("nan")))
        return out

    # ---- promotion
    def validate(self, times, baseline_times, **cmp_kw):
        """Returns (decision, reason, details). decision in {'promote','experimental','reject'}."""
        t = np.asarray(times, float)
        fin = t[np.isfinite(t)]
        det = {"n": len(t), "finish_rate": float(np.isfinite(t).mean()), "cv": self._cv(t)}
        if len(t) < self.min_runs:
            return "experimental", f"insufficient validation: {len(t)} runs < {self.min_runs}", det
        if len(fin) == 0:
            return "reject", "no run finished", det
        out = (np.median(fin) - fin.min()) / np.median(fin)
        det["best_vs_median"] = float(out)
        if baseline_times is None:
            return ("promote", "first champion (finish rate >= 80%, consistent)", det) if det["finish_rate"] >= 0.8 and out <= self.max_outlier * 3 \
                else ("experimental", "first candidate not yet consistent/finishing enough", det)
        c = compare(t, baseline_times, **cmp_kw)
        det.update(p=c.p_value, median_gain=c.median_gain, verdict=c.verdict, ci=(c.ci_low, c.ci_high))
        if c.verdict != "A_faster":
            return "reject", c.reason, det
        cv_b = self._cv(baseline_times)
        if self._cv(t) > self.max_cv_ratio * max(cv_b, 1e-3) and self._cv(t) > 0.01:
            return "experimental", f"faster but inconsistent (cv {self._cv(t):.3f} vs champion {cv_b:.3f}); retained as experimental", det
        if out > self.max_outlier and c.median_gain < 0.5 * (np.median(fin) - fin.min()):
            return "experimental", "gain driven by an unusually fast run, not by the typical run", det
        return "promote", c.reason, det

    def try_promote(self, track, name, z, times, route_name, extra=None, baseline_times=None, splits=None, config=None, history=None,
                    knowledge_ids=None, provenance=None, zs=None, bounds=None, **cmp_kw):
        cur = self.current(track)
        base = baseline_times if baseline_times is not None else (cur["times"] if cur else None)
        decision, reason, det = self.validate(times, base, **cmp_kw)
        if decision != "promote":
            self._keep_experimental(track, name, z, zs, times, reason, det, config, decision)       # never discarded, always recorded
            return {"promoted": False, "decision": decision, "reason": reason, "details": det}
        n = len(self._versions(track)) + 1
        vname = f"champion_v{n:03d}"
        d = os.path.join(self._tdir(track), vname)
        os.makedirs(d)                                   # raises if it exists: never overwrite
        z = np.asarray(z, float)
        zs_arr = np.asarray(zs if zs is not None else [z], float)
        buf = io.BytesIO(); np.savez(buf, z=z, zs=zs_arr); raw = buf.getvalue()
        atomic_write_bytes(os.path.join(d, "weights.npz"), raw)
        rec = {"track": track, "version": n, "name": name, "route": route_name, "created": time.time(), "bounds": list(map(float, bounds)) if bounds is not None else None,
               "times": [float(x) for x in times], "splits": None if splits is None else np.asarray(splits, float).tolist(),
               "config": config or {}, "training_history": history or [], "knowledge_ids": knowledge_ids or [],
               "environment": provenance or {"fingerprint": environment_fingerprint(), "category": "offline_simulation"},
               "promotion": {"decision": decision, "reason": reason, **{k: v for k, v in det.items()}, "previous": cur["version"] if cur else None},
               "extra": extra or {}, "weights_sha256": sha(raw.hex()), "parent_version": cur["version"] if cur else None}
        write_checked_json(os.path.join(d, "record.json"), _no_inf(rec))
        return {"promoted": True, "version": n, "decision": decision, "reason": reason, "details": det}

    def _keep_experimental(self, track, name, z, zs, times, reason, det, config, decision="experimental"):
        d = os.path.join(self._tdir(track), "experimental"); os.makedirs(d, exist_ok=True)
        fn = os.path.join(d, f"{int(time.time()*1000)}_{name}.json")
        write_checked_json(fn, _no_inf({"decision": decision, "name": name, "z": list(map(float, z)), "zs": None if zs is None else np.asarray(zs).tolist(),
                                        "times": [float(x) for x in times], "reason": reason, "details": det, "config": config or {}}))

    def experimental(self, track):
        d = os.path.join(self._tdir(track), "experimental")
        out = []
        for f in sorted(os.listdir(d)) if os.path.isdir(d) else []:
            try:
                out.append(read_checked_json(os.path.join(d, f)))
            except CorruptRecord:
                pass
        return out

    # ---- backups
    def backup(self, dest_root: str, label="vault") -> str:
        dest = os.path.join(dest_root, f"{time.strftime('%Y%m%d-%H%M%S')}_{label}")
        shutil.copytree(self.root, dest)
        return dest

    def restore_from(self, backup_dir: str):
        for t in os.listdir(backup_dir):
            src, dst = os.path.join(backup_dir, t), os.path.join(self.root, t)
            if os.path.isdir(src):
                os.makedirs(dst, exist_ok=True)
                for v in os.listdir(src):
                    if not os.path.exists(os.path.join(dst, v)):
                        shutil.copytree(os.path.join(src, v), os.path.join(dst, v))
                    else:   # repair a corrupted version from the backup copy, keeping the corrupted one aside
                        try:
                            self._load(t, v) if v.startswith("champion_v") else None
                        except Exception:
                            shutil.move(os.path.join(dst, v), os.path.join(dst, f"{v}.corrupt.{int(time.time())}"))
                            shutil.copytree(os.path.join(src, v), os.path.join(dst, v))


def _decode(o):
    """Inverse of _no_inf for numeric (possibly nested) lists."""
    if o is None:
        return None
    if isinstance(o, (list, tuple)):
        return [_decode(v) for v in o]
    return float(o)


def _no_inf(o):
    """JSON has no inf: encode DNF as the string 'inf' and decode in loaders."""
    if isinstance(o, (np.floating, np.integer)):
        o = o.item()
    if isinstance(o, float) and not np.isfinite(o):
        return "inf" if o > 0 else "-inf"
    if isinstance(o, dict):
        return {k: _no_inf(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_no_inf(v) for v in o]
    return o
